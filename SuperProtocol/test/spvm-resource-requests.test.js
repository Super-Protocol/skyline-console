// SPDX-License-Identifier: Apache-2.0
// Unit tests for SuperProtocol/assets/spvm-resource-requests.js: the shared
// confirmation, the page-state guards and the NOT_FOUND dismissal.
//
// This module is loaded by a migrated page and by one that is still on the old
// stylesheet (spvm-settings.html), so both paths are pinned here: the dialog
// when the page declares one, window.confirm() with the unchanged wording when
// it does not.

const PATH = '../assets/spvm-resource-requests.js';

const DIALOG = `
  <dialog id="sp-confirm" class="sp-dialog">
    <div class="sp-dialog-body">
      <h2 class="sp-dialog-title"></h2>
      <div class="sp-dialog-copy"></div>
      <div class="sp-dialog-acts">
        <button type="button" class="sp-btn sp-dialog-cancel">Cancel</button>
        <button type="button" class="sp-btn sp-btn-primary sp-dialog-accept">Confirm</button>
      </div>
    </div>
  </dialog>`;

function define(name, value) {
  Object.defineProperty(window, name, { value, writable: true, configurable: true });
}

/* jsdom has HTMLDialogElement but neither showModal() nor close(). */
function installDialog() {
  const box = document.getElementById('sp-confirm');
  if (!box) return null;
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
  return box;
}

function load(options) {
  const settings = options || {};
  jest.resetModules();
  delete window.SpvmResourceRequests;
  document.documentElement.innerHTML = `<head></head><body>${
    settings.withDialog === false ? '' : DIALOG
  }</body>`;
  define('SPConsole', settings.pageStatus ? { pageStatus: settings.pageStatus } : undefined);
  define('confirm', jest.fn(() => settings.confirmAnswer === true));
  installDialog();
  // eslint-disable-next-line global-require
  require(PATH);
  return window.SpvmResourceRequests;
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

describe('the shared confirmation', () => {
  it('asks in the dialog the page declares, and resolves Confirm to true', async () => {
    const requests = load();
    const answer = requests.ask({
      question: 'Apply limits to compute-01?',
      items: ['64 vCPU / 768 GiB RAM'],
      lines: ['Only an empty host is permitted.'],
      confirm: 'Apply limits',
    });
    const box = document.getElementById('sp-confirm');
    expect(box.open).toBe(true);
    expect(box.querySelector('.sp-dialog-title').textContent).toBe('Apply limits to compute-01?');
    expect(box.querySelector('.sp-dialog-copy li').textContent).toBe('64 vCPU / 768 GiB RAM');
    expect(box.querySelector('.sp-dialog-copy p').textContent).toBe(
      'Only an empty host is permitted.'
    );
    expect(box.querySelector('.sp-dialog-accept').textContent).toBe('Apply limits');
    expect(window.confirm).not.toHaveBeenCalled();

    box.querySelector('.sp-dialog-accept').click();
    await expect(answer).resolves.toBe(true);
    expect(box.open).toBe(false);
  });

  it('resolves Cancel to false', async () => {
    const requests = load();
    const answer = requests.ask({ question: 'Apply?' });
    document.querySelector('.sp-dialog-cancel').click();
    await expect(answer).resolves.toBe(false);
  });

  it('resolves a dialog closed from outside — Escape — to false', async () => {
    const requests = load();
    const answer = requests.ask({ question: 'Apply?' });
    document.getElementById('sp-confirm').close();
    await expect(answer).resolves.toBe(false);
  });

  it('answers a second question false rather than losing the first', async () => {
    const requests = load();
    const first = requests.ask({ question: 'First?' });
    const second = requests.ask({ question: 'Second?' });
    await expect(second).resolves.toBe(false);
    // The dialog still shows the unanswered question.
    expect(document.querySelector('.sp-dialog-title').textContent).toBe('First?');
    document.querySelector('.sp-dialog-accept').click();
    await expect(first).resolves.toBe(true);
  });

  it('can ask again once the first question is answered', async () => {
    const requests = load();
    const first = requests.ask({ question: 'First?' });
    document.querySelector('.sp-dialog-cancel').click();
    await expect(first).resolves.toBe(false);
    const second = requests.ask({ question: 'Second?' });
    expect(document.querySelector('.sp-dialog-title').textContent).toBe('Second?');
    document.querySelector('.sp-dialog-accept').click();
    await expect(second).resolves.toBe(true);
  });

  it('leaves no copy from the previous question behind', async () => {
    const requests = load();
    const first = requests.ask({ question: 'First?', lines: ['A consequence.'] });
    document.querySelector('.sp-dialog-cancel').click();
    await first;
    requests.ask({ question: 'Second?' });
    expect(document.querySelector('.sp-dialog-copy').textContent).toBe('');
  });

  it('falls back to window.confirm on a page that declares no dialog', async () => {
    const requests = load({ withDialog: false, confirmAnswer: true });
    await expect(requests.ask({ question: 'Apply?', lines: ['Why.'] })).resolves.toBe(true);
    expect(window.confirm).toHaveBeenCalledWith('Apply?\nWhy.');
  });

  it('passes the exact original string when the caller carries one', async () => {
    const requests = load({ withDialog: false, confirmAnswer: false });
    const plain = 'Apply? Why. All on one line, exactly as it always was.';
    await expect(requests.ask({ question: 'Apply?', lines: ['Why.'], plain })).resolves.toBe(false);
    expect(window.confirm).toHaveBeenCalledWith(plain);
  });

  it('renders the same spec as one string for that fallback', () => {
    const requests = load();
    expect(requests.text({ question: 'Q?', items: ['one', 'two'], lines: ['because'] })).toBe(
      'Q?\none\ntwo\nbecause'
    );
    expect(requests.text({ question: 'Q?', plain: 'kept' })).toBe('kept');
  });
});

describe('the page-state guards', () => {
  it('treats a page with no shell as writable, because it has no guard', () => {
    const requests = load();
    expect(requests.stale()).toBe(false);
    expect(requests.leaving()).toBe(false);
    expect(requests.writable(document.createElement('p'))).toBe(true);
  });

  it('treats a current page as writable', () => {
    const requests = load({ pageStatus: 'current' });
    expect(requests.stale()).toBe(false);
    expect(requests.writable(null)).toBe(true);
  });

  it('refuses a write on a stale page and says why, once', () => {
    const requests = load({ pageStatus: 'stale' });
    const message = document.createElement('p');
    message.className = 'sp-status';
    message.textContent = 'Something earlier.';
    message.append(document.createElement('button'));

    expect(requests.stale()).toBe(true);
    expect(requests.writable(message)).toBe(false);
    expect(message.textContent).toBe(requests.COPY.stale);
    expect(message.className).toContain('sp-status-bad');
    // The control the earlier message carried is gone with it.
    expect(message.querySelector('button')).toBeNull();
  });

  it('reports a page that is being replaced as leaving, not as stale', () => {
    const requests = load({ pageStatus: 'reloading' });
    expect(requests.leaving()).toBe(true);
    expect(requests.stale()).toBe(false);
  });
});

describe('a request the project has no record of', () => {
  const found = { status: 'SUCCEEDED', request_id: 'r-1' };
  const lost = {
    status: 'NOT_FOUND',
    request_id: 'r-1',
    message: 'No request or result is recorded in the current project.',
  };

  it('passes through anything that is not NOT_FOUND', () => {
    const requests = load();
    const message = document.createElement('p');
    expect(requests.missing(found, message, 'key')).toBe(false);
    expect(message.textContent).toBe('');
  });

  it('offers to forget only the local record, and never resubmits', async () => {
    const requests = load();
    sessionStorage.setItem('key', JSON.stringify({ request_id: 'r-1' }));
    const message = document.createElement('p');
    document.body.append(message);

    expect(requests.missing(lost, message, 'key')).toBe(true);
    expect(message.textContent).toContain('NOT_FOUND');
    expect(message.textContent).toContain('Request: r-1');

    const dismiss = message.querySelector('button');
    // Both skins: the migrated page's and the one spvm-settings.html still uses.
    expect(dismiss.className).toBe('button secondary sp-btn sp-btn-sm');

    const refreshed = jest.fn();
    window.addEventListener('spvm-hosts-refresh', refreshed);
    dismiss.click();
    await settle();
    // The question is asked before anything is forgotten.
    expect(sessionStorage.getItem('key')).not.toBeNull();
    document.querySelector('.sp-dialog-cancel').click();
    await settle();
    expect(sessionStorage.getItem('key')).not.toBeNull();
    expect(refreshed).not.toHaveBeenCalled();

    dismiss.click();
    await settle();
    document.querySelector('.sp-dialog-accept').click();
    await settle();
    expect(sessionStorage.getItem('key')).toBeNull();
    expect(refreshed).toHaveBeenCalled();
    window.removeEventListener('spvm-hosts-refresh', refreshed);
  });

  it('never erases a newer request another view installed in this tab', async () => {
    const requests = load();
    sessionStorage.setItem('key', JSON.stringify({ request_id: 'r-1' }));
    const message = document.createElement('p');
    document.body.append(message);
    requests.missing(lost, message, 'key');

    message.querySelector('button').click();
    await settle();
    // Between the question and the answer, another view stored a new request.
    sessionStorage.setItem('key', JSON.stringify({ request_id: 'r-2' }));
    document.querySelector('.sp-dialog-accept').click();
    await settle();
    expect(JSON.parse(sessionStorage.getItem('key')).request_id).toBe('r-2');
  });

  it('keeps the wording of the dismissal it always had', async () => {
    const requests = load({ withDialog: false, confirmAnswer: false });
    sessionStorage.setItem('key', JSON.stringify({ request_id: 'r-1' }));
    const message = document.createElement('p');
    document.body.append(message);
    requests.missing(lost, message, 'key');
    message.querySelector('button').click();
    await settle();
    expect(window.confirm).toHaveBeenCalledWith(
      "Forget only this browser's saved request r-1? No server operation will be cancelled or "
        + 'repeated. Review any uncertain previous application before submitting a new change.'
    );
    expect(sessionStorage.getItem('key')).not.toBeNull();
  });
});

describe('the form controls every page builds', () => {
  it('labels every control, and describes it when there is a hint', () => {
    const requests = load();
    const parent = document.createElement('div');
    const { wrapper, control } = requests.field({
      label: 'CPU budget (vCPU)',
      hint: 'Leave CPU capacity for the host.',
      type: 'number',
      parent,
    });
    expect(parent.firstChild).toBe(wrapper);
    expect(wrapper.className).toBe('sp-field');
    expect(control.type).toBe('number');
    expect(wrapper.querySelector('label').htmlFor).toBe(control.id);
    expect(control.getAttribute('aria-describedby')).toBe(wrapper.querySelector('.sp-hint').id);
  });

  it('gives every control its own id', () => {
    const requests = load();
    const first = requests.field({ label: 'One' }).control;
    const second = requests.field({ label: 'Two' }).control;
    expect(first.id).not.toBe(second.id);
  });

  it('builds a select or a wide field when asked', () => {
    const requests = load();
    expect(requests.field({ label: 'Filesystem', control: 'select' }).control.tagName).toBe(
      'SELECT'
    );
    expect(requests.field({ label: 'Directory', wide: true }).wrapper.className).toBe(
      'sp-field sp-field-wide'
    );
  });

  it('puts a checkbox inside its own label, so it needs no id', () => {
    const requests = load();
    const { wrapper, control } = requests.check({ label: 'Enabled', checked: true });
    expect(wrapper.tagName).toBe('LABEL');
    expect(wrapper.firstChild).toBe(control);
    expect(control.checked).toBe(true);
    expect(wrapper.textContent).toBe('Enabled');
  });
});
