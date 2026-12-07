// SPDX-License-Identifier: Apache-2.0
// Mounts the real Host resource budgets page in jsdom, with the fake
// /spvm-api/v1/ from the fixtures. The tests drive the page the way a browser
// does: the markup is the shipped HTML, the scripts are the shipped scripts,
// in the order the page loads them.

const fs = require('fs');
const path = require('path');
const fixtures = require('../fixtures/spvm-host-fixtures');

const PAGE = path.join(__dirname, '../../assets/spvm-host-budgets.html');
const HTML = fs.readFileSync(PAGE, 'utf8');

/* <head> … </body>, which is what documentElement.innerHTML takes. */
const DOCUMENT = HTML.slice(
  HTML.indexOf('>', HTML.indexOf('<html')) + 1,
  HTML.lastIndexOf('</html>')
);

/* The page's own script order, which is load order and therefore the order in
 * which the namespaces appear. */
const SCRIPTS = [
  '../../assets/spvm-resource-requests.js',
  '../../assets/spvm-host-operations.js',
  '../../assets/spvm-host-pools.js',
  '../../assets/spvm-host-gpus.js',
  '../../assets/spvm-host-budgets.js',
];

const NAMESPACES = [
  'SpvmResourceRequests',
  'SpvmHostOperations',
  'SpvmPools',
  'SpvmGpus',
  'SpvmHostBudgets',
];

function define(name, value) {
  Object.defineProperty(window, name, { value, writable: true, configurable: true });
}

/* jsdom has HTMLDialogElement but neither showModal() nor close(). Without
 * them the page would fall back to window.confirm(), so the two methods a
 * modal dialog needs are supplied here and nothing else is faked. */
function installDialog() {
  const box = document.getElementById('sp-confirm');
  if (!box) return;
  let shown = false;
  Object.defineProperty(box, 'open', {
    configurable: true,
    get: () => shown,
    set: (value) => {
      shown = Boolean(value);
    },
  });
  box.showModal = () => {
    shown = true;
  };
  box.close = () => {
    if (!shown) return;
    shown = false;
    box.dispatchEvent(new Event('close'));
  };
}

/* Let every pending promise and microtask run. The page chains several awaits
 * per refresh, so one turn is not enough. */
async function settle(turns = 10) {
  for (let turn = 0; turn < turns; turn += 1) {
    // eslint-disable-next-line no-await-in-loop
    await new Promise((resolve) => setImmediate(resolve));
  }
}

function dialog() {
  return document.getElementById('sp-confirm');
}

function editorNamed(title, card) {
  const host = card || document.querySelector('#hosts > details.sp-card');
  return [...host.querySelectorAll('details.sp-more')].find(
    (node) => node.querySelector('summary').textContent === title
  );
}

function boot(options) {
  const settings = options || {};
  const calls = [];
  const state = { scenario: settings.scenario || 'healthy' };
  let api = fixtures.fakeFetch(state.scenario, calls);

  sessionStorage.clear();
  document.documentElement.innerHTML = DOCUMENT;

  /* The page scripts must not start themselves: a test decides when a
   * refresh happens, and what the fake API answers by then. */
  define('SP_CONSOLE_MANUAL_INIT', true);
  /* The shell's verdict on this document, which is all the page reads of it. */
  define('SPConsole', { pageStatus: settings.pageStatus || 'current' });
  define('fetch', (url, request) => {
    const answer = api(url, request);
    /* What sessionStorage held at the moment the request left, which is how a
     * test proves a request ID was persisted before its POST. */
    const call = calls[calls.length - 1];
    if (call) call.session = { ...sessionStorage };
    return answer;
  });
  define('crypto', { randomUUID: () => 'fixture-request-id' });
  /* A migrated page answers every question in the dialog. Reaching
   * window.confirm() is a failure, not a fallback. */
  define('confirm', () => {
    throw new Error('window.confirm() was reached on a page that has a dialog');
  });
  installDialog();

  jest.resetModules();
  for (const namespace of NAMESPACES) delete window[namespace];
  // eslint-disable-next-line global-require, import/no-dynamic-require
  for (const script of SCRIPTS) require(script);

  return {
    calls,
    posts: () => calls.filter((call) => call.method === 'POST'),
    setScenario: (name) => {
      state.scenario = name;
      api = fixtures.fakeFetch(name, calls);
    },
    requests: window.SpvmResourceRequests,
    budgets: window.SpvmHostBudgets,
    operations: window.SpvmHostOperations,
    pools: window.SpvmPools,
    gpus: window.SpvmGpus,
    cpuEditor: (card) => editorNamed('Change CPU & memory limits', card),
    poolEditor: (card) => editorNamed('Manage storage pools', card),
    gpuEditor: (card) => editorNamed('GPU devices & profiles', card),
  };
}

function teardown() {
  if (window.SpvmHostBudgets) window.SpvmHostBudgets.stop();
  if (window.SpvmHostOperations) window.SpvmHostOperations.stop();
  sessionStorage.clear();
}

module.exports = { boot, settle, dialog, teardown, DOCUMENT, SCRIPTS };
