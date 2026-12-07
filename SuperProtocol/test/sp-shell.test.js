// SPDX-License-Identifier: Apache-2.0
// Unit tests for SuperProtocol/assets/sp-shell.js: the shared shell
// (navigation, authenticated scope) and the page-version guard.

const PATH = '../assets/sp-shell.js';

function load() {
  jest.resetModules();
  window.SP_CONSOLE_MANUAL_INIT = true;
  delete window.SPConsole;
  require(PATH);
  return window.SPConsole;
}

function page(html) {
  document.documentElement.innerHTML = html;
  return document;
}

let SPConsole;

beforeEach(() => {
  SPConsole = load();
});

describe('section navigation', () => {
  it('lists every console section once, in one fixed order', () => {
    const paths = SPConsole.navigation('clusters').map((item) => item.path);
    expect(paths).toEqual([
      '/swarm-clusters.html',
      '/swarm-create.html',
      '/swarm-nodes.html',
      '/swarm-releases.html',
      '/spvm-flavors.html',
      '/spvm-host-budgets.html',
      '/spvm-settings.html',
    ]);
    expect(new Set(paths).size).toBe(paths.length);
  });

  it('marks exactly one row current for a known section', () => {
    const current = SPConsole.navigation('budgets').filter((item) => item.current);
    expect(current).toHaveLength(1);
    expect(current[0].path).toBe('/spvm-host-budgets.html');
  });

  it('marks nothing current for an unknown section instead of throwing', () => {
    expect(SPConsole.navigation('does-not-exist').some((item) => item.current)).toBe(false);
    expect(SPConsole.navigation(undefined).some((item) => item.current)).toBe(false);
  });

  it('renders the navigation into the page shell with aria-current on the section', () => {
    page('<head></head><body><div class="sp-shell">'
      + '<header id="sp-shell" data-section="releases"></header></div></body>');
    const header = SPConsole.renderShell({ document });

    const nav = header.querySelector('nav.sp-nav');
    expect(nav.getAttribute('aria-label')).toBe(SPConsole.COPY.navLabel);
    expect(nav.querySelectorAll('a')).toHaveLength(7);

    const current = nav.querySelectorAll('[aria-current="page"]');
    expect(current).toHaveLength(1);
    expect(current[0].getAttribute('href')).toBe('/swarm-releases.html');
    expect(header.querySelector('.sp-brand').textContent).toContain(SPConsole.COPY.product);
  });

  it('creates the header when the page did not declare one', () => {
    page('<head></head><body><div class="sp-shell"></div></body>');
    const header = SPConsole.renderShell({ document, section: 'clusters' });
    expect(header.id).toBe('sp-shell');
    expect(document.querySelector('.sp-shell').firstElementChild).toBe(header);
  });

  it('is idempotent — rendering twice does not duplicate the navigation', () => {
    page('<head></head><body><div class="sp-shell">'
      + '<header id="sp-shell" data-section="clusters"></header></div></body>');
    SPConsole.renderShell({ document });
    const header = SPConsole.renderShell({ document });
    expect(header.querySelectorAll('nav.sp-nav')).toHaveLength(1);
    expect(header.querySelectorAll('#sp-project')).toHaveLength(1);
  });
});

describe('authenticated scope', () => {
  const workload = {
    id: '9c2f',
    name: 'SWARM',
    workload_project_id: '9c2f',
    workload_project_name: 'SWARM',
    is_workload_project: true,
  };
  const other = {
    id: 'aa11',
    name: 'admin',
    workload_project_id: '9c2f',
    workload_project_name: 'SWARM',
    is_workload_project: false,
  };

  it('reports the workload project with no hint attached', () => {
    expect(SPConsole.projectState(workload)).toMatchObject({
      tone: 'ok',
      name: 'SWARM',
      note: null,
    });
  });

  it('names the workload project to switch to when another one is active', () => {
    const state = SPConsole.projectState(other);
    expect(state.tone).toBe('warn');
    expect(state.name).toBe('admin');
    expect(state.note).toContain('SWARM');
    expect(state.link).toBe('/');
  });

  it('falls back to a generic hint when the payload does not name the workload project', () => {
    const state = SPConsole.projectState({ ...other, workload_project_name: undefined });
    expect(state.tone).toBe('warn');
    expect(state.note).toBe(SPConsole.COPY.workloadHint(null));
  });

  it('warns instead of guessing on a payload that is not a project', () => {
    for (const payload of [null, undefined, 'SWARM', {}, { id: 'aa11' }, { name: 'admin' }]) {
      const state = SPConsole.projectState(payload);
      expect(state.tone).toBe('muted');
      expect(state.note).toBe(SPConsole.COPY.projectError);
    }
  });

  it('reads the scope from the same endpoint, same-origin and uncached', async () => {
    const calls = [];
    const fetchMock = (url, options) => {
      calls.push([url, options]);
      return Promise.resolve({ ok: true, json: () => Promise.resolve(workload) });
    };
    const state = await SPConsole.loadProject({ fetch: fetchMock });
    expect(calls).toEqual([
      ['/spvm-api/v1/project', { credentials: 'same-origin', cache: 'no-store' }],
    ]);
    expect(state.tone).toBe('ok');
  });

  it('resolves to the warning state on an HTTP error, a throw or unparsable JSON', async () => {
    const cases = [
      () => Promise.resolve({ ok: false }),
      () => Promise.reject(new Error('offline')),
      () => Promise.resolve({ ok: true, json: () => Promise.reject(new Error('not JSON')) }),
    ];
    for (const fetchMock of cases) {
      const state = await SPConsole.loadProject({ fetch: fetchMock });
      expect(state.tone).toBe('muted');
      expect(state.note).toBe(SPConsole.COPY.projectError);
    }
  });

  it('writes each scope state into the rendered shell', () => {
    page('<head></head><body><div class="sp-shell">'
      + '<header id="sp-shell" data-section="clusters"></header></div></body>');
    const header = SPConsole.renderShell({ document });
    const pill = () => header.querySelector('#sp-project');
    const note = () => header.querySelector('#sp-project-note');

    expect(pill().getAttribute('aria-live')).toBe('polite');
    expect(pill().textContent).toBe(SPConsole.COPY.projectChecking);

    SPConsole.applyProject(header, SPConsole.projectState(workload));
    expect(pill().textContent).toContain('SWARM');
    expect(pill().className).toBe('sp-pill');
    expect(note().hidden).toBe(true);

    SPConsole.applyProject(header, SPConsole.projectState(other));
    expect(pill().className).toContain('sp-pill-warn');
    expect(note().hidden).toBe(false);
    expect(note().querySelector('a').getAttribute('href')).toBe('/');
    expect(note().textContent).toContain(SPConsole.COPY.openSkyline);

    SPConsole.applyProject(header, SPConsole.projectState(null));
    expect(pill().textContent).toBe(SPConsole.COPY.projectUnknown);
    expect(note().textContent).toBe(SPConsole.COPY.projectError);
    expect(note().querySelector('a')).toBeNull();
  });
});

describe('page-version guard', () => {
  const meta = (content) =>
    page(`<head><meta name="sp-page" content="${content}"></head>`
      + '<body><div class="sp-shell"><header id="sp-shell"></header></div></body>');

  const check = (href, doc) => {
    const navigated = [];
    const status = SPConsole.checkPageVersion({
      document: doc || document,
      href,
      navigate: (target) => navigated.push(target),
    });
    return { status, navigated };
  };

  it('every page in the table declares a version, and the keys match the paths', () => {
    SPConsole.PAGES.forEach((entry) => {
      expect(Number.isInteger(entry.version)).toBe(true);
      expect(entry.key).toBe(SPConsole.pageKey(entry.path));
      expect(SPConsole.expectedVersion(entry.key)).toBe(entry.version);
    });
  });

  it('does nothing on a page that carries no sp-page meta', () => {
    page('<head></head><body><div class="sp-shell"></div></body>');
    expect(check('https://console.example.org/other.html').status).toBe('absent');
  });

  it('passes when the HTML declares the version this build expects', () => {
    const expected = SPConsole.expectedVersion('swarm-clusters');
    meta(`swarm-clusters/${expected}`);
    const result = check('https://console.example.org/swarm-clusters.html');
    expect(result.status).toBe('current');
    expect(result.navigated).toEqual([]);
  });

  it('reloads once with a fresh cache key when the HTML is from an older release', () => {
    const expected = SPConsole.expectedVersion('swarm-clusters');
    meta(`swarm-clusters/${expected + 7}`);
    const result = check('https://console.example.org/swarm-clusters.html?q=prod-01');
    expect(result.status).toBe('reloading');
    expect(result.navigated).toHaveLength(1);
    const url = new URL(result.navigated[0]);
    expect(url.searchParams.get('r')).toBe(String(expected));
    expect(url.searchParams.get('q')).toBe('prod-01');
  });

  it('never redirects twice — the reloaded URL already carries ?r', () => {
    const expected = SPConsole.expectedVersion('swarm-clusters');
    meta(`swarm-clusters/${expected + 7}`);
    const result = check(
      `https://console.example.org/swarm-clusters.html?r=${expected}`
    );
    expect(result.status).toBe('stale');
    expect(result.navigated).toEqual([]);
  });

  it('still spends its one redirect on a URL carrying an older release\'s ?r', () => {
    // A bookmark, a pinned tab or a pasted link can hold ?r=<older>. That URL
    // has never been fetched with this build's cache key, so it is still owed
    // its redirect; treating any ?r as "already tried" would strand exactly
    // those URLs on stale HTML, which is the case this guard exists for.
    const expected = SPConsole.expectedVersion('swarm-clusters');
    meta(`swarm-clusters/${expected - 1}`);
    const result = check(
      `https://console.example.org/swarm-clusters.html?r=${expected - 1}`
    );
    expect(result.status).toBe('reloading');
    expect(result.navigated).toHaveLength(1);
    expect(new URL(result.navigated[0]).searchParams.get('r')).toBe(String(expected));
  });

  it('stops only once ?r equals the version this build expects', () => {
    const expected = SPConsole.expectedVersion('swarm-clusters');
    meta(`swarm-clusters/${expected + 7}`);
    expect(check(`https://console.example.org/swarm-clusters.html?r=${expected}`).status)
      .toBe('stale');
    expect(check(`https://console.example.org/swarm-clusters.html?r=${expected + 1}`).status)
      .toBe('reloading');
    expect(check('https://console.example.org/swarm-clusters.html?r=').status)
      .toBe('reloading');
    expect(check('https://console.example.org/swarm-clusters.html?r=nonsense').status)
      .toBe('reloading');
  });

  it('stops at the banner for a page key this build does not know', () => {
    meta('swarm-retired/1');
    const result = check('https://console.example.org/swarm-retired.html');
    expect(result.status).toBe('stale');
    expect(result.navigated).toEqual([]);
  });

  it('treats a malformed sp-page value as no declaration at all', () => {
    for (const value of ['', 'swarm-clusters', 'swarm-clusters/', '/1', 'swarm-clusters/v2']) {
      meta(value);
      expect(SPConsole.declaredPage(document)).toBeNull();
      expect(check('https://console.example.org/swarm-clusters.html').status).toBe('absent');
    }
  });

  it('shows the stale banner once, as an alert, above the rest of the bar', () => {
    meta('swarm-clusters/999');
    const header = SPConsole.renderShell({ document, section: 'clusters' });
    SPConsole.showStaleBanner(header);
    SPConsole.showStaleBanner(header);
    const banners = header.querySelectorAll('.sp-banner');
    expect(banners).toHaveLength(1);
    expect(banners[0].getAttribute('role')).toBe('alert');
    expect(banners[0].textContent).toContain(SPConsole.COPY.staleLead);
  });
});

describe('narrow-nav overflow cue', () => {
  it('asks for the fade only while there is content past the trailing edge', () => {
    expect(SPConsole.navOverflow({ scrollWidth: 600, clientWidth: 360, scrollLeft: 0 })).toBe(true);
    expect(SPConsole.navOverflow({ scrollWidth: 600, clientWidth: 360, scrollLeft: 240 })).toBe(false);
    expect(SPConsole.navOverflow({ scrollWidth: 360, clientWidth: 360, scrollLeft: 0 })).toBe(false);
  });

  it('tolerates the fractional width a real layout produces', () => {
    // Sub-pixel slack is not content: a 0.4px or 0.8px remainder must not
    // leave the cue on after the operator has scrolled to the end.
    expect(SPConsole.navOverflow({ scrollWidth: 360.4, clientWidth: 360, scrollLeft: 0 })).toBe(false);
    expect(SPConsole.navOverflow({ scrollWidth: 600, clientWidth: 360, scrollLeft: 239.2 })).toBe(false);
    expect(SPConsole.navOverflow({ scrollWidth: 600, clientWidth: 360, scrollLeft: 230.5 })).toBe(true);
  });

  it('says no rather than throwing when the numbers are missing', () => {
    expect(SPConsole.navOverflow(null)).toBe(false);
    expect(SPConsole.navOverflow({})).toBe(false);
  });

  it('reflects the answer onto the attribute the stylesheet reads', () => {
    page('<head></head><body><div class="sp-shell">'
      + '<header id="sp-shell" data-section="clusters"></header></div></body>');
    const nav = SPConsole.renderShell({ document }).querySelector('nav.sp-nav');
    // jsdom lays nothing out, so both widths are 0 and the cue must be off.
    expect(nav.dataset.overflow).toBe('false');
  });
});

describe('init', () => {
  it('does not render or call the API on a document it is about to leave', async () => {
    const expected = SPConsole.expectedVersion('swarm-clusters');
    page(`<head><meta name="sp-page" content="swarm-clusters/${expected + 1}"></head>`
      + '<body><div class="sp-shell"><header id="sp-shell" data-section="clusters"></header></div></body>');
    const navigated = [];
    const fetchMock = jest.fn();
    const status = await SPConsole.init({
      document,
      href: 'https://console.example.org/swarm-clusters.html',
      navigate: (target) => navigated.push(target),
      fetch: fetchMock,
    });
    expect(status).toBe('reloading');
    expect(navigated).toHaveLength(1);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(document.querySelector('nav.sp-nav')).toBeNull();
  });

  it('renders the shell, the banner and the scope on a stale document', async () => {
    const expected = SPConsole.expectedVersion('swarm-clusters');
    page(`<head><meta name="sp-page" content="swarm-clusters/${expected + 1}"></head>`
      + '<body><div class="sp-shell"><header id="sp-shell" data-section="clusters"></header></div></body>');
    const status = await SPConsole.init({
      document,
      href: `https://console.example.org/swarm-clusters.html?r=${expected}`,
      navigate: () => {
        throw new Error('must not navigate twice');
      },
      fetch: () => Promise.resolve({ ok: false }),
    });
    expect(status).toBe('stale');
    expect(document.querySelector('.sp-banner')).not.toBeNull();
    expect(document.querySelector('nav.sp-nav')).not.toBeNull();
    expect(document.querySelector('#sp-project').textContent).toBe(SPConsole.COPY.projectUnknown);
  });

  it('renders the shell and the scope on a current document', async () => {
    const expected = SPConsole.expectedVersion('spvm-host-budgets');
    page(`<head><meta name="sp-page" content="spvm-host-budgets/${expected}"></head>`
      + '<body><div class="sp-shell"><header id="sp-shell" data-section="budgets"></header></div></body>');
    const status = await SPConsole.init({
      document,
      href: 'https://console.example.org/spvm-host-budgets.html',
      navigate: () => {
        throw new Error('must not navigate on a current page');
      },
      fetch: () =>
        Promise.resolve({
          ok: true,
          json: () => Promise.resolve({ id: '9c2f', name: 'SWARM', is_workload_project: true }),
        }),
    });
    expect(status).toBe('current');
    expect(document.querySelector('.sp-banner')).toBeNull();
    expect(document.querySelector('[aria-current="page"]').getAttribute('href')).toBe(
      '/spvm-host-budgets.html'
    );
    expect(document.querySelector('#sp-project').textContent).toContain('SWARM');
  });
});
