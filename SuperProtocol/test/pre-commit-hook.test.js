// SPDX-License-Identifier: Apache-2.0
// The pre-commit hook (husky -> lint-staged) must leave SuperProtocol/ alone.
// The SHA256 of every file under SuperProtocol/assets/ is published in
// console-manifest.json and pinned into a kit through console_component_sha256,
// so an eslint/stylelint/prettier rewrite on commit is a silent content change
// to a released component (SUP-1042).
//
// The test replays the hook in a throwaway repository: the real config files,
// the real lint-staged binary, deliberately unformatted probe files. Staged
// SuperProtocol/ files must come out byte-identical; a staged src/ file must
// still be reformatted, so the fix cannot be a blanket disable.

const { execFileSync, spawnSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const repoRoot = path.resolve(__dirname, '../..');
const manifest = JSON.parse(
  fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8')
);

// Copied into the throwaway repository so the linters see the real rules.
const CONFIG_FILES = [
  'package.json',
  '.eslintrc',
  '.eslintignore',
  '.gitignore',
  '.prettierrc',
  '.prettierignore',
  '.stylelintignore',
  '.stylelintrc.json',
];

// Every probe below is something the three tools would rewrite if they ran on
// it: stylelint (property order, #ffffff, 0.08 alpha, Roboto casing), prettier
// (quotes, spacing, indentation) and eslint (prettier/prettier, import rules).
const UNFORMATTED_CSS = `.sp-probe {
  background: rgba(255, 255, 255, 0.08);
  color: #ffffff;
  font-family: Roboto, Menlo, monospace;
  display: flex;
}
`;

const UNFORMATTED_JS = `window.SPProbe = {
  label:  "probe",
  value : 1,
};
`;

const UNFORMATTED_HTML = `<!doctype html>
<html lang="en"><head><title>probe</title></head>
<body><div   class="sp-probe">probe</div></body></html>
`;

const UNFORMATTED_JSON = `{"component":"console",
    "version":   "0.0.0-probe"}
`;

// Staged under SuperProtocol/: all of these must survive untouched.
const PROTECTED = {
  'SuperProtocol/assets/sp-probe.css': UNFORMATTED_CSS,
  'SuperProtocol/assets/sp-probe.js': UNFORMATTED_JS,
  'SuperProtocol/assets/sp-probe.html': UNFORMATTED_HTML,
  'SuperProtocol/build/component-lock.json': UNFORMATTED_JSON,
  'SuperProtocol/test/sp-probe.test.js': UNFORMATTED_JS,
};

// Staged under the linted directories: one probe per tool, each still
// reformatted on commit.
const LINTED = {
  'src/sp-probe.css': UNFORMATTED_CSS,
  'src/sp-probe.html': UNFORMATTED_HTML,
  'src/sp-probe.js': UNFORMATTED_JS,
  'test/sp-probe.js': UNFORMATTED_JS,
};

const ALL = { ...PROTECTED, ...LINTED };

function sha256(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

function git(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8' });
}

// What `git commit` recorded for a path, as raw bytes.
function committed(cwd, file) {
  return execFileSync('git', ['show', `HEAD:${file}`], { cwd });
}

// lint-staged reports on stderr, so both streams are kept for the assertions
// and for the failure message.
function lintStaged(cwd) {
  const run = spawnSync(
    path.join(repoRoot, 'node_modules', '.bin', 'lint-staged'),
    [],
    { cwd, encoding: 'utf8', env: { ...process.env, CI: 'true' } }
  );
  const output = `${run.stdout}${run.stderr}`;
  if (run.status !== 0) {
    throw new Error(`lint-staged exited with ${run.status}\n${output}`);
  }
  return output;
}

function writeFile(cwd, file, contents) {
  const target = path.join(cwd, file);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, contents);
}

// A repository that carries the real lint config but none of the real sources,
// so the hook's behaviour is observed instead of being described.
function throwawayRepo() {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-pre-commit-'));
  git(cwd, ['init', '--quiet', '--initial-branch=probe']);
  git(cwd, ['config', 'user.name', 'SUP-1042 probe']);
  git(cwd, ['config', 'user.email', 'probe@example.invalid']);
  // The probe is isolated from the developer's global hook and signing setup.
  fs.mkdirSync(path.join(cwd, 'probe-hooks'));
  git(cwd, ['config', 'core.hooksPath', 'probe-hooks']);
  git(cwd, ['config', 'commit.gpgsign', 'false']);
  CONFIG_FILES.forEach((file) =>
    fs.copyFileSync(path.join(repoRoot, file), path.join(cwd, file))
  );
  // The linters and lint-staged itself resolve from ./node_modules.
  fs.symlinkSync(
    path.join(repoRoot, 'node_modules'),
    path.join(cwd, 'node_modules')
  );
  git(cwd, ['add', '--all']);
  git(cwd, ['commit', '--quiet', '--message', 'lint configuration']);
  return cwd;
}

let repo;
let lintStagedOutput;

beforeAll(() => {
  repo = throwawayRepo();
  Object.entries(ALL).forEach(([file, contents]) =>
    writeFile(repo, file, contents)
  );
  git(repo, ['add', ...Object.keys(ALL)]);
  lintStagedOutput = lintStaged(repo);
  git(repo, ['commit', '--quiet', '--message', 'stage the probe files']);
}, 600000);

afterAll(() => {
  if (repo) fs.rmSync(repo, { recursive: true, force: true });
});

describe('the pre-commit hook', () => {
  it('runs lint-staged', () => {
    expect(manifest.husky.hooks['pre-commit']).toContain('lint-staged');
  });

  it('leaves staged SuperProtocol files byte-identical', () => {
    Object.entries(PROTECTED).forEach(([file, contents]) => {
      const expected = Buffer.from(contents);
      expect(sha256(fs.readFileSync(path.join(repo, file)))).toBe(
        sha256(expected)
      );
      expect(sha256(committed(repo, file))).toBe(sha256(expected));
    });
  });

  it('commits a staged SuperProtocol/build/component-lock.json', () => {
    const file = 'SuperProtocol/build/component-lock.json';
    expect(git(repo, ['show', '--stat', '--format=', 'HEAD'])).toContain(file);
    expect(() => git(repo, ['check-ignore', '--quiet', file])).toThrow();
  });

  it('still reformats staged src and test files', () => {
    Object.entries(LINTED).forEach(([file, contents]) => {
      expect(fs.readFileSync(path.join(repo, file), 'utf8')).not.toBe(contents);
      expect(committed(repo, file).toString('utf8')).not.toBe(contents);
    });
    // stylelint, prettier and eslint each left their own fix behind.
    expect(
      fs.readFileSync(path.join(repo, 'src/sp-probe.css'), 'utf8')
    ).toContain('#fff;');
    expect(
      fs.readFileSync(path.join(repo, 'src/sp-probe.html'), 'utf8')
    ).toContain('<head>\n');
    ['src/sp-probe.js', 'test/sp-probe.js'].forEach((file) =>
      expect(fs.readFileSync(path.join(repo, file), 'utf8')).toContain(
        "label: 'probe',"
      )
    );
  });

  it('leaves no task re-staging files with git add', () => {
    const tasks = Object.values(manifest['lint-staged']).flat();
    expect(lintStagedOutput).not.toContain('git add');
    tasks.forEach((task) => expect(task).not.toMatch(/\bgit add\b/));
  });

  it('anchors every glob to a directory the project lints', () => {
    Object.keys(manifest['lint-staged']).forEach((glob) => {
      const roots = glob.split('/')[0].replace(/[{}]/g, '').split(',');
      roots.forEach((root) => expect(['src', 'test']).toContain(root));
    });
  });
});
