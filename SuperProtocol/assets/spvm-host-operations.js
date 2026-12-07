/* SPDX-License-Identifier: Apache-2.0
 *
 * Operation history — one card per recorded administrative request, on the
 * shared console shell.
 *
 * Nothing about the history contract changes. The page is still a paginated
 * snapshot: a page is only accepted when the server's answer matches the page
 * that was asked for, exactly (schema version, capability, page size, total,
 * page count, the 64-hex snapshot). A snapshot that moved under us resets to
 * the latest first page, once, keeping every pending review request ID. The
 * check/complete bodies, the request IDs and the verified-outcome handshake
 * are untouched, and a write now refuses to submit on a document the shell
 * marked stale.
 */
'use strict';
(() => {
  const requests = window.SpvmResourceRequests;
  const { el, fill } = requests;

  const root = document.getElementById('host-operations');
  if (!root) return;

  const PAGE_SIZE = 20;
  const PREFIX = 'spvm.hostOperation.';

  let view = 0;
  let currentPage = 1;
  let snapshot = null;
  const timers = new Set();
  const expandedOperations = new Set();

  /* Every user-facing string of the history. `plain` is the exact string this
   * page passed to window.confirm() before the dialog existed. */
  const COPY = {
    loading: 'Loading operation history…',
    cloudSettings: 'Cloud settings',
    observed: (at) =>
      `Worker catalog observed: ${at}. Checking is read-only. Completion never retries a failed `
      + 'operation or clears an unknown partial state.',
    empty:
      'No recorded host operations in this project. This does not cancel requests still awaiting '
      + 'the worker.',
    reset:
      'History changed. Showing the latest first page; pending review request IDs are retained.',
    mismatch: 'Matching paginated operation history is required.',
    retained: ' Existing request IDs and host fences are retained.',

    /* Two pagers, one above the list and one below it. Both are navigation
     * landmarks, so they must not share a name. */
    pagesLabel: (position) =>
      position === 'end' ? 'Operation history pages, end of list' : 'Operation history pages',
    previous: 'Previous',
    next: 'Next',
    page: (page, pages, total) => `Page ${page} of ${pages} · ${total} operations`,

    requestId: (id) => `Request: ${id}`,
    lastUpdate: (at) => ` · Last recorded update: ${at}`,
    check: 'Check result',
    complete: 'Complete after verification',
    reviewRequest: (id) => ` Review request: ${id}`,
    submittingCheck: 'Submitting read-only verification…',
    submittingComplete: 'Submitting explicit reviewed completion…',
    verified: (outcome) => ` Verified outcome: ${outcome}.`,
    keepRequest: (id) => ` Keep review request ${id}; check it before another action.`,
    keepNoRepeat: (id) => ` Keep review request ${id}; do not repeat completion.`,
    notAccepted: ' Request was not accepted.',

    confirmComplete: (operation, host, outcome) => ({
      question: `Close operation ${operation} on ${host}?`,
      items: [`Verified outcome: ${outcome}.`],
      lines: [
        'Evidence will be checked again. Original journals remain; no operation is replayed and '
        + 'scheduling is not enabled.',
      ],
      confirm: 'Close operation',
      plain:
        `Close operation ${operation} on ${host}?\nVerified outcome: ${outcome}.\nEvidence will `
        + 'be checked again. Original journals remain; no operation is replayed and scheduling '
        + 'is not enabled.',
    }),
  };

  async function api(path = '', body) {
    const response = await fetch(`/spvm-api/v1/host-operations${path}`, {
      method: body ? 'POST' : 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
      redirect: 'error',
      ...(body
        ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
        : {}),
    });
    const result = await response.json();
    if (!response.ok) {
      const error = new Error(result.error || 'Operation review unavailable');
      error.notAccepted = result.request_accepted === false;
      error.historyChanged = result.code === 'HOST_OPERATION_HISTORY_CHANGED';
      throw error;
    }
    return result;
  }

  function saved(key) {
    try {
      return JSON.parse(sessionStorage.getItem(key) || 'null');
    } catch (_) {
      return null;
    }
  }

  function classed(tag, className, text) {
    const node = el(tag, text);
    if (className) node.className = className;
    return node;
  }

  /* ──────────────────────────────────────────────────────────────────────
   * Snapshot acceptance — the page the server returned has to be the page
   * that was asked for, in every field the pager depends on
   * ────────────────────────────────────────────────────────────────────── */

  function acceptable(catalog, page) {
    return (
      catalog.schema_version === 2
      && catalog.capability === 'paginated-host-operations-v1'
      && catalog.page === page
      && Number.isInteger(catalog.total_pages)
      && Number.isInteger(catalog.total)
      && catalog.total >= 0
      && catalog.total <= 4096
      && catalog.page_size === PAGE_SIZE
      && catalog.total_pages === Math.max(1, Math.ceil(catalog.total / PAGE_SIZE))
      && page <= catalog.total_pages
      && Array.isArray(catalog.operations)
      && catalog.operations.length
        === Math.min(PAGE_SIZE, Math.max(0, catalog.total - (page - 1) * PAGE_SIZE))
      && typeof catalog.snapshot === 'string'
      && /^[a-f0-9]{64}$/.test(catalog.snapshot)
    );
  }

  /* An operation nobody can act on any more. */
  const terminal = (operation) =>
    Boolean(operation.resolution) || ['SUCCEEDED', 'REFUSED'].includes(operation.status);

  /* The badge tone for one operation: resolved or succeeded reads as ok,
   * anything else still wants a human. */
  const tone = (operation) =>
    operation.resolution || operation.status === 'SUCCEEDED' ? 'ok' : 'warn';

  /* ──────────────────────────────────────────────────────────────────────
   * One operation
   * ────────────────────────────────────────────────────────────────────── */

  function row(operation, generation, catalog) {
    const panel = classed('details', `sp-card ${tone(operation) === 'ok' ? '' : 'sp-card-warn'}`.trim());
    panel.open = expandedOperations.has(operation.request_id);
    panel.addEventListener('toggle', () => {
      if (panel.open) expandedOperations.add(operation.request_id);
      else expandedOperations.delete(operation.request_id);
    });

    const heading = classed('summary', 'sp-card-head');
    const identity = classed('div', 'sp-card-title');
    identity.append(
      classed(
        'h3',
        'sp-card-name',
        `${operation.host || COPY.cloudSettings} — ${operation.action}`
      ),
      classed('p', 'sp-meta', COPY.requestId(operation.request_id))
    );
    const badge = classed('span', `sp-badge sp-badge-${tone(operation)}`);
    const dot = el('i');
    dot.setAttribute('aria-hidden', 'true');
    badge.append(dot, document.createTextNode(operation.resolution || operation.status));
    heading.append(identity, badge);

    const body = classed('div', 'sp-card-body');
    const state = classed(
      'p',
      'sp-hint',
      `${operation.status}${operation.resolution ? ` · ${operation.resolution}` : ''}`
    );
    const phase = classed('p', 'sp-hint', operation.phase);
    if (operation.updated_at) {
      phase.append(
        document.createTextNode(COPY.lastUpdate(new Date(operation.updated_at * 1000).toISOString()))
      );
    }
    if (operation.error_type) {
      phase.append(document.createTextNode(` · ${operation.error_type}`));
    }
    const message = classed('p', 'sp-status', operation.message);
    message.setAttribute('role', 'status');

    const check = classed('button', 'sp-btn', COPY.check);
    const complete = classed('button', 'sp-btn sp-btn-primary', COPY.complete);
    check.type = 'button';
    complete.type = 'button';
    const actions = classed('div', 'sp-acts');
    actions.append(check, complete);
    body.append(state, phase, actions, message);
    panel.append(heading, body);

    const key = PREFIX + operation.request_id;
    const checkedKey = `${key}.checked`;
    let pending = Boolean(saved(key));
    let verified = saved(checkedKey);
    const closed = terminal(operation);

    function update() {
      check.disabled = closed || pending;
      complete.disabled = closed || pending || !verified;
    }

    async function poll(request) {
      if (generation !== view) return;
      try {
        const result = await api(`/${encodeURIComponent(request.request_id)}`);
        if (generation !== view) return;
        if (requests.missing(result, message, key)) return;
        message.textContent =
          `${result.status}: ${result.message || ''}` + COPY.reviewRequest(request.request_id);
        if (result.status === 'CHECKED') {
          verified = {
            request_id: request.request_id,
            generation: result.generation,
            outcome: result.outcome,
          };
          sessionStorage.setItem(checkedKey, JSON.stringify(verified));
          sessionStorage.removeItem(key);
          pending = false;
          message.textContent += COPY.verified(result.outcome);
          update();
        } else if (['SUCCEEDED', 'REFUSED'].includes(result.status)) {
          sessionStorage.removeItem(key);
          pending = false;
          if (request.action === 'complete' || result.status === 'REFUSED') {
            verified = null;
            sessionStorage.removeItem(checkedKey);
          }
          update();
          if (result.status === 'SUCCEEDED') {
            window.dispatchEvent(new Event('spvm-hosts-refresh'));
          }
        } else if (result.status !== 'REVIEW_REQUIRED') {
          const timer = setTimeout(() => {
            timers.delete(timer);
            poll(request);
          }, 5000);
          timers.add(timer);
        }
      } catch (error) {
        if (generation === view) {
          message.textContent = error.message + COPY.keepRequest(request.request_id);
        }
      }
    }

    async function submit(action) {
      /* saved(key) is read fresh, not through `pending`: a row rebuilt while
       * another copy of it had a review request in flight must not overwrite
       * that request ID. */
      if (pending || closed || saved(key)) return;
      if (!requests.writable(message)) return;
      if (action === 'complete') {
        if (!verified) return;
        const answer = await requests.ask(
          COPY.confirmComplete(
            operation.request_id,
            operation.host || 'this cloud',
            verified.outcome
          )
        );
        if (!answer) return;
        /* The dialog is modal, but neither a refresh of the history nor one
         * raised by an operation reaching SUCCEEDED is blocked by it. A row
         * that was replaced while the question stood submits nothing. */
        if (!requests.live(panel) || generation !== view) return;
        if (pending || closed || !verified || saved(key)) return;
        if (!requests.writable(message)) return;
      }
      const request = {
        request_id: crypto.randomUUID(),
        target_request_id: operation.request_id,
        action,
        generation: action === 'check' ? operation.generation : verified.generation,
        check_request_id: action === 'check' ? null : verified.request_id,
      };
      if (action === 'check') {
        verified = null;
        sessionStorage.removeItem(checkedKey);
      }
      sessionStorage.setItem(key, JSON.stringify(request));
      pending = true;
      update();
      fill(message, []);
      message.className = 'sp-status';
      message.textContent =
        (action === 'check' ? COPY.submittingCheck : COPY.submittingComplete)
        + COPY.reviewRequest(request.request_id);
      try {
        await api(
          `?page=${catalog.page}&snapshot=${encodeURIComponent(catalog.snapshot)}`,
          request
        );
        await poll(request);
      } catch (error) {
        if (error.notAccepted) {
          sessionStorage.removeItem(key);
          pending = false;
          update();
        }
        message.textContent =
          error.message
          + (error.notAccepted ? COPY.notAccepted : COPY.keepNoRepeat(request.request_id));
      }
    }

    check.addEventListener('click', () => submit('check'));
    complete.addEventListener('click', () => submit('complete'));
    update();
    const request = saved(key);
    if (request && !closed) poll(request);
    return panel;
  }

  /* ──────────────────────────────────────────────────────────────────────
   * Pagination
   * ────────────────────────────────────────────────────────────────────── */

  function pager(catalog, position) {
    const navigation = classed('nav', 'sp-pager');
    navigation.setAttribute('aria-label', COPY.pagesLabel(position));
    const previous = classed('button', 'sp-btn sp-btn-sm', COPY.previous);
    const next = classed('button', 'sp-btn sp-btn-sm', COPY.next);
    previous.type = 'button';
    next.type = 'button';
    previous.disabled = catalog.page <= 1;
    next.disabled = catalog.page >= catalog.total_pages;
    previous.addEventListener('click', () => refresh(catalog.page - 1));
    next.addEventListener('click', () => refresh(catalog.page + 1));
    navigation.append(
      previous,
      el('span', COPY.page(catalog.page, catalog.total_pages, catalog.total)),
      next
    );
    return navigation;
  }

  async function refresh(page = currentPage, latest = false, allowReset = true) {
    const generation = ++view;
    for (const timer of timers) clearTimeout(timer);
    timers.clear();
    if (latest) snapshot = null;
    fill(root, [classed('p', 'sp-lede', COPY.loading)]);
    try {
      const query = `?page=${page}${snapshot ? `&snapshot=${encodeURIComponent(snapshot)}` : ''}`;
      const catalog = await api(query);
      if (generation !== view) return;
      if (!acceptable(catalog, page)) throw new Error(COPY.mismatch);
      currentPage = catalog.page;
      snapshot = catalog.snapshot;
      const observed = classed(
        'p',
        'sp-hint',
        COPY.observed(new Date(catalog.observed_at * 1000).toISOString())
      );
      const list = classed('div', 'sp-list');
      for (const operation of catalog.operations) {
        list.append(row(operation, generation, catalog));
      }
      if (!catalog.operations.length) {
        const empty = classed('div', 'sp-empty');
        empty.append(classed('p', 'sp-empty-body', COPY.empty));
        list.append(empty);
      }
      fill(root, [observed, pager(catalog), list, pager(catalog, 'end')]);
      if (!allowReset) {
        root.insertBefore(classed('p', 'sp-note sp-note-info', COPY.reset), root.firstChild);
      }
    } catch (error) {
      if (generation !== view) return;
      if (error.historyChanged && allowReset) {
        snapshot = null;
        currentPage = 1;
        return refresh(1, true, false);
      }
      fill(root, [classed('p', 'sp-lede sp-status-bad', error.message + COPY.retained)]);
    }
    return undefined;
  }

  /* Abandon this view, so no timer outlives the document or a test. */
  function stop() {
    ++view;
    for (const timer of timers) clearTimeout(timer);
    timers.clear();
  }

  window.SpvmHostOperations = { COPY, acceptable, terminal, tone, row, pager, refresh, stop };

  if (!window.SP_CONSOLE_MANUAL_INIT && !requests.leaving()) {
    window.addEventListener('spvm-hosts-refresh', () => refresh(1, true));
    document.getElementById('refresh-operations').addEventListener('click', () => refresh(1, true));
    window.addEventListener('pagehide', stop);
    refresh();
  }
})();
