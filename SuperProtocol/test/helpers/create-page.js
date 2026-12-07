// SPDX-License-Identifier: Apache-2.0
// Mounts the real Create Swarm cluster page in jsdom, with the fake
// /spvm-api/v1/ from the fixtures. The tests drive the page the way a browser
// does: the markup is the shipped HTML, the scripts are the shipped scripts,
// in the order the page loads them.
//
// sp-shell.js is the one script that is not loaded: the page reads a single
// value from it (SPConsole.pageStatus), the shell has its own test file, and
// a test needs to choose that value rather than derive it.

const fs = require('fs');
const path = require('path');
const fixtures = require('../fixtures/swarm-create-fixtures');

const PAGE = path.join(__dirname, '../../assets/swarm-create.html');
const HTML = fs.readFileSync(PAGE, 'utf8');

/* <head> … </body>, which is what documentElement.innerHTML takes. */
const DOCUMENT = HTML.slice(
  HTML.indexOf('>', HTML.indexOf('<html')) + 1,
  HTML.lastIndexOf('</html>')
);

const SCRIPTS = [
  '../../assets/spvm-resource-requests.js',
  '../../assets/sp-request-log.js',
  '../../assets/swarm-create.js',
];

const NAMESPACES = ['SpvmResourceRequests', 'SPRequestLog', 'SPCreate'];

const REQUEST_ID = '00000000-0000-4000-8000-0000000000c1';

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
 * per load, so one turn is not enough. */
async function settle(turns = 10) {
  for (let turn = 0; turn < turns; turn += 1) {
    // eslint-disable-next-line no-await-in-loop
    await new Promise((resolve) => setImmediate(resolve));
  }
}

function dialog() {
  return document.getElementById('sp-confirm');
}

/* Fill the dialog the way an operator would: Confirm is the only answer that
 * submits anything, and Escape is Cancel. */
function answer(press) {
  const box = dialog();
  const button = box.querySelector(press === 'confirm' ? '.sp-dialog-accept' : '.sp-dialog-cancel');
  button.dispatchEvent(new window.Event('click', { bubbles: true }));
}

function field(id) {
  return document.getElementById(id);
}

function setValue(id, value) {
  const control = field(id);
  control.value = value;
  control.dispatchEvent(new window.Event(control.tagName === 'SELECT' ? 'change' : 'input'));
  return control;
}

function press(id) {
  field(id).dispatchEvent(new window.Event('click', { bubbles: true }));
}

/* Submit the form itself. jsdom does not run a browser's implicit submission,
 * so the event the page listens for is dispatched directly; native
 * constraint validation is the browser's half of the check and is covered by
 * the Playwright pass on the production build. */
function submitForm() {
  document.getElementById('create-form')
    .dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
}

/* Mount the page and run its own start(). `options.stored` seeds
 * sessionStorage, which is how a reload is reproduced. */
async function boot(options) {
  const settings = options || {};
  const calls = [];
  const api = fixtures.fakeFetch(settings.scenario || 'ready', calls, {
    outcome: settings.outcome || null,
  });

  sessionStorage.clear();
  document.documentElement.innerHTML = DOCUMENT;

  define('SP_CONSOLE_MANUAL_INIT', true);
  define('SPConsole', { pageStatus: settings.pageStatus || 'current' });
  define('fetch', (url, request) => {
    const result = api(url, request);
    /* What sessionStorage held at the moment the request left, which is how a
     * test proves a request ID was persisted before its POST. */
    const call = calls[calls.length - 1];
    if (call) call.session = { ...sessionStorage };
    return result;
  });
  define('crypto', { randomUUID: () => settings.requestId || REQUEST_ID });
  /* A migrated page answers every question in the dialog. Reaching
   * window.confirm() is a failure, not a fallback. */
  define('confirm', () => {
    throw new Error('window.confirm() was reached on a page that has a dialog');
  });
  installDialog();

  if (settings.stored) {
    sessionStorage.setItem('spvm.pendingClusterCreation.v1', JSON.stringify(settings.stored));
  }

  jest.resetModules();
  for (const name of NAMESPACES) delete window[name];
  // eslint-disable-next-line global-require, import/no-dynamic-require
  for (const script of SCRIPTS) require(script);

  const create = window.SPCreate;
  if (settings.start !== false) {
    await create.bootstrap();
    await settle();
  }

  return {
    calls: () => calls,
    posts: () => calls.filter((call) => call.method === 'POST'),
    creations: () => calls.filter(
      (call) => call.method === 'POST' && call.url.endsWith('/clusters')
    ),
    create,
    requests: window.SpvmResourceRequests,
    log: () => [...document.querySelectorAll('#request-log .sp-ev')].map(
      (row) => row.querySelector('p').textContent
    ),
    status: () => document.getElementById('status').textContent,
    stored: () => {
      const raw = sessionStorage.getItem('spvm.pendingClusterCreation.v1');
      return raw ? JSON.parse(raw) : null;
    },
    nodes: () => [...document.querySelectorAll('#nodes > fieldset')],
    placement: () => document.getElementById('placement-feedback').textContent,
    publication: () => document.getElementById('publication-readiness').textContent,
  };
}

function teardown() {
  sessionStorage.clear();
  jest.useRealTimers();
}

module.exports = {
  boot,
  settle,
  dialog,
  answer,
  field,
  setValue,
  press,
  submitForm,
  teardown,
  fixtures,
  REQUEST_ID,
  DOCUMENT,
  SCRIPTS,
};
