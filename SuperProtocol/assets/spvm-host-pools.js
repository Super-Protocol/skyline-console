/* SPDX-License-Identifier: Apache-2.0
 *
 * State storage pools — the editor inside a host card, on the shared console
 * shell.
 *
 * The pool contract is unchanged: the same /spvm-api/v1/host-pools calls, the
 * same request body, the same request ID persisted before the POST and never
 * replayed, and the same eight validation rules in the same order. Only the
 * markup and the confirmation surface are new, and a write now refuses to
 * submit on a document the shell marked stale.
 */
'use strict';
(() => {
  const requests = window.SpvmResourceRequests;
  const { el, fill } = requests;

  let generation = 0;
  const timers = new Set();

  /* Every user-facing string of the pool editor. `plain` is the exact string
   * this editor passed to window.confirm() before the dialog existed. */
  const COPY = {
    heading: 'Manage storage pools',
    undelegated: 'Pool management has not been delegated.',
    intro:
      'Add mounted filesystems, choose directories, disable or remove pool registrations. '
      + 'Existing files are allowed and disks are created directly in the selected directory. '
      + 'Registration does not format storage or clean up files. A new VM disk may overwrite an '
      + 'old, unregistered file with the same UUID filename. Changes require an empty host.',
    detected: 'Detected filesystems',
    noFilesystems: 'No supported local mounted filesystems detected.',
    rootFilesystem: 'root filesystem',
    excluded: (reason) => `excluded: ${reason}`,
    draftLegend: 'Registered pools',

    fieldId: 'Pool ID',
    fieldFilesystem: 'Filesystem',
    fieldDirectory: 'State directory',
    fieldBudget: 'State budget (GiB)',
    fieldReserve: 'Free-space reserve (GiB)',
    fieldEnabled: 'Enabled',
    choose: 'Choose a mounted filesystem',
    rootMarker: 'ROOT',
    unavailable: 'unavailable',
    rootWarning:
      'Warning: this pool shares the root filesystem (/) with the OS and OpenStack. VM state '
      + 'can exhaust system disk space. Keep an adequate free-space reserve.',

    add: 'Add pool',
    apply: 'Review and apply pools',
    remove: 'Remove registration',
    removed:
      'Draft changed. Removing a registration never deletes its directory or data. Apply '
      + 'explicitly to save.',
    noEligible: 'No eligible mounted filesystem is available.',
    blocked: (blockers) => `Pool changes unavailable: ${blockers.join(', ')}`,

    errorId: 'Use unique pool IDs: lowercase letters, digits and hyphens, starting with a letter.',
    errorFilesystem: 'Choose an eligible mounted filesystem.',
    errorDirectory: 'Choose a canonical state directory below the selected mount.',
    errorOverlap: 'Pool directories must not overlap.',
    errorSize: 'Use positive whole GiB budgets/reserves that fit currently free space.',
    errorShared:
      'Only one enabled pool may use a filesystem; two directories do not double its capacity.',

    refreshFirst: ' Refresh hosts before any further change.',
    inspectBeforeRetry: '. Inspect this same request before any retry.',
    notAccepted: '. Request was not accepted.',
    refreshToInspect: '. Refresh to inspect the same host/request before retrying.',
    savedRequest: 'Saved pool request needs manual review.',
    noPools: 'No registered pools',

    confirmApply: (host, pools) => ({
      question: `Apply pool configuration to ${host}?`,
      items: pools.length ? pools : [COPY.noPools],
      lines: [
        'Existing disk files stay in place and are not imported as VMs. New disks use these '
        + 'exact directories and may overwrite old, unregistered same-UUID files.',
        'Old reservation metadata in a newly selected directory is backed up before fresh '
        + 'bookkeeping is initialized.',
        'A host without an enabled pool is UNCONFIGURED and cannot admit any new VM. The host '
        + 'remains disabled after applying changes.',
      ],
      confirm: 'Apply pools',
      plain:
        `Apply pool configuration to ${host}?\n${pools.join('\n') || COPY.noPools}\nExisting `
        + 'disk files stay in place and are not imported as VMs. New disks use these exact '
        + 'directories and may overwrite old, unregistered same-UUID files. Old reservation '
        + 'metadata in a newly selected directory is backed up before fresh bookkeeping is '
        + 'initialized. A host without an enabled pool is UNCONFIGURED and cannot admit any new '
        + 'VM. The host remains disabled after applying changes.',
    }),
  };

  async function api(path, body) {
    const response = await fetch(`/spvm-api/v1/host-pools${path}`, {
      method: body ? 'POST' : 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
      redirect: 'error',
      ...(body
        ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
        : {}),
    });
    const value = await response.json();
    if (!response.ok) {
      const error = new Error(value.error || 'Pool management is unavailable');
      error.notAccepted = value.request_accepted === false;
      throw error;
    }
    return value;
  }

  function classed(tag, className, text) {
    const node = el(tag, text);
    if (className) node.className = className;
    return node;
  }

  function note(text, tone) {
    const box = classed('p', `sp-note sp-note-flush${tone ? ` ${tone}` : ''}`);
    const glyph = classed('span', 'sp-g', '!');
    glyph.setAttribute('aria-hidden', 'true');
    box.append(glyph, classed('span', null, text));
    return box;
  }

  /* One line per detected filesystem, exactly the fields the worker reports. */
  function filesystemLabel(entry) {
    return (
      `${entry.mount} · ${entry.fstype} · ${entry.available_gib} GiB free / `
      + `${entry.total_gib} GiB total`
      + (entry.root_filesystem ? ` · ${COPY.rootFilesystem}` : '')
      + (entry.eligible ? '' : ` · ${COPY.excluded(entry.reason)}`)
    );
  }

  function optionLabel(entry) {
    return (
      `${entry.mount} · ${entry.fstype} · ${entry.available_gib} GiB free`
      + (entry.root_filesystem ? ` · ${COPY.rootMarker}` : '')
      + (entry.eligible ? '' : ` · ${COPY.unavailable}`)
    );
  }

  /* ──────────────────────────────────────────────────────────────────────
   * Validation — the same rules in the same order, in one testable place
   * ──────────────────────────────────────────────────────────────────────
   * Returns null when the draft may be submitted, or the message to show.
   * `known` maps filesystem_id onto the filesystem the worker reported.
   * ────────────────────────────────────────────────────────────────────── */
  function validatePools(pools, known) {
    const ids = new Set();
    const active = new Set();
    const paths = [];
    for (const pool of pools) {
      const filesystem = known.get(pool.filesystem_id);
      if (!/^[a-z][a-z0-9-]{0,39}$/.test(pool.id) || ids.has(pool.id)) return COPY.errorId;
      ids.add(pool.id);
      if (!filesystem || !filesystem.eligible) return COPY.errorFilesystem;
      if (
        !pool.path.startsWith('/')
        || pool.path.endsWith('/')
        || pool.path.split('/').some((part) => part === '.' || part === '..')
        || pool.path === filesystem.mount
        || (filesystem.mount !== '/' && !pool.path.startsWith(`${filesystem.mount}/`))
      ) {
        return COPY.errorDirectory;
      }
      if (
        paths.some(
          (old) => pool.path === old || pool.path.startsWith(`${old}/`) || old.startsWith(`${pool.path}/`)
        )
      ) {
        return COPY.errorOverlap;
      }
      paths.push(pool.path);
      if (
        !Number.isSafeInteger(pool.budget_gib)
        || !Number.isSafeInteger(pool.reserve_gib)
        || pool.budget_gib < 1
        || pool.reserve_gib < 1
        || (pool.enabled && pool.budget_gib + pool.reserve_gib > filesystem.available_gib)
      ) {
        return COPY.errorSize;
      }
      if (pool.enabled && active.has(pool.filesystem_id)) return COPY.errorShared;
      if (pool.enabled) active.add(pool.filesystem_id);
    }
    return null;
  }

  /* The one line per pool the confirmation lists. */
  const poolSummary = (pool) =>
    `${pool.id}: ${pool.enabled ? 'enabled' : 'disabled'} · ${pool.path} · ${pool.budget_gib} GiB `
    + `+ ${pool.reserve_gib} GiB reserve`;

  /* ──────────────────────────────────────────────────────────────────────
   * The editor
   * ────────────────────────────────────────────────────────────────────── */

  function editor(host, error) {
    const version = generation;
    const details = classed('details', 'sp-more');
    details.append(el('summary', COPY.heading));
    const body = classed('div', 'sp-card-body');
    details.append(body);

    if (!host) {
      body.append(note(error || COPY.undelegated));
      return details;
    }

    const panel = classed('div', 'sp-panel');
    const eligible = host.filesystems.filter((entry) => entry.eligible);
    const known = new Map(eligible.map((entry) => [entry.filesystem_id, entry]));

    if (host.blockers.length) panel.append(note(COPY.blocked(host.blockers), 'sp-note-bad'));
    panel.append(classed('p', 'sp-hint', COPY.intro));

    const detected = classed('details', 'sp-more');
    detected.append(el('summary', COPY.detected));
    const detectedBody = classed('div', 'sp-card-body');
    const list = classed('ul', 'sp-items');
    for (const entry of host.filesystems) list.append(el('li', filesystemLabel(entry)));
    if (!host.filesystems.length) list.append(el('li', COPY.noFilesystems));
    detectedBody.append(list);
    detected.append(detectedBody);
    panel.append(detected);

    const form = classed('fieldset', 'sp-group');
    form.append(classed('legend', null, COPY.draftLegend));
    const rows = classed('div', 'sp-fields');
    form.append(rows);
    panel.append(form);

    const key = `spvm.hostPools.${host.host}`;
    const saved = sessionStorage.getItem(key);
    let pending = Boolean(saved);
    let draft = [];

    const status = classed('p', 'sp-status');
    status.setAttribute('role', 'status');
    const actions = classed('div', 'sp-acts');
    const add = classed('button', 'sp-btn', COPY.add);
    const apply = classed('button', 'sp-btn sp-btn-primary', COPY.apply);
    add.type = 'button';
    apply.type = 'button';
    actions.append(add, apply);
    form.append(actions);
    panel.append(status);
    body.append(panel);

    const update = () => {
      form.disabled = pending || host.blockers.length > 0;
    };

    function say(text) {
      fill(status, []);
      status.className = 'sp-status';
      status.textContent = text;
    }

    /* A draft row is a plain panel, not a fieldset: the fieldset around the
     * whole draft is what disables it, and a fieldset with no legend is an
     * accessibility failure. */
    function row(value) {
      const box = classed('div', 'sp-panel');
      const grid = classed('div', 'sp-fields sp-fields-2');
      box.append(grid);

      const id = requests.field({ label: COPY.fieldId, parent: grid }).control;
      id.value = String(value.id);

      const filesystem = requests.field({
        label: COPY.fieldFilesystem,
        parent: grid,
        control: 'select',
      }).control;
      const placeholder = el('option', COPY.choose);
      placeholder.value = '';
      placeholder.disabled = true;
      filesystem.append(placeholder);
      const offered = host.filesystems.filter(
        (entry) =>
          entry.eligible
          || (entry.filesystem_id === value.filesystem_id && !known.has(entry.filesystem_id))
      );
      for (const entry of offered) {
        const option = el('option', optionLabel(entry));
        option.value = entry.filesystem_id;
        option.disabled = !entry.eligible;
        filesystem.append(option);
      }
      filesystem.value = value.filesystem_id || '';

      const directory = requests.field({
        label: COPY.fieldDirectory,
        parent: grid,
        wide: true,
      }).control;
      directory.value = String(value.path);
      const budget = requests.field({ label: COPY.fieldBudget, parent: grid, type: 'number' })
        .control;
      budget.min = '1';
      budget.step = '1';
      budget.value = String(value.budget_gib);
      const reserve = requests.field({ label: COPY.fieldReserve, parent: grid, type: 'number' })
        .control;
      reserve.min = '1';
      reserve.step = '1';
      reserve.value = String(value.reserve_gib);

      const enabled = requests.check({
        label: COPY.fieldEnabled,
        checked: value.enabled !== false,
        parent: box,
      }).control;

      const warning = note(COPY.rootWarning);
      box.append(warning);
      const updateWarning = () => {
        const entry = known.get(filesystem.value);
        warning.hidden = !(entry && entry.root_filesystem);
      };
      updateWarning();

      const remove = classed('button', 'sp-btn sp-btn-sm sp-btn-danger', COPY.remove);
      remove.type = 'button';
      const removeRow = classed('div', 'sp-acts');
      removeRow.append(remove);
      box.append(removeRow);

      const item = { box, id, fs: filesystem, directory, budget, reserve, enabled };
      draft.push(item);
      rows.append(box);
      filesystem.addEventListener('change', updateWarning);
      remove.addEventListener('click', () => {
        draft = draft.filter((entry) => entry !== item);
        box.remove();
        say(COPY.removed);
      });
    }

    function populate(values) {
      draft = [];
      fill(rows, []);
      for (const value of values) row(value);
    }
    populate(host.pools);

    add.addEventListener('click', () => {
      if (!eligible.length) {
        say(COPY.noEligible);
        return;
      }
      row({ id: '', filesystem_id: '', path: '', budget_gib: '', reserve_gib: '', enabled: true });
    });

    async function poll(request) {
      if (version !== generation) return;
      try {
        const result = await api(`/${encodeURIComponent(request)}`);
        if (version !== generation) return;
        if (requests.missing(result, status, key)) return;
        status.textContent = `${result.status}: ${result.message || ''} Request: ${request}`;
        if (['SUCCEEDED', 'REFUSED', 'REVIEW_REQUIRED'].includes(result.status)) {
          sessionStorage.removeItem(key);
          status.textContent += COPY.refreshFirst;
        } else {
          const timer = setTimeout(() => {
            timers.delete(timer);
            poll(request);
          }, 5000);
          timers.add(timer);
        }
      } catch (error_) {
        status.textContent = error_.message + COPY.inspectBeforeRetry;
      }
    }

    /* Read the draft back out of the DOM. Separate from submitting it, so the
     * validation can be exercised without a browser. */
    function readDraft() {
      return draft.map((item) => ({
        id: item.id.value.trim(),
        filesystem_id: item.fs.value,
        path: item.directory.value.trim(),
        budget_gib: Number(item.budget.value),
        reserve_gib: Number(item.reserve.value),
        enabled: item.enabled.checked,
        allow_root: known.get(item.fs.value)?.root_filesystem === true,
      }));
    }

    apply.addEventListener('click', async () => {
      if (pending || sessionStorage.getItem(key)) return;
      if (!requests.writable(status)) return;
      const pools = readDraft();
      const refused = validatePools(pools, known);
      if (refused) {
        say(refused);
        return;
      }
      const answer = await requests.ask(COPY.confirmApply(host.host, pools.map(poolSummary)));
      if (!answer) return;
      /* An editor whose card was rebuilt while the question stood submits
       * nothing: the draft the answer was about is no longer on screen. */
      if (!requests.live(details)) return;
      if (pending || sessionStorage.getItem(key)) return;
      if (!requests.writable(status)) return;
      const body = {
        request_id: crypto.randomUUID(),
        host: host.host,
        generation: host.generation,
        pools,
      };
      sessionStorage.setItem(key, JSON.stringify(body));
      pending = true;
      update();
      try {
        const response = await api('', body);
        await poll(response.request_id);
      } catch (error_) {
        if (error_.notAccepted) {
          sessionStorage.removeItem(key);
          pending = false;
          update();
        }
        status.textContent =
          error_.message + (error_.notAccepted ? COPY.notAccepted : COPY.refreshToInspect);
      }
    });

    update();
    if (saved) {
      details.open = true;
      try {
        poll(JSON.parse(saved).request_id);
      } catch (_) {
        say(COPY.savedRequest);
      }
    }
    return details;
  }

  window.SpvmPools = {
    COPY,
    editor,
    validatePools,
    poolSummary,
    filesystemLabel,
    optionLabel,
    async catalog() {
      ++generation;
      for (const timer of timers) clearTimeout(timer);
      timers.clear();
      return (await api('')).hosts;
    },
  };
})();
