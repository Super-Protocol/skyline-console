/* SPDX-License-Identifier: Apache-2.0
 *
 * Super Protocol console — the request log.
 *
 * One row per observed phase of a request the operator made, newest first,
 * carrying the request ID they would quote to the operator of the cloud. It
 * replaces the grey <p>/<pre> of sentences joined with "\n" that every SPVM
 * page used to report progress, errors and instructions in one block.
 *
 * The component knows nothing about clusters, hosts, releases or any other
 * subject: a caller passes the tone, the lead, the explanation and the dedupe
 * key, and this module owns the model (bounded length, consecutive duplicates
 * collapsed) and the markup (.sp-log in sp-console.css).
 *
 *   const rows = SPRequestLog.append(previous, SPRequestLog.event({ ... }));
 *   container.append(SPRequestLog.render(rows, { empty: '…' }));
 *
 * Why the dedupe key exists: a progress poll that keeps reporting the same
 * phase every five seconds adds nothing, and a log that grows a row per poll
 * buries the one row that changed. Consecutive rows with the same key collapse
 * into the first one, so the time shown is when the phase was first observed.
 *
 * Everything except render() and copyable() is a pure function over explicit
 * arguments, so the unit tests can state the model without a browser.
 */
'use strict';
(() => {
  /* How many rows one log keeps. Older rows are dropped: this is a progress
   * report for the request in front of the operator, not an audit trail —
   * the server owns that, and the request ID is how it is queried. */
  const LIMIT = 12;

  /* The id of the page's live region for copy confirmations. A page declares
   * it once (<p id="copy-status" class="sp-sr" role="status" aria-live>), so
   * a copy button announces itself instead of changing nothing visible. */
  const ANNOUNCE = 'copy-status';

  /* Every user-facing string of the component lives here, nowhere else. */
  const COPY = {
    title: 'Request log',
    empty: 'No request has been made from this browser yet.',
    note: 'Times are when this browser observed the phase, not server timestamps.',
    request: 'Request ',
    requestIdLabel: 'request ID',
    copy: 'copy',
    copyLabel: 'Copy',
    copied: (what) => `Copied the ${what}.`,
    copyFailed: 'Copying is unavailable in this browser; select the value instead.',
  };

  /* ======================================================================
   * The model
   * ====================================================================== */

  /* One row. `tone` picks the dot — 'ok', 'wait' or 'bad' — and nothing else;
   * `lead` is the line the operator reads first and is kept verbatim from the
   * server where the caller has a server string; `body` is the explanation
   * underneath it. `at` is when this browser observed the phase. */
  function event(options) {
    const settings = options || {};
    return {
      tone: settings.tone || 'ok',
      lead: settings.lead,
      body: settings.body || null,
      requestId: settings.requestId || null,
      at: settings.at instanceof Date ? settings.at : new Date(),
      dedupe: settings.dedupe || null,
    };
  }

  /* Prepend a row, collapse a repeat of the newest one, and keep the log
   * bounded. Returns a new array; the caller owns where it is stored. */
  function append(log, entry) {
    const rows = Array.isArray(log) ? log : [];
    const previous = rows[0];
    if (previous && entry.dedupe && previous.dedupe === entry.dedupe) return rows;
    return [entry, ...rows].slice(0, LIMIT);
  }

  /* ======================================================================
   * The markup
   * ====================================================================== */

  function element(doc, tag, className, text) {
    const node = doc.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  /* A value worth quoting, with a button that copies it. The value is shown
   * truncated by the stylesheet rather than wrapped mid-string, and carries
   * its full text as a title, so a request ID stays one selectable token. */
  function copyable(value, label, options) {
    const settings = options || {};
    const doc = settings.document || document;
    const host = element(doc, 'span', 'sp-copyable');
    const text = element(doc, 'span', 'sp-uuid', value);
    text.title = value;
    const copy = element(doc, 'button', null, COPY.copy);
    copy.type = 'button';
    copy.setAttribute('aria-label', `${COPY.copyLabel} ${label}`);
    copy.addEventListener('click', async () => {
      const announce = doc.getElementById(settings.announce || ANNOUNCE);
      try {
        await navigator.clipboard.writeText(value);
        if (announce) announce.textContent = COPY.copied(label);
      } catch (_) {
        if (announce) announce.textContent = COPY.copyFailed;
      }
    });
    host.append(text, copy);
    return host;
  }

  /* The log as one element. `options.empty` replaces the sentence shown when
   * there is nothing yet, because what "nothing yet" means is the caller's
   * subject, not this component's. */
  function render(rows, options) {
    const settings = options || {};
    const doc = settings.document || document;
    const log = element(doc, 'div', 'sp-log');
    log.append(element(doc, 'p', 'sp-rules-title', COPY.title));
    if (!Array.isArray(rows) || !rows.length) {
      log.append(element(doc, 'p', 'sp-log-empty', settings.empty || COPY.empty));
      return log;
    }
    rows.forEach((row) => {
      const line = element(doc, 'div', `sp-ev${row.tone === 'ok' ? '' : ' sp-ev-' + row.tone}`);
      const mark = element(doc, 'span', 'sp-m');
      mark.setAttribute('aria-hidden', 'true');
      const text = element(doc, 'p');
      text.append(element(doc, 'b', null, row.lead));
      if (row.body) text.append(doc.createTextNode(' ' + row.body));
      if (row.requestId) {
        const rid = element(doc, 'span', 'sp-rid');
        rid.append(
          doc.createTextNode(COPY.request),
          copyable(row.requestId, COPY.requestIdLabel, settings),
        );
        text.append(rid);
      }
      const time = element(doc, 'span', 'sp-t', row.at.toLocaleTimeString());
      line.append(mark, text, time);
      log.append(line);
    });
    log.append(element(doc, 'p', 'sp-log-empty', COPY.note));
    return log;
  }

  window.SPRequestLog = { LIMIT, ANNOUNCE, COPY, event, append, copyable, render };
})();
