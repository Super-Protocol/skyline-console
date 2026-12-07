// SPDX-License-Identifier: Apache-2.0
// Unit tests for the Host resource budgets page: the logic that moved out of
// the DOM builders, the card the page renders from a fixture catalog, the
// confirmation that gates a CPU/RAM edit, and the refusal to write on a
// document the shell marked stale.

const fixtures = require('./fixtures/spvm-host-fixtures');
const { boot, settle, dialog, teardown } = require('./helpers/page');

afterEach(teardown);

describe('formatting', () => {
  let format;

  beforeEach(() => {
    ({ format } = boot().budgets);
  });

  it('reports an unconfigured budget as unconfigured, not as zero', () => {
    expect(format.cpuBudget(null)).toBe('Not configured');
    expect(format.memory(null)).toBe('Not configured');
  });

  it('converts MiB to GiB, and keeps enough digits to show it is not whole', () => {
    expect(format.memory(1048576)).toBe('1,024 GiB');
    expect(format.memory(786432)).toBe('768 GiB');
    // 1 MiB short of 16 TiB: the exact form has to show the fraction, because
    // that is what the exact-whole-MiB rule is about.
    expect(format.memory(16777215, true)).toBe('16,383.9990234375 GiB');
    expect(format.memory(16777215)).toBe('16,384 GiB');
  });

  it('groups a large CPU count instead of printing a bare integer', () => {
    expect(format.cpuBudget(1020)).toBe('1,020 vCPU');
    expect(format.number(987654321)).toBe('987,654,321');
  });
});

describe('lifecycle state', () => {
  let budgets;

  beforeEach(() => {
    budgets = boot().budgets;
  });

  const enabled = () => fixtures.lifecycle().hosts[0];

  it('reads an enabled host as enabled, and lets it be disabled', () => {
    const state = enabled();
    const view = budgets.lifecycleView(state, state.observed_at + 10);
    expect(view.status).toBe('ENABLED');
    expect(view.tone).toBe('ok');
    expect(view.unknown).toBe(false);
    expect(view.summary).toBe('TDX · Nova enabled · Technical readiness: ready');
    expect(view.notice).toBe('');
    // Already enabled, so there is nothing to enable.
    expect(view.canEnable).toBe(false);
    expect(view.canDisable).toBe(true);
  });

  it('calls an observation older than three minutes unknown and blocks Enable', () => {
    const state = enabled();
    const view = budgets.lifecycleView(state, state.observed_at + 181);
    expect(view.unknown).toBe(true);
    expect(view.stale).toBe(true);
    expect(view.status).toBe('UNKNOWN');
    expect(view.notice).toContain('Host status is out of date');
    expect(view.canEnable).toBe(false);
    // A host that still reports resources may always be disabled.
    expect(view.canDisable).toBe(true);
  });

  it('keeps an observation inside three minutes', () => {
    const state = enabled();
    expect(budgets.lifecycleView(state, state.observed_at + 179).stale).toBe(false);
  });

  it('treats the worker saying so as stale, whatever the timestamp says', () => {
    const state = enabled();
    state.blockers = ['LIFECYCLE_OBSERVATION_STALE'];
    const view = budgets.lifecycleView(state, state.observed_at);
    expect(view.stale).toBe(true);
    // The stale marker is the reason, not a second blocker to list.
    expect(view.notice).toBe(budgets.COPY.observationStale);
  });

  it('says a missing observation is missing instead of inventing a state', () => {
    const view = budgets.lifecycleView(undefined, fixtures.seconds());
    expect(view.status).toBe('UNKNOWN');
    expect(view.tone).toBe('warn');
    expect(view.summary).toBe('Launch mode unknown · Nova unknown · Technical readiness: unknown');
    expect(view.notice).toBe(budgets.COPY.observationMissing);
    expect(view.canEnable).toBe(false);
    expect(view.canDisable).toBe(false);
  });

  it('never offers Enable on an unconfigured host, blockers aside', () => {
    const state = fixtures.lifecycle().hosts[1];
    state.blockers = [];
    expect(budgets.lifecycleView(state, state.observed_at).canEnable).toBe(false);
  });

  it('never offers Enable while a blocker stands', () => {
    const state = enabled();
    state.status = 'DISABLED';
    expect(budgets.lifecycleView(state, state.observed_at).canEnable).toBe(true);
    state.blockers = ['ACTIVE_INSTANCES_PRESENT'];
    const view = budgets.lifecycleView(state, state.observed_at);
    expect(view.canEnable).toBe(false);
    expect(view.notice).toBe('ACTIVE INSTANCES PRESENT');
  });

  it('names a launch mode only when the host reports one', () => {
    expect(budgets.launchMode({ mode: 'tdx' })).toBe('TDX');
    expect(budgets.launchMode({ mode: 'sev-snp' })).toBe('SEV-SNP');
    expect(budgets.launchMode({ mode: 'untrusted' })).toBe('Non-CC · debug only');
    expect(budgets.launchMode({ mode: 'something-new' })).toBe('Launch mode unknown');
    expect(budgets.launchMode(null)).toBe('Launch mode unknown');
  });
});

describe('CPU and memory validation', () => {
  let budgets;
  let host;

  beforeEach(() => {
    budgets = boot().budgets;
    [host] = fixtures.budgets().hosts;
  });

  const draft = (overrides) => ({
    vcpus: 96,
    memory_mb: 786432,
    pools: [{ id: 'state-nvme', budget_gib: 2400, reserve_gib: 200 }],
    ...overrides,
  });

  it('accepts the budget the fixture host already runs', () => {
    expect(budgets.validateBudget(host, draft())).toBeNull();
  });

  it('refuses a CPU budget that is not a positive whole number', () => {
    expect(budgets.validateBudget(host, draft({ vcpus: 0 }))).toBe(budgets.COPY.errorCpu);
    expect(budgets.validateBudget(host, draft({ vcpus: 1.5 }))).toBe(budgets.COPY.errorCpu);
    expect(budgets.validateBudget(host, draft({ vcpus: NaN }))).toBe(budgets.COPY.errorCpu);
  });

  it('refuses a memory budget that is not an exact whole number of MiB', () => {
    // 0.5 GiB is 512 MiB and is allowed; 1/3 GiB is not a whole MiB.
    expect(budgets.validateBudget(host, draft({ memory_mb: 512 }))).toBeNull();
    expect(budgets.validateBudget(host, draft({ memory_mb: (1 / 3) * 1024 }))).toBe(
      budgets.COPY.errorRam
    );
    expect(budgets.validateBudget(host, draft({ memory_mb: 0 }))).toBe(budgets.COPY.errorRam);
  });

  it('insists the host keeps a positive reserve of its own hardware', () => {
    expect(budgets.validateBudget(host, draft({ vcpus: 128 }))).toBe(budgets.COPY.errorReserve);
    expect(budgets.validateBudget(host, draft({ memory_mb: 1048576 }))).toBe(
      budgets.COPY.errorReserve
    );
    expect(budgets.validateBudget(host, draft({ vcpus: 127 }))).toBeNull();
  });

  it('sends the operator back to the pool editor when a pool no longer fits', () => {
    const tooBig = draft({
      pools: [{ id: 'state-nvme', budget_gib: 3000, reserve_gib: 200 }],
    });
    expect(budgets.validateBudget(host, tooBig)).toBe(budgets.COPY.errorPools);
    const unknownPool = draft({ pools: [{ id: 'gone', budget_gib: 1, reserve_gib: 1 }] });
    expect(budgets.validateBudget(host, unknownPool)).toBe(budgets.COPY.errorPools);
  });
});

describe('the host catalog', () => {
  it('lists one card per host, with its state in the collapsed head', async () => {
    const page = boot();
    await page.budgets.refresh();
    await settle();

    const cards = document.querySelectorAll('#hosts > details.sp-card');
    expect(cards).toHaveLength(2);
    expect(cards[0].querySelector('.sp-card-name').textContent).toBe('compute-01');
    expect(cards[0].querySelector('.sp-badge').textContent).toBe('ENABLED');
    expect(cards[0].className).toBe('sp-card');
    // The unconfigured host needs a human, and says so without being opened.
    expect(cards[1].querySelector('.sp-badge').textContent).toBe('UNCONFIGURED');
    expect(cards[1].className).toContain('sp-card-warn');
    expect(document.getElementById('status').textContent).toBe(
      '2 compute hosts · 1 available for changes · 1 blocked'
    );
  });

  it('starts every host collapsed and remembers the one that was opened', async () => {
    const page = boot();
    await page.budgets.refresh();
    await settle();

    const first = document.querySelector('#hosts > details.sp-card');
    expect(first.open).toBe(false);

    // jsdom does not implement <details>, so the open state is set the way a
    // browser would and the toggle event is raised by hand.
    first.open = true;
    first.dispatchEvent(new Event('toggle'));

    await page.budgets.refresh();
    await settle();
    const cards = document.querySelectorAll('#hosts > details.sp-card');
    expect(cards[0].open).toBe(true);
    expect(cards[1].open).toBe(false);

    cards[0].open = false;
    cards[0].dispatchEvent(new Event('toggle'));
    await page.budgets.refresh();
    await settle();
    expect(document.querySelector('#hosts > details.sp-card').open).toBe(false);
  });

  it('says so when no host has been delegated, and renders no card', async () => {
    const page = boot({ scenario: 'empty' });
    await page.budgets.refresh();
    await settle();
    expect(document.querySelectorAll('#hosts > details')).toHaveLength(0);
    expect(document.getElementById('status').textContent).toBe(
      'No hosts have been delegated for resource management.'
    );
  });

  it('shows the API error and clears the list rather than keeping stale cards', async () => {
    const page = boot();
    await page.budgets.refresh();
    await settle();
    expect(document.querySelectorAll('#hosts > details')).toHaveLength(2);

    page.setScenario('error');
    await page.budgets.refresh();
    await settle();
    expect(document.querySelectorAll('#hosts > details')).toHaveLength(0);
    const status = document.getElementById('status');
    expect(status.className).toContain('sp-status-bad');
    expect(status.textContent).toContain('The host catalog is unavailable');
  });

  it('keeps an identifier intact and lets its wrapper scroll instead', async () => {
    const page = boot({ scenario: 'long' });
    await page.budgets.refresh();
    await settle();
    const wrap = document.querySelector('#hosts .sp-table-wrap');
    // A region a mouse can scroll has to be reachable by keyboard.
    expect(wrap.getAttribute('tabindex')).toBe('0');
    expect(wrap.querySelector('caption').textContent).toBe('CPU and memory budget');
  });
});

describe('the CPU and memory edit', () => {
  async function openEditor(options) {
    const page = boot(options);
    await page.budgets.refresh();
    await settle();
    const editor = page.cpuEditor();
    const [cpu, ram] = editor.querySelectorAll('input[type="number"]');
    const buttons = editor.querySelectorAll('button');
    return { page, editor, cpu, ram, apply: buttons[0], cancel: buttons[1] };
  }

  it('fills the editor with what the host runs now', async () => {
    const { cpu, ram } = await openEditor();
    expect(cpu.value).toBe('96');
    expect(ram.value).toBe('768');
    // Every control the page builds carries a label a screen reader reaches.
    expect(document.querySelector(`label[for="${cpu.id}"]`).textContent).toBe(
      'CPU budget (vCPU)'
    );
  });

  it('refuses an impossible budget before anything is asked or sent', async () => {
    const { page, cpu, apply, editor } = await openEditor();
    cpu.value = '128';
    apply.click();
    await settle();
    expect(editor.querySelector('.sp-status').textContent).toBe(
      'CPU/RAM budgets must leave a positive reserve for the host.'
    );
    expect(page.posts()).toHaveLength(0);
  });

  it('asks before applying, and Cancel submits nothing at all', async () => {
    const { page, cpu, apply } = await openEditor();
    cpu.value = '64';
    apply.click();
    await settle();

    const box = dialog();
    expect(box.open).toBe(true);
    expect(box.querySelector('.sp-dialog-title').textContent).toBe(
      'Apply CPU and memory limits to compute-01?'
    );
    const copy = box.querySelector('.sp-dialog-copy').textContent;
    expect(copy).toContain('64 vCPU / 768 GiB RAM');
    expect(copy).toContain('Storage pool budgets and reserves remain unchanged.');
    expect(copy).toContain('the host stays disabled until a separate Enable');

    box.querySelector('.sp-dialog-cancel').click();
    await settle();
    expect(box.open).toBe(false);
    expect(page.posts()).toHaveLength(0);
    expect(sessionStorage.getItem('spvm.hostBudget.compute-01')).toBeNull();
  });

  it('submits exactly one request, with the request ID stored before the POST', async () => {
    const { page, cpu, apply } = await openEditor();
    cpu.value = '64';
    apply.click();
    await settle();
    dialog().querySelector('.sp-dialog-accept').click();
    await settle();

    const posts = page.posts();
    expect(posts).toHaveLength(1);
    expect(posts[0].url).toBe('/spvm-api/v1/host-budgets');
    expect(posts[0].body).toEqual({
      host: 'compute-01',
      generation: 7,
      request_id: 'fixture-request-id',
      budget: {
        vcpus: 64,
        memory_mb: 786432,
        pools: [{ id: 'state-nvme', budget_gib: 2400, reserve_gib: 200 }],
      },
    });
    // The request ID is persisted before the POST leaves, so a reload
    // inspects the same request instead of creating a replacement.
    expect(JSON.parse(posts[0].session['spvm.hostBudget.compute-01']).request_id).toBe(
      'fixture-request-id'
    );
    // A second click cannot start a second request for the same edit.
    apply.click();
    await settle();
    expect(page.posts()).toHaveLength(1);
  });

  it('Escape answers the question the same way Cancel does', async () => {
    const { page, cpu, apply } = await openEditor();
    cpu.value = '64';
    apply.click();
    await settle();
    // A modal <dialog> closes itself on Escape; that is the Cancel answer.
    dialog().close();
    await settle();
    expect(page.posts()).toHaveLength(0);
  });

  it('opens by itself on a host that was never configured', async () => {
    const page = boot();
    await page.budgets.refresh();
    await settle();
    const unconfigured = document.querySelectorAll('#hosts > details.sp-card')[1];
    expect(page.cpuEditor(unconfigured).open).toBe(true);
  });

  it('cannot be edited at all while the host is blocked', async () => {
    const page = boot();
    await page.budgets.refresh();
    await settle();
    const blocked = document.querySelectorAll('#hosts > details.sp-card')[1];
    const editor = page.cpuEditor(blocked);
    expect(editor.querySelector('fieldset').disabled).toBe(true);
    expect(editor.querySelectorAll('button')[0].disabled).toBe(true);
    const notes = [...blocked.querySelectorAll('.sp-note-bad')].map((node) => node.textContent);
    // The scheduling notice names the blocker; the resource notice says what
    // the operator cannot do about it yet.
    expect(notes.some((text) => text.includes('NO ENABLED STATE POOL'))).toBe(true);
    expect(notes.some((text) => text.includes('Resource changes are blocked'))).toBe(true);
    const checks = [...blocked.querySelectorAll('details.sp-more summary')].map(
      (node) => node.textContent
    );
    expect(checks).toContain('View blocking checks');
  });
});

describe('scheduling', () => {
  async function controls(options) {
    const page = boot(options);
    await page.budgets.refresh();
    await settle();
    const card = document.querySelector('#hosts > details.sp-card');
    const panel = card.querySelector('.sp-panel');
    const buttons = panel.querySelectorAll('button');
    return { page, panel, enable: buttons[0], disable: buttons[1] };
  }

  it('offers Disable on an enabled host and not Enable', async () => {
    const { enable, disable, panel } = await controls();
    expect(enable.disabled).toBe(true);
    expect(disable.disabled).toBe(false);
    expect(panel.querySelector('.sp-hint').textContent).toBe(
      'TDX · Nova enabled · Technical readiness: ready'
    );
  });

  it('asks before disabling, and keeps the confirmation it always had', async () => {
    const { page, disable } = await controls();
    disable.click();
    await settle();
    const box = dialog();
    expect(box.querySelector('.sp-dialog-title').textContent).toBe(
      'Disable new launches on compute-01?'
    );
    expect(box.querySelector('.sp-dialog-copy').textContent).toContain(
      'Running VMs and already accepted operations will continue.'
    );
    box.querySelector('.sp-dialog-accept').click();
    await settle();
    const posts = page.posts();
    expect(posts).toHaveLength(1);
    expect(posts[0].url).toBe('/spvm-api/v1/host-lifecycle');
    expect(posts[0].body).toEqual({
      request_id: 'fixture-request-id',
      host: 'compute-01',
      generation: 7,
      enabled: false,
    });
  });

  it('submits nothing when the host moved while the question was on screen', async () => {
    const { page, disable, panel } = await controls();
    disable.click();
    await settle();
    // A modal dialog does not block the 30-second refresh, so the state the
    // question was asked about can be replaced before it is answered.
    const moved = fixtures.lifecycle().hosts[0];
    moved.generation = 8;
    page.budgets.lifecycleUpdates.get('compute-01')(moved);

    dialog().querySelector('.sp-dialog-accept').click();
    await settle();
    expect(page.posts()).toHaveLength(0);
    expect(panel.querySelector('.sp-status').textContent).toBe(page.budgets.COPY.errorMoved);
  });
});

describe('a card that was rebuilt while the question stood', () => {
  /* A modal <dialog> does not stop the page the way window.confirm() did: the
   * 30-second lifecycle refresh, and a spvm-hosts-refresh raised by an
   * operation that reached SUCCEEDED, both rebuild every card underneath the
   * dialog. The closure that asked the question is then detached, and its
   * answer must submit nothing — neither the request ID it would create nor
   * the worker's answer could ever reach the operator. */

  it('submits no CPU and memory change', async () => {
    const page = boot();
    await page.budgets.refresh();
    await settle();
    const editor = page.cpuEditor();
    editor.querySelectorAll('input[type="number"]')[0].value = '64';
    editor.querySelectorAll('button')[0].click();
    await settle();
    expect(dialog().open).toBe(true);

    await page.budgets.refresh();
    await settle();
    expect(editor.isConnected).toBe(false);

    dialog().querySelector('.sp-dialog-accept').click();
    await settle();
    expect(page.posts()).toHaveLength(0);
    expect(sessionStorage.getItem('spvm.hostBudget.compute-01')).toBeNull();
  });

  it('submits no scheduling change', async () => {
    const page = boot();
    await page.budgets.refresh();
    await settle();
    const panel = document.querySelector('#hosts > details.sp-card .sp-panel');
    panel.querySelectorAll('button')[1].click();
    await settle();
    expect(dialog().open).toBe(true);

    await page.budgets.refresh();
    await settle();

    dialog().querySelector('.sp-dialog-accept').click();
    await settle();
    expect(page.posts()).toHaveLength(0);
    expect(sessionStorage.getItem('spvm.hostLifecycle.compute-01')).toBeNull();
  });

  it('submits no pool change', async () => {
    const page = boot();
    await page.budgets.refresh();
    await settle();
    const editor = page.poolEditor();
    [...editor.querySelectorAll('button')]
      .find((node) => node.textContent === 'Review and apply pools')
      .click();
    await settle();
    expect(dialog().open).toBe(true);

    await page.budgets.refresh();
    await settle();

    dialog().querySelector('.sp-dialog-accept').click();
    await settle();
    expect(page.posts()).toHaveLength(0);
    expect(sessionStorage.getItem('spvm.hostPools.compute-01')).toBeNull();
  });

  it('submits no GPU change', async () => {
    const page = boot();
    await page.budgets.refresh();
    await settle();
    const editor = page.gpuEditor();
    [...editor.querySelectorAll('button')]
      .find((node) => node.textContent === 'Apply GPU configuration')
      .click();
    await settle();
    expect(dialog().open).toBe(true);

    await page.budgets.refresh();
    await settle();

    dialog().querySelector('.sp-dialog-accept').click();
    await settle();
    expect(page.posts()).toHaveLength(0);
    expect(sessionStorage.getItem('spvm.hostGpu.compute-01')).toBeNull();
  });

  it('never lets a GPU editor overwrite a request another copy of it stored', async () => {
    const page = boot();
    await page.budgets.refresh();
    await settle();
    const save = [...page.gpuEditor().querySelectorAll('button')].find(
      (node) => node.textContent === 'Save name'
    );

    /* This editor was built when nothing was stored, so it believes it is
     * free. Another copy of the same editor — the one that asked a question
     * before this card replaced it — then stored its request. */
    const key = 'spvm.hostGpu.compute-01';
    const inFlight = JSON.stringify({ request_id: 'in-flight', host: 'compute-01' });
    sessionStorage.setItem(key, inFlight);

    save.click();
    await settle();
    expect(page.posts()).toHaveLength(0);
    // The first request ID is still the one a human can quote.
    expect(sessionStorage.getItem(key)).toBe(inFlight);
  });

  it('re-measures the host before a scheduling change it already asked about', async () => {
    const page = boot();
    await page.budgets.refresh();
    await settle();
    const panel = document.querySelector('#hosts > details.sp-card .sp-panel');
    panel.querySelectorAll('button')[1].click();
    await settle();

    // The 30-second refresh reports the host with nothing left to disable,
    // at the same generation the question was asked about.
    const moved = fixtures.lifecycle().hosts[0];
    moved.nova_status = 'disabled';
    moved.resources = { enabled: false };
    page.budgets.lifecycleUpdates.get('compute-01')(moved);

    dialog().querySelector('.sp-dialog-accept').click();
    await settle();
    expect(page.posts()).toHaveLength(0);
    expect(panel.querySelector('.sp-status').textContent).toBe(page.budgets.COPY.errorMoved);
  });
});

describe('a document the shell marked stale', () => {
  it('refuses the CPU and memory write, and says why', async () => {
    const page = boot({ pageStatus: 'stale' });
    await page.budgets.refresh();
    await settle();
    const editor = page.cpuEditor();
    const apply = editor.querySelectorAll('button')[0];
    apply.click();
    await settle();
    expect(editor.querySelector('.sp-status').textContent).toBe(
      page.requests.COPY.stale
    );
    expect(dialog().open).toBe(false);
    expect(page.posts()).toHaveLength(0);
  });

  it('refuses the scheduling write', async () => {
    const page = boot({ pageStatus: 'stale' });
    await page.budgets.refresh();
    await settle();
    const panel = document.querySelector('#hosts > details.sp-card .sp-panel');
    panel.querySelectorAll('button')[1].click();
    await settle();
    expect(panel.querySelector('.sp-status').textContent).toBe(page.requests.COPY.stale);
    expect(page.posts()).toHaveLength(0);
  });

  it('refuses the pool write', async () => {
    const page = boot({ pageStatus: 'stale' });
    await page.budgets.refresh();
    await settle();
    const editor = page.poolEditor();
    const apply = [...editor.querySelectorAll('button')].find(
      (node) => node.textContent === 'Review and apply pools'
    );
    apply.click();
    await settle();
    expect(editor.querySelector('.sp-status').textContent).toBe(page.requests.COPY.stale);
    expect(page.posts()).toHaveLength(0);
  });

  it('refuses the GPU write', async () => {
    const page = boot({ pageStatus: 'stale' });
    await page.budgets.refresh();
    await settle();
    const editor = page.gpuEditor();
    const save = [...editor.querySelectorAll('button')].find(
      (node) => node.textContent === 'Save name'
    );
    save.click();
    await settle();
    expect(editor.querySelector('.sp-status').textContent).toBe(page.requests.COPY.stale);
    expect(page.posts()).toHaveLength(0);
  });

  it('still lets the page be read', async () => {
    const page = boot({ pageStatus: 'stale' });
    await page.budgets.refresh();
    await settle();
    expect(document.querySelectorAll('#hosts > details.sp-card')).toHaveLength(2);
  });
});

describe('the storage pool editor', () => {
  it('renders one draft row per registered pool, from the catalog', async () => {
    const page = boot();
    await page.budgets.refresh();
    await settle();
    const editor = page.poolEditor();
    expect(editor.querySelector('summary').textContent).toBe('Manage storage pools');

    const rows = editor.querySelectorAll('.sp-fields > .sp-panel');
    expect(rows).toHaveLength(1);
    const inputs = rows[0].querySelectorAll('input, select');
    expect(inputs[0].value).toBe('state-nvme');
    expect(inputs[1].value).toBe('fs-nvme-0');
    expect(inputs[2].value).toBe('/var/lib/spvm/state');
    expect(inputs[3].value).toBe('2400');
    expect(inputs[4].value).toBe('200');
    expect(inputs[5].checked).toBe(true);
  });

  it('lists every detected filesystem, and why an ineligible one is excluded', async () => {
    const page = boot();
    await page.budgets.refresh();
    await settle();
    const lines = [...page.poolEditor().querySelectorAll('.sp-items li')].map(
      (node) => node.textContent
    );
    expect(lines).toHaveLength(3);
    expect(lines[0]).toBe('/var/lib/spvm · ext4 · 3100 GiB free / 3576 GiB total');
    expect(lines[1]).toContain('root filesystem');
    expect(lines[2]).toContain('excluded: network filesystem');
  });

  it('offers only an eligible filesystem, and never silently drops the current one', async () => {
    const page = boot();
    await page.budgets.refresh();
    await settle();
    const select = page.poolEditor().querySelector('select');
    const options = [...select.options].map((option) => [option.value, option.disabled]);
    // The placeholder, the two eligible filesystems; the NFS mount is offered
    // and disabled only when it is the pool's current filesystem.
    expect(options).toEqual([
      ['', true],
      ['fs-nvme-0', false],
      ['fs-root', false],
    ]);
  });

  it('warns when the chosen filesystem is the root filesystem', async () => {
    const page = boot();
    await page.budgets.refresh();
    await settle();
    const editor = page.poolEditor();
    const warning = editor.querySelector('.sp-note');
    expect(warning.hidden).toBe(true);
    const select = editor.querySelector('select');
    select.value = 'fs-root';
    select.dispatchEvent(new Event('change'));
    expect(warning.hidden).toBe(false);
    expect(warning.textContent).toContain('shares the root filesystem');
  });

  it('says so instead of rendering an editor when pools are not delegated', async () => {
    const pools = window.SpvmPools;
    const editor = pools.editor(undefined, 'Pool management is unavailable.');
    expect(editor.querySelector('.sp-note').textContent).toContain(
      'Pool management is unavailable.'
    );
    expect(editor.querySelectorAll('input')).toHaveLength(0);
  });
});

describe('pool validation', () => {
  let pools;
  let known;

  beforeEach(() => {
    boot();
    pools = window.SpvmPools;
    const host = fixtures.pools().hosts[0];
    known = new Map(
      host.filesystems.filter((entry) => entry.eligible).map((entry) => [entry.filesystem_id, entry])
    );
  });

  const pool = (overrides) => ({
    id: 'state-nvme',
    filesystem_id: 'fs-nvme-0',
    path: '/var/lib/spvm/state',
    budget_gib: 2400,
    reserve_gib: 200,
    enabled: true,
    ...overrides,
  });

  it('accepts the registration the fixture host already has', () => {
    expect(pools.validatePools([pool()], known)).toBeNull();
  });

  it('insists on a usable pool ID, and on unique ones', () => {
    expect(pools.validatePools([pool({ id: '' })], known)).toBe(pools.COPY.errorId);
    expect(pools.validatePools([pool({ id: '1nvme' })], known)).toBe(pools.COPY.errorId);
    expect(pools.validatePools([pool({ id: 'NVMe' })], known)).toBe(pools.COPY.errorId);
    expect(
      pools.validatePools([pool(), pool({ path: '/var/lib/spvm/other' })], known)
    ).toBe(pools.COPY.errorId);
  });

  it('insists on an eligible filesystem', () => {
    expect(pools.validatePools([pool({ filesystem_id: 'fs-nfs-0' })], known)).toBe(
      pools.COPY.errorFilesystem
    );
    expect(pools.validatePools([pool({ filesystem_id: '' })], known)).toBe(
      pools.COPY.errorFilesystem
    );
  });

  it('insists on a canonical directory below the chosen mount', () => {
    for (const path of [
      'var/lib/spvm/state',
      '/var/lib/spvm/state/',
      '/var/lib/spvm/../state',
      '/var/lib/spvm',
      '/srv/state',
    ]) {
      expect(pools.validatePools([pool({ path })], known)).toBe(pools.COPY.errorDirectory);
    }
    // The root filesystem is the one mount a path does not have to sit under.
    expect(
      pools.validatePools(
        [pool({ filesystem_id: 'fs-root', path: '/srv/state', budget_gib: 100, reserve_gib: 20 })],
        known
      )
    ).toBeNull();
  });

  it('refuses two pools whose directories contain one another', () => {
    const outer = pool();
    const inner = pool({ id: 'state-inner', path: '/var/lib/spvm/state/inner', enabled: false });
    expect(pools.validatePools([outer, inner], known)).toBe(pools.COPY.errorOverlap);
  });

  it('refuses a budget plus reserve that does not fit the free space', () => {
    expect(pools.validatePools([pool({ budget_gib: 3000 })], known)).toBe(pools.COPY.errorSize);
    expect(pools.validatePools([pool({ budget_gib: 0 })], known)).toBe(pools.COPY.errorSize);
    expect(pools.validatePools([pool({ reserve_gib: 1.5 })], known)).toBe(pools.COPY.errorSize);
    // A disabled pool reserves nothing, so it is not measured against free space.
    expect(pools.validatePools([pool({ budget_gib: 3000, enabled: false })], known)).toBeNull();
  });

  it('refuses two enabled pools on one filesystem', () => {
    const second = pool({ id: 'state-second', path: '/var/lib/spvm/second', budget_gib: 100 });
    expect(pools.validatePools([pool(), second], known)).toBe(pools.COPY.errorShared);
    second.enabled = false;
    expect(pools.validatePools([pool(), second], known)).toBeNull();
  });

  it('keeps the confirmation it always had, one line per pool', () => {
    expect(pools.poolSummary(pool())).toBe(
      'state-nvme: enabled · /var/lib/spvm/state · 2400 GiB + 200 GiB reserve'
    );
    const spec = pools.COPY.confirmApply('compute-01', [pools.poolSummary(pool())]);
    expect(spec.plain).toBe(
      'Apply pool configuration to compute-01?\n'
        + 'state-nvme: enabled · /var/lib/spvm/state · 2400 GiB + 200 GiB reserve\n'
        + 'Existing disk files stay in place and are not imported as VMs. New disks use these '
        + 'exact directories and may overwrite old, unregistered same-UUID files. Old reservation '
        + 'metadata in a newly selected directory is backed up before fresh bookkeeping is '
        + 'initialized. A host without an enabled pool is UNCONFIGURED and cannot admit any new '
        + 'VM. The host remains disabled after applying changes.'
    );
  });
});

describe('the GPU editor', () => {
  it('renders a profile name, a device and its detected hardware', async () => {
    const page = boot();
    await page.budgets.refresh();
    await settle();
    const editor = page.gpuEditor();
    expect(editor.querySelector('summary').textContent).toBe('GPU devices & profiles');

    const legends = [...editor.querySelectorAll('legend')].map((node) => node.textContent);
    expect(legends).toEqual(['GPU profile', 'NVIDIA H100 80GB HBM3', 'PCI device']);
    expect(editor.querySelector('input[type="text"]').value).toBe('H100 80GB SXM');

    const detected = [...editor.querySelectorAll('.sp-hint')].map((node) => node.textContent);
    expect(detected).toContain('0000:1a:00.0 · 80 GiB');
    expect(detected.some((line) => line.includes('Detected: NVIDIA H100 80GB HBM3 · 80 GiB · sxm · hopper'))).toBe(
      true
    );
    // An unallocatable device says why rather than offering a control that
    // cannot work.
    expect(editor.textContent).toContain('Not an allocatable device.');
  });

  it('says so instead of rendering an editor when there is no GPU', async () => {
    const page = boot();
    await page.budgets.refresh();
    await settle();
    const second = document.querySelectorAll('#hosts > details.sp-card')[1];
    const editor = [...second.querySelectorAll('details.sp-more')].find(
      (node) => node.querySelector('summary').textContent === 'GPU devices & profiles'
    );
    expect(editor.textContent).toContain('No NVIDIA GPU devices detected.');
    expect(editor.querySelector('form')).toBeNull();
  });

  it('refuses a VRAM override that is not an exact whole byte count', () => {
    boot();
    const gpus = window.SpvmGpus;
    expect(gpus.vramOverride('')).toBeUndefined();
    expect(gpus.vramOverride('   ')).toBeUndefined();
    expect(gpus.vramOverride('80')).toBe(80 * 2 ** 30);
    expect(gpus.vramOverride('0.5')).toBe(2 ** 29);
    expect(() => gpus.vramOverride('0')).toThrow(gpus.COPY.errorVram);
    expect(() => gpus.vramOverride('-1')).toThrow(gpus.COPY.errorVram);
    expect(() => gpus.vramOverride('1.0000000001')).toThrow(gpus.COPY.errorVram);
  });

  it('shows VRAM as unknown rather than as zero', () => {
    boot();
    expect(window.SpvmGpus.vram(null)).toBe('VRAM unknown');
    expect(window.SpvmGpus.vram(0)).toBe('VRAM unknown');
    expect(window.SpvmGpus.vram(80 * 2 ** 30)).toBe('80 GiB');
  });

  it('keeps the confirmations it always had', () => {
    boot();
    const gpus = window.SpvmGpus;
    expect(gpus.COPY.confirmConfigure('compute-01').plain).toBe(
      'Apply GPU configuration to compute-01? Nova control services may restart briefly, '
        + 'affecting API access cluster-wide. On failure scheduling quarantine requires manual '
        + 'review.'
    );
    expect(gpus.COPY.confirmDiscover().plain).toBe(
      'Query idle GPU hardware with gpu-admin-tools? This does not change CC/PPCIe mode.'
    );
  });
});

describe('the confirmations this page already had', () => {
  it('keeps every word, for a browser that cannot open a dialog', () => {
    const { budgets } = boot();
    expect(budgets.COPY.confirmEnable('compute-01').plain).toBe(
      'Enable new VM launches on compute-01?'
    );
    expect(budgets.COPY.confirmDisable('compute-01').plain).toBe(
      'Disable new launches on compute-01? Running VMs and already accepted operations will '
        + 'continue.'
    );
    expect(budgets.COPY.confirmBudget('compute-01', '64 vCPU / 768 GiB RAM').plain).toBe(
      'Apply CPU and memory limits to compute-01?\n64 vCPU / 768 GiB RAM\nStorage pool budgets '
        + 'and reserves remain unchanged.\nOnly an empty host is permitted; the host stays '
        + 'disabled until a separate Enable.'
    );
  });
});

describe('the review copy', () => {
  const fs = require('fs');
  const path = require('path');

  const read = (file) => fs.readFileSync(path.join(__dirname, file), 'utf8');
  /* Everything from <main> to the end of the dialog: the page itself, without
   * the <head> and without the shell header. */
  const shipped = (html) => html.slice(html.indexOf('  <main>'), html.indexOf('  </dialog>'));

  it('is the shipped markup, so a reviewer judges the page and not a copy of it', () => {
    const page = read('../assets/spvm-host-budgets.html');
    const review = read('./fixtures/spvm-host-budgets-review.html');
    expect(shipped(review)).toBe(shipped(page));
  });

  it('declares the page version the shell expects, so the guard stays quiet', () => {
    const page = read('../assets/spvm-host-budgets.html');
    const declared = /<meta name="sp-page" content="([^"]+)">/.exec(page)[1];
    expect(declared).toBe('spvm-host-budgets/2');

    // The fresh script is the side that holds the expected version; the two
    // have to be bumped together, or every load of this page reads as stale.
    jest.resetModules();
    window.SP_CONSOLE_MANUAL_INIT = true;
    delete window.SPConsole;
    // eslint-disable-next-line global-require
    require('../assets/sp-shell.js');
    const row = window.SPConsole.PAGES.find((entry) => entry.key === 'spvm-host-budgets');
    expect(`${row.key}/${row.version}`).toBe(declared);
  });
});
