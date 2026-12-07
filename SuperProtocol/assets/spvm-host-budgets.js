/* SPDX-License-Identifier: Apache-2.0
 *
 * Host resource budgets — the page script, on the shared console shell.
 *
 * What this file does not change, on purpose: the /spvm-api/v1/ contracts,
 * the request bodies, the request-ID handling (persisted before the POST,
 * never replayed, NOT_FOUND dismissed only locally), the GiB↔MiB conversion
 * and its exact-whole-MiB rule, and the 30-second lifecycle refresh with its
 * generation fencing. This is a restyle and a structural cleanup.
 *
 * What it does change:
 *   - the markup is the shared console vocabulary (sp-console.css) instead of
 *     the page's own stylesheet, which stays on disk untouched because
 *     spvm-settings.html still links it;
 *   - every confirmation is the shared <dialog>, with window.confirm()'s
 *     semantics and window.confirm()'s wording (see COPY.confirm*);
 *   - a write refuses to submit on a document the shell marked stale;
 *   - the logic worth asserting is a set of pure functions on
 *     window.SpvmHostBudgets, so SuperProtocol/test can exercise it.
 */
'use strict';
(() => {
  const requests = window.SpvmResourceRequests;
  const { el, fill } = requests;
  const $ = (id) => document.getElementById(id);

  /* Every user-facing string of this page lives here and nowhere else. The
   * `plain` members are the single strings this page passed to
   * window.confirm() before the dialog existed; the dialog shows the same
   * sentences, and a browser without <dialog> still gets the exact original.
   * A unit test pins them. */
  const COPY = {
    hostEyebrow: 'Compute host',
    statusEmpty: 'No hosts have been delegated for resource management.',
    statusCounts: (total, available) =>
      `${total} compute hosts · ${available} available for changes · ${total - available} blocked`,

    cpuRamCaption: 'CPU and memory budget',
    storageCaption: 'State storage pools',
    lifecycleHeading: 'Scheduling',

    columnResource: 'Resource',
    columnDetected: 'Detected hardware',
    columnAssigned: 'Assigned to OpenStack',
    columnPool: 'Pool',
    columnPoolTotal: 'Filesystem total',
    columnPoolFree: 'Physically free',
    columnPoolBudget: 'OpenStack budget',
    columnPoolReserve: 'Host reserve',

    rowCpu: 'CPU',
    rowMemory: 'Memory',
    notConfigured: 'Not configured',
    noPools: 'Not configured — add at least one enabled state pool.',
    setupNote:
      'First setup: assign CPU/RAM, add an enabled state pool, optionally select GPUs, then '
      + 'Enable this host. Resource changes never enable scheduling.',
    rootPoolWarning:
      'Warning: this pool shares the root filesystem (/) with the OS and OpenStack. VM state '
      + 'can exhaust system disk space. Keep an adequate free-space reserve.',

    enable: 'Enable host',
    disable: 'Disable new launches',
    statusUnknown: 'UNKNOWN',
    modeUntrusted: 'Non-CC · debug only',
    modeTdx: 'TDX',
    modeSevSnp: 'SEV-SNP',
    modeUnknown: 'Launch mode unknown',
    lifecycleSummary: (mode, nova, readiness) =>
      `${mode} · Nova ${nova} · Technical readiness: ${readiness}`,
    readinessReady: 'ready',
    readinessUnknown: 'unknown',
    readinessNotReady: 'not ready',
    observationStale:
      'Host status is out of date. Waiting for a fresh worker observation; this does not '
      + 'confirm a host failure.',
    observationMissing:
      'Host status is unavailable. Enable is blocked until a fresh observation is available.',

    editorCpuRam: 'Change CPU & memory limits',
    fieldCpu: 'CPU budget (vCPU)',
    fieldCpuHint: 'Leave CPU capacity for the host.',
    fieldRam: 'Memory budget (GiB)',
    fieldRamHint: (current) => `Current: ${current}. Leave memory capacity for the host.`,
    poolsElsewhere: 'Manage disk budgets and reserves in Manage storage pools.',
    apply: 'Review and apply',
    cancel: 'Cancel',
    submitting: 'Submitting explicit administrator request…',

    blockedLead:
      'Resource changes are blocked. Active instances, reservations or a failed operation may '
      + 'require attention. Review the checks below.',
    blockedChecks: 'View blocking checks',

    errorCpu: 'Enter a positive whole CPU budget in vCPUs.',
    errorRam:
      'Enter a positive memory budget in GiB. Fractions must convert exactly to whole MiB '
      + '(1 GiB = 1024 MiB).',
    errorReserve: 'CPU/RAM budgets must leave a positive reserve for the host.',
    errorPools:
      'Review disk budgets and reserves in Manage storage pools, then refresh hosts before '
      + 'changing CPU/RAM.',
    /* The host state moved while the question was on screen, so the answer
     * was given about something the operator is no longer looking at. */
    errorMoved:
      'This host reported a new state while the confirmation was open, so nothing was '
      + 'submitted. Refresh hosts and review the current values before changing them.',

    refreshCatalog: ' Refresh the host catalog before another change.',
    refreshVerified: ' Refresh hosts to see the verified state.',
    inspectSame: '. Refresh to inspect the same request; do not create a replacement request.',
    inspectBeforeRetry: '. Inspect this same request before any retry.',
    inspectNoReplacement: '. Inspect the same request; do not submit a replacement.',
    refuseFurther: '. Refresh before any further operation.',
    notAccepted: '. Request was not accepted. Refresh the host catalog.',
    savedLifecycle: 'Saved lifecycle request requires review.',
    savedBudget: 'Stored request needs manual review.',

    confirmEnable: (host) => ({
      question: `Enable new VM launches on ${host}?`,
      confirm: 'Enable host',
      plain: `Enable new VM launches on ${host}?`,
    }),
    confirmDisable: (host) => ({
      question: `Disable new launches on ${host}?`,
      lines: ['Running VMs and already accepted operations will continue.'],
      confirm: 'Disable new launches',
      plain:
        `Disable new launches on ${host}? Running VMs and already accepted operations will `
        + 'continue.',
    }),
    confirmBudget: (host, resources) => ({
      question: `Apply CPU and memory limits to ${host}?`,
      items: [resources],
      lines: [
        'Storage pool budgets and reserves remain unchanged.',
        'Only an empty host is permitted; the host stays disabled until a separate Enable.',
      ],
      confirm: 'Apply limits',
      plain:
        `Apply CPU and memory limits to ${host}?\n${resources}\nStorage pool budgets and `
        + 'reserves remain unchanged.\nOnly an empty host is permitted; the host stays disabled '
        + 'until a separate Enable.',
    }),
  };

  /* ──────────────────────────────────────────────────────────────────────
   * Formatting — the only place a number becomes a string
   * ────────────────────────────────────────────────────────────────────── */

  const number = (value) => Number(value).toLocaleString('en-US', { maximumFractionDigits: 2 });

  /* MiB in, GiB out. `exact` keeps enough fraction digits to show that a
   * budget is not a whole number of GiB, which is what makes the exact-MiB
   * rule in validateBudget() legible. */
  const memory = (value, exact = false) =>
    value === null
      ? COPY.notConfigured
      : `${Number(value / 1024).toLocaleString('en-US', { maximumFractionDigits: exact ? 10 : 2 })} GiB`;

  const cpuBudget = (value) =>
    value === null ? COPY.notConfigured : `${number(value)} vCPU`;

  /* ──────────────────────────────────────────────────────────────────────
   * Lifecycle state — what the badge, the summary and the notice say
   * ────────────────────────────────────────────────────────────────────── */

  /* The observation is stale when the worker said so, or when it is older
   * than three minutes. `now` is seconds since the epoch, injected so the
   * test does not depend on the clock. */
  function observationStale(state, now) {
    if (!state) return false;
    return (
      state.blockers.includes('LIFECYCLE_OBSERVATION_STALE')
      || (Number.isFinite(state.observed_at) && now - state.observed_at > 180)
    );
  }

  function launchMode(readiness) {
    if (!readiness) return COPY.modeUnknown;
    if (readiness.mode === 'untrusted') return COPY.modeUntrusted;
    if (readiness.mode === 'tdx') return COPY.modeTdx;
    if (readiness.mode === 'sev-snp') return COPY.modeSevSnp;
    return COPY.modeUnknown;
  }

  /* One pure mapping from a /host-lifecycle entry onto everything the card
   * shows about it. An unknown or stale observation is never dressed up as a
   * state: it says UNKNOWN and blocks Enable. */
  function lifecycleView(state, now) {
    const stale = observationStale(state, now);
    const unknown = !state || stale || state.status === 'UNKNOWN';
    const readiness = state && state.readiness;
    const ready = unknown
      ? COPY.readinessUnknown
      : state.technical_ready
        ? COPY.readinessReady
        : (readiness && readiness.reason) || COPY.readinessNotReady;
    const blockers = ((state && state.blockers) || []).filter(
      (blocker) => blocker !== 'LIFECYCLE_OBSERVATION_STALE'
    );
    return {
      status: unknown ? COPY.statusUnknown : state.status,
      tone: !unknown && state.status === 'ENABLED' ? 'ok' : 'warn',
      unknown,
      stale,
      summary: COPY.lifecycleSummary(
        launchMode(readiness),
        (state && state.nova_status) || 'unknown',
        ready
      ),
      notice: [
        stale ? COPY.observationStale : unknown ? COPY.observationMissing : '',
        ...blockers.map((blocker) => blocker.replaceAll('_', ' ')),
      ]
        .filter(Boolean)
        .join(' '),
      canEnable: Boolean(
        state && !unknown && state.status !== 'ENABLED' && state.status !== 'UNCONFIGURED'
          && state.blockers.length === 0
      ),
      canDisable: Boolean(state && (state.resources.enabled || state.nova_status === 'enabled')),
    };
  }

  /* ──────────────────────────────────────────────────────────────────────
   * Validation — the same four rules, in one testable place
   * ────────────────────────────────────────────────────────────────────── */

  /* Returns null when the budget may be submitted, or the message to show.
   * The pool rule is checked against the physically free space the catalog
   * reported, which is why a pool edit requires a refresh before a CPU/RAM
   * edit rather than being silently re-based here. */
  function validateBudget(host, budget) {
    if (!Number.isSafeInteger(budget.vcpus) || budget.vcpus < 1) return COPY.errorCpu;
    if (!Number.isSafeInteger(budget.memory_mb) || budget.memory_mb < 1) return COPY.errorRam;
    if (budget.vcpus >= host.hardware.logical_cpus || budget.memory_mb >= host.hardware.memory_mb) {
      return COPY.errorReserve;
    }
    const unfit = budget.pools.some((pool) => {
      const physical = host.hardware.pools.find((entry) => entry.id === pool.id);
      return (
        !physical
        || !Number.isSafeInteger(pool.budget_gib)
        || !Number.isSafeInteger(pool.reserve_gib)
        || pool.budget_gib < 1
        || pool.reserve_gib < 1
        || pool.budget_gib + pool.reserve_gib > physical.available_gib
      );
    });
    return unfit ? COPY.errorPools : null;
  }

  /* ──────────────────────────────────────────────────────────────────────
   * Transport
   * ────────────────────────────────────────────────────────────────────── */

  async function api(path, body, resource = 'host-budgets', signal) {
    const response = await fetch(`/spvm-api/v1/${resource}${path}`, {
      method: body ? 'POST' : 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
      redirect: 'error',
      signal,
      ...(body
        ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
        : {}),
    });
    const result = await response.json();
    if (!response.ok) {
      const error = new Error(result.error || 'Budget operation unavailable');
      error.notAccepted = result.request_accepted === false;
      throw error;
    }
    return result;
  }

  /* ──────────────────────────────────────────────────────────────────────
   * Markup helpers
   * ────────────────────────────────────────────────────────────────────── */

  let view = 0;
  let lifecycleTimer;
  let lifecycleAbort;
  const timers = new Set();
  const expandedHosts = new Set();
  const lifecycleViews = new Map();

  function classed(tag, className, text) {
    const node = el(tag, text);
    if (className) node.className = className;
    return node;
  }

  /* A table whose identifier column never breaks mid-string: the wrapper
   * scrolls instead, and carries tabindex so a keyboard can reach it. */
  function table(caption, headers, rows, currentColumn) {
    /* A region a mouse can scroll and a keyboard cannot is an accessibility
     * failure; the <caption> is what names it. */
    const wrap = classed('div', 'sp-table-wrap');
    wrap.tabIndex = 0;
    const grid = classed('table', 'sp-table');
    grid.append(classed('caption', null, caption));
    const head = el('thead');
    const headRow = el('tr');
    headers.forEach((label, index) => {
      const cell = classed('th', index === 0 ? null : 'sp-num', label);
      cell.scope = 'col';
      headRow.append(cell);
    });
    head.append(headRow);
    const body = el('tbody');
    for (const row of rows) {
      const line = el('tr');
      row.forEach((value, index) => {
        const cell = el('td');
        if (index !== 0) cell.className = 'sp-num';
        if (index === currentColumn) cell.className = `${cell.className} sp-strong`.trim();
        if (value instanceof Node) cell.append(value);
        else cell.textContent = value;
        line.append(cell);
      });
      body.append(line);
    }
    grid.append(head, body);
    wrap.append(grid);
    return wrap;
  }

  /* One labelled group inside a card. A group whose content is a table takes
   * no heading of its own: the table's own <caption> is its heading, and two
   * stacked labels saying the same thing is one label too many. */
  function section(heading, children) {
    const box = classed('section', 'sp-sect');
    if (heading) box.append(classed('h3', 'sp-k', heading));
    for (const child of children) box.append(child);
    return box;
  }

  function note(text, tone) {
    const box = classed('p', `sp-note sp-note-flush${tone ? ` ${tone}` : ''}`);
    const glyph = classed('span', 'sp-g', '!');
    glyph.setAttribute('aria-hidden', 'true');
    box.append(glyph, classed('span', null, text));
    return box;
  }

  function statusLine() {
    const line = classed('p', 'sp-status');
    line.setAttribute('role', 'status');
    return line;
  }

  function say(message, text) {
    fill(message, []);
    message.className = 'sp-status';
    message.textContent = text;
  }

  function numberField(label, value, parent, hint) {
    const { control } = requests.field({ label, hint, parent, type: 'number' });
    control.min = '1';
    control.step = '1';
    control.value = value === null ? '' : String(value);
    return control;
  }

  /* ──────────────────────────────────────────────────────────────────────
   * Request polling — unchanged semantics, restyled messages
   * ────────────────────────────────────────────────────────────────────── */

  async function poll(id, message, button, key, generation) {
    if (generation !== view) return;
    try {
      const result = await api(`/${encodeURIComponent(id)}`);
      if (generation !== view) return;
      if (requests.missing(result, message, key)) return;
      message.textContent = `${result.status}: ${result.message || ''} Request: ${id}`;
      if (['SUCCEEDED', 'REFUSED', 'REVIEW_REQUIRED'].includes(result.status)) {
        sessionStorage.removeItem(key);
        button.disabled = true;
        message.textContent += COPY.refreshCatalog;
      } else {
        const timer = setTimeout(() => {
          timers.delete(timer);
          poll(id, message, button, key, generation);
        }, 5000);
        timers.add(timer);
      }
    } catch (error) {
      if (generation === view) message.textContent = error.message + COPY.inspectSame;
    }
  }

  /* ──────────────────────────────────────────────────────────────────────
   * Scheduling controls
   * ────────────────────────────────────────────────────────────────────── */

  function lifecycleControls(host, state, badge, hostCard) {
    const panel = classed('div', 'sp-panel');
    const summary = classed('p', 'sp-hint');
    const notice = note('', 'sp-note-bad');
    const key = `spvm.hostLifecycle.${host}`;
    const saved = sessionStorage.getItem(key);
    const generation = view;
    let locked = Boolean(saved);

    const enable = classed('button', 'sp-btn', COPY.enable);
    const disable = classed('button', 'sp-btn', COPY.disable);
    enable.type = 'button';
    disable.type = 'button';
    const message = statusLine();
    const actions = classed('div', 'sp-acts');
    actions.append(enable, disable);
    panel.append(summary, notice, actions, message);

    function update(next) {
      state = next;
      const read = lifecycleView(state, Date.now() / 1000);
      badge.textContent = '';
      badge.className = `sp-badge sp-badge-${read.tone}`;
      const dot = el('i');
      dot.setAttribute('aria-hidden', 'true');
      badge.append(dot, document.createTextNode(read.status));
      hostCard.className = `sp-card ${read.unknown ? 'sp-card-unknown' : read.tone === 'ok' ? '' : 'sp-card-warn'}`.trim();
      summary.textContent = read.summary;
      fill(notice, []);
      const glyph = classed('span', 'sp-g', '!');
      glyph.setAttribute('aria-hidden', 'true');
      notice.append(glyph, classed('span', null, read.notice));
      notice.hidden = !read.notice;
      enable.disabled = locked || !read.canEnable;
      disable.disabled = locked || !read.canDisable;
    }

    lifecycleViews.set(host, update);
    update(state);

    async function pollLifecycle(id) {
      if (generation !== view) return;
      try {
        const result = await api(`/${encodeURIComponent(id)}`, undefined, 'host-lifecycle');
        if (generation !== view) return;
        if (requests.missing(result, message, key)) return;
        message.textContent = `${result.status}: ${result.message || ''} Request: ${id}`;
        if (['SUCCEEDED', 'REFUSED', 'REVIEW_REQUIRED'].includes(result.status)) {
          sessionStorage.removeItem(key);
          message.textContent += COPY.refreshVerified;
        } else {
          const timer = setTimeout(() => {
            timers.delete(timer);
            pollLifecycle(id);
          }, 5000);
          timers.add(timer);
        }
      } catch (error) {
        message.textContent = error.message + COPY.inspectNoReplacement;
      }
    }

    async function submit(enabled) {
      if (sessionStorage.getItem(key)) return;
      if (!requests.writable(message)) return;
      const asked = state && state.generation;
      const answer = await requests.ask(
        enabled ? COPY.confirmEnable(host) : COPY.confirmDisable(host)
      );
      if (!answer) return;
      /* Re-read everything the answer was given about: the dialog is modal,
       * but neither the 30-second refresh nor a spvm-hosts-refresh is
       * blocked by it. A card that was replaced while the question stood
       * submits nothing at all — there is nobody left to show the result to. */
      if (!requests.live(panel)) return;
      if (sessionStorage.getItem(key)) return;
      if (!requests.writable(message)) return;
      if (!state || state.generation !== asked) {
        say(message, COPY.errorMoved);
        return;
      }
      const now = lifecycleView(state, Date.now() / 1000);
      if (enabled ? !now.canEnable : !now.canDisable) {
        say(message, COPY.errorMoved);
        return;
      }
      const body = { request_id: crypto.randomUUID(), host, generation: state.generation, enabled };
      sessionStorage.setItem(key, JSON.stringify(body));
      locked = true;
      enable.disabled = true;
      disable.disabled = true;
      try {
        const result = await api('', body, 'host-lifecycle');
        await pollLifecycle(result.request_id);
      } catch (error) {
        if (error.notAccepted) sessionStorage.removeItem(key);
        message.textContent = error.message + COPY.refuseFurther;
      }
    }

    enable.addEventListener('click', () => submit(true));
    disable.addEventListener('click', () => submit(false));
    if (saved) {
      try {
        pollLifecycle(JSON.parse(saved).request_id);
      } catch (_) {
        message.textContent = COPY.savedLifecycle;
      }
    }
    return panel;
  }

  /* ──────────────────────────────────────────────────────────────────────
   * One host
   * ────────────────────────────────────────────────────────────────────── */

  function card(host, poolCatalog, poolError, gpuCatalog, gpuError, lifecycle) {
    const generation = view;
    const blocked = host.blockers.length > 0;
    const key = `spvm.hostBudget.${host.host}`;
    const saved = sessionStorage.getItem(key);
    let pending = Boolean(saved);

    const box = classed('details', 'sp-card');
    box.open = expandedHosts.has(host.host);
    box.addEventListener('toggle', () => {
      if (box.open) expandedHosts.add(host.host);
      else expandedHosts.delete(host.host);
    });

    const heading = classed('summary', 'sp-card-head');
    const identity = classed('div', 'sp-card-title');
    identity.append(
      classed('p', 'sp-k', COPY.hostEyebrow),
      classed('h2', 'sp-card-name', host.host)
    );
    const badge = classed('span', 'sp-badge');
    heading.append(identity, badge);
    box.append(heading);

    const body = classed('div', 'sp-card-body');
    body.append(
      section(COPY.lifecycleHeading, [lifecycleControls(host.host, lifecycle, badge, box)])
    );

    body.append(
      section(null, [
        table(
          COPY.cpuRamCaption,
          [COPY.columnResource, COPY.columnDetected, COPY.columnAssigned],
          [
            [
              COPY.rowCpu,
              `${number(host.hardware.logical_cpus)} logical CPUs`,
              cpuBudget(host.current.vcpus),
            ],
            [COPY.rowMemory, memory(host.hardware.memory_mb), memory(host.current.memory_mb, true)],
          ],
          2
        ),
        classed('p', 'sp-hint', COPY.setupNote),
      ])
    );

    const storage = [];
    if (!host.current.pools.length) storage.push(classed('p', 'sp-hint', COPY.noPools));
    storage.push(
      table(
        COPY.storageCaption,
        [
          COPY.columnPool,
          COPY.columnPoolTotal,
          COPY.columnPoolFree,
          COPY.columnPoolBudget,
          COPY.columnPoolReserve,
        ],
        host.current.pools.map((pool) => {
          const physical = host.hardware.pools.find((entry) => entry.id === pool.id);
          const label = el('span', pool.id);
          const definition = poolCatalog && poolCatalog.pools.find((entry) => entry.id === pool.id);
          if (definition && definition.mount === '/') {
            const warning = classed('span', 'sp-flag', '⚠');
            warning.setAttribute('role', 'img');
            warning.title = COPY.rootPoolWarning;
            warning.setAttribute('aria-label', warning.title);
            label.append(warning);
          }
          return [
            label,
            `${number(physical.total_gib)} GiB`,
            `${number(physical.available_gib)} GiB`,
            `${number(pool.budget_gib)} GiB`,
            `${number(pool.reserve_gib)} GiB`,
          ];
        }),
        3
      )
    );
    body.append(section(null, storage));

    if (blocked) {
      const notice = note(COPY.blockedLead, 'sp-note-bad');
      const checks = classed('details', 'sp-more');
      checks.append(el('summary', COPY.blockedChecks));
      const list = classed('ul', 'sp-items');
      for (const reason of host.blockers) list.append(el('li', reason.replaceAll('_', ' ')));
      const wrap = classed('div', 'sp-card-body');
      wrap.append(list);
      checks.append(wrap);
      body.append(notice, checks);
    }

    box.append(body);

    /* The CPU/RAM editor. It opens by itself when there is a request to
     * report or when the host has never been configured. */
    const editor = classed('details', 'sp-more');
    editor.open = pending || host.current.vcpus === null;
    editor.append(el('summary', COPY.editorCpuRam));
    const panelBody = classed('div', 'sp-card-body');
    const panel = classed('div', 'sp-panel');
    const fields = classed('fieldset', 'sp-group');
    const resources = classed('div', 'sp-fields sp-fields-2');
    fields.append(resources);
    const cpu = numberField(COPY.fieldCpu, host.current.vcpus, resources, COPY.fieldCpuHint);
    const ram = numberField(
      COPY.fieldRam,
      host.current.memory_mb === null ? null : host.current.memory_mb / 1024,
      resources,
      COPY.fieldRamHint(memory(host.current.memory_mb, true))
    );
    ram.min = String(1 / 1024);
    ram.step = 'any';

    const button = classed('button', 'sp-btn sp-btn-primary', COPY.apply);
    const cancel = classed('button', 'sp-btn', COPY.cancel);
    button.type = 'button';
    cancel.type = 'button';
    const message = statusLine();
    const actions = classed('div', 'sp-acts');
    actions.append(button, cancel);
    panel.append(classed('p', 'sp-hint', COPY.poolsElsewhere), fields, actions, message);
    panelBody.append(panel);
    editor.append(panelBody);
    box.append(editor);

    const update = () => {
      fields.disabled = blocked || pending;
      button.disabled = blocked || pending;
      cancel.disabled = pending;
    };
    update();
    cancel.addEventListener('click', () => {
      editor.open = false;
    });

    button.addEventListener('click', async () => {
      if (sessionStorage.getItem(key)) return;
      if (!requests.writable(message)) return;
      const budget = {
        vcpus: Number(cpu.value),
        memory_mb: Number(ram.value) * 1024,
        pools: host.current.pools.map((pool) => ({
          id: pool.id,
          budget_gib: pool.budget_gib,
          reserve_gib: pool.reserve_gib,
        })),
      };
      const refused = validateBudget(host, budget);
      if (refused) {
        say(message, refused);
        return;
      }
      const answer = await requests.ask(
        COPY.confirmBudget(
          host.host,
          `${budget.vcpus} vCPU / ${memory(budget.memory_mb, true)} RAM`
        )
      );
      if (!answer) return;
      if (!requests.live(box)) return;
      if (sessionStorage.getItem(key)) return;
      if (!requests.writable(message)) return;
      const body = {
        host: host.host,
        generation: host.generation,
        budget,
        request_id: crypto.randomUUID(),
      };
      sessionStorage.setItem(key, JSON.stringify(body));
      pending = true;
      update();
      say(message, COPY.submitting);
      try {
        const result = await api('', body);
        await poll(result.request_id, message, button, key, generation);
      } catch (error) {
        if (error.notAccepted) {
          sessionStorage.removeItem(key);
          pending = false;
          update();
          message.textContent = error.message + COPY.notAccepted;
        } else {
          message.textContent = error.message + COPY.inspectBeforeRetry;
        }
      }
    });

    if (window.SpvmPools) box.append(window.SpvmPools.editor(poolCatalog, poolError));
    if (window.SpvmGpus) box.append(window.SpvmGpus.editor(gpuCatalog, gpuError));

    if (saved) {
      try {
        poll(JSON.parse(saved).request_id, message, button, key, generation);
      } catch (_) {
        message.textContent = COPY.savedBudget;
      }
    }
    return box;
  }

  /* ──────────────────────────────────────────────────────────────────────
   * The 30-second lifecycle refresh
   * ────────────────────────────────────────────────────────────────────── */

  /* Abandon this view: no timer, no in-flight refresh, no stale callback.
   * Called when the document goes away, and by the unit tests. */
  function stop() {
    ++view;
    stopLifecycleRefresh();
    for (const timer of timers) clearTimeout(timer);
    timers.clear();
  }

  function stopLifecycleRefresh() {
    clearTimeout(lifecycleTimer);
    lifecycleTimer = undefined;
    if (lifecycleAbort) lifecycleAbort.abort();
  }

  function scheduleLifecycleRefresh() {
    clearTimeout(lifecycleTimer);
    if (!document.hidden) lifecycleTimer = setTimeout(refreshLifecycle, 30000);
  }

  async function refreshLifecycle() {
    clearTimeout(lifecycleTimer);
    if (document.hidden || lifecycleAbort) return;
    const generation = view;
    const controller = new AbortController();
    lifecycleAbort = controller;
    const timeout = setTimeout(() => controller.abort(), 15000);
    try {
      const result = await api('', undefined, 'host-lifecycle', controller.signal);
      if (generation !== view) return;
      for (const [host, update] of lifecycleViews) {
        update(result.hosts.find((item) => item.host === host));
      }
    } catch (_) {
      if (generation === view) for (const update of lifecycleViews.values()) update(undefined);
    } finally {
      clearTimeout(timeout);
      if (lifecycleAbort === controller) lifecycleAbort = undefined;
      if (generation === view) scheduleLifecycleRefresh();
    }
  }

  /* ──────────────────────────────────────────────────────────────────────
   * The host catalog
   * ────────────────────────────────────────────────────────────────────── */

  function setStatus(text, failed) {
    const line = $('status');
    line.className = failed ? 'sp-lede sp-status-bad' : 'sp-lede';
    line.textContent = text;
  }

  async function refresh() {
    ++view;
    stopLifecycleRefresh();
    lifecycleViews.clear();
    for (const timer of timers) clearTimeout(timer);
    timers.clear();
    const generation = view;
    $('refresh').disabled = true;
    try {
      const result = await api('');
      const lifecycle = await api('', undefined, 'host-lifecycle');
      let pools = [];
      let poolError;
      let gpus = [];
      let gpuError;
      if (window.SpvmPools) {
        try {
          pools = await window.SpvmPools.catalog();
        } catch (error) {
          poolError = error.message;
        }
      }
      if (window.SpvmGpus) {
        try {
          gpus = await window.SpvmGpus.catalog();
        } catch (error) {
          gpuError = error.message;
        }
      }
      if (generation !== view) return;
      fill(
        $('hosts'),
        result.hosts.map((host) =>
          card(
            host,
            pools.find((entry) => entry.host === host.host),
            poolError,
            gpus.find((entry) => entry.host === host.host),
            gpuError,
            lifecycle.hosts.find((entry) => entry.host === host.host)
          )
        )
      );
      const available = result.hosts.filter((host) => !host.blockers.length).length;
      setStatus(
        result.hosts.length
          ? COPY.statusCounts(result.hosts.length, available)
          : COPY.statusEmpty,
        false
      );
    } catch (error) {
      if (generation !== view) return;
      lifecycleViews.clear();
      fill($('hosts'), []);
      setStatus(error.message, true);
    } finally {
      if (generation === view) {
        $('refresh').disabled = false;
        scheduleLifecycleRefresh();
      }
    }
  }

  window.SpvmHostBudgets = {
    COPY,
    format: { number, memory, cpuBudget },
    observationStale,
    launchMode,
    lifecycleView,
    validateBudget,
    card,
    refresh,
    stop,
    /* The per-host update the 30-second refresh calls. Exposed so a test can
     * replay what that refresh does to a card that is already on screen. */
    lifecycleUpdates: lifecycleViews,
  };

  /* A document the shell is about to replace spends no request on anything.
   * SP_CONSOLE_MANUAL_INIT is the same flag the shell honours: the unit tests
   * and the review fixture set it and call refresh() themselves. */
  if (!window.SP_CONSOLE_MANUAL_INIT && !requests.leaving()) {
    window.addEventListener('pagehide', stop);
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) stopLifecycleRefresh();
      else refreshLifecycle();
    });
    window.addEventListener('spvm-hosts-refresh', refresh);
    $('refresh').addEventListener('click', refresh);
    refresh();
  }
})();
