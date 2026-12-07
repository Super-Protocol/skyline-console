/* SPDX-License-Identifier: Apache-2.0
 *
 * Shared request semantics for the administrative SPVM pages: the NOT_FOUND
 * dismissal, the confirmation dialog, and the two page-state guards.
 *
 * This module is loaded by both a migrated page (spvm-host-budgets.html, on
 * sp-console.css) and an unmigrated one (spvm-settings.html, still on
 * spvm-host-budgets.css). It therefore carries both class names on the one
 * control it creates and degrades to window.confirm() when the page it runs
 * in has no shared <dialog>. The two stylesheets are never loaded together,
 * so exactly one of the two class sets ever matches.
 */
'use strict';
(() => {
  /* The dialog element a migrated page declares. Absent on a page that has
   * not been migrated: there, every confirmation stays a window.confirm(). */
  const DIALOG_ID = 'sp-confirm';

  const COPY = {
    cancel: 'Cancel',
    confirm: 'Confirm',
    dismiss: 'Dismiss local request',
    /* Refusing a write on a cached document. The wording matches the shell's
     * stale banner: same cause, same remedy. */
    stale:
      'This page is out of date and nothing was submitted. Reload bypassing the cache '
      + '(Ctrl+Shift+R, or Shift+Cmd+R on macOS), then make the change again.',
  };

  function el(tag, text) {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    return node;
  }

  /* Empty a node, then append the given children. Plain DOM calls: the jsdom
   * the repository's jest runs on has no replaceChildren(). */
  function fill(node, children) {
    while (node.firstChild) node.removeChild(node.firstChild);
    for (const child of children) node.append(child);
    return node;
  }

  /* ──────────────────────────────────────────────────────────────────────
   * Form controls
   * ──────────────────────────────────────────────────────────────────────
   * Every control a page builds goes through these two, so every control has
   * a label a screen reader can reach and the same markup the stylesheet
   * expects. The sequence only has to be unique inside one document; it is
   * never asserted on and never persisted.
   * ────────────────────────────────────────────────────────────────────── */

  let sequence = 0;

  /* A labelled input or select. `spec.control` is 'input' (default),
   * 'select' or 'textarea'; `spec.wide` makes it span a two-column grid. */
  function field(spec) {
    const id = `sp-f${++sequence}`;
    const wrapper = el('div');
    wrapper.className = spec.wide ? 'sp-field sp-field-wide' : 'sp-field';
    const label = el('label', spec.label);
    label.htmlFor = id;
    const control = el(spec.control || 'input');
    control.id = id;
    if (!spec.control || spec.control === 'input') control.type = spec.type || 'text';
    wrapper.append(label, control);
    if (spec.hint) {
      const hint = el('p', spec.hint);
      hint.className = 'sp-hint';
      hint.id = `${id}-hint`;
      control.setAttribute('aria-describedby', hint.id);
      wrapper.append(hint);
    }
    if (spec.parent) spec.parent.append(wrapper);
    return { wrapper, control };
  }

  /* A checkbox. The input sits inside its own label, so it needs no id. */
  function check(spec) {
    const wrapper = el('label');
    wrapper.className = 'sp-check';
    const control = el('input');
    control.type = 'checkbox';
    control.checked = Boolean(spec.checked);
    wrapper.append(control, el('span', spec.label));
    if (spec.parent) spec.parent.append(wrapper);
    return { wrapper, control };
  }

  /* ──────────────────────────────────────────────────────────────────────
   * Page-state guards
   * ────────────────────────────────────────────────────────────────────── */

  /* True when the shell decided this document came from an earlier console
   * release. The markup may not match the script, so no write may be built
   * from it. Absent shell (an unmigrated page) means no guard and no change
   * in behaviour. */
  function stale() {
    return Boolean(window.SPConsole) && window.SPConsole.pageStatus === 'stale';
  }

  /* True while the shell is replacing this document with a fresh copy. A page
   * script must not spend a request on a document that is going away. */
  function leaving() {
    return Boolean(window.SPConsole) && window.SPConsole.pageStatus === 'reloading';
  }

  /* The one place a refusal is written. Returns false when the caller must
   * not submit, so a handler reads `if (!writable(message)) return;`. */
  function writable(message) {
    if (!stale()) return true;
    if (message) {
      fill(message, []);
      message.textContent = COPY.stale;
      message.classList.add('sp-status-bad');
    }
    return false;
  }

  /* True while the node is still in the document.
   *
   * A modal <dialog> does not stop the page the way window.confirm() did. The
   * 30-second lifecycle refresh, and a spvm-hosts-refresh raised by an
   * operation that reached SUCCEEDED, both keep running while a question is
   * on screen, and either rebuilds every card. The closure that asked the
   * question is then holding DOM nobody is looking at: it must submit
   * nothing, because the operator would see neither the request ID it
   * created nor the answer the worker gave. Every caller checks this the
   * moment ask() resolves. */
  function live(node) {
    return Boolean(node) && node.isConnected;
  }

  /* ──────────────────────────────────────────────────────────────────────
   * Confirmation
   * ────────────────────────────────────────────────────────────────────── */

  /* A confirmation is one question, then the consequences of answering yes.
   *
   *   ask({ question, lines, items, confirm })  ->  Promise<boolean>
   *
   * The resolved value has exactly window.confirm()'s meaning: true only for
   * the confirming button. Escape, the Cancel button and a dialog this page
   * cannot open all resolve false, and a false answer submits nothing.
   *
   * `text()` renders the spec as one string for that fallback. A caller that
   * replaces an existing window.confirm() passes `plain`: the exact string it
   * used to pass, so the unmigrated page and a browser without <dialog> keep
   * the wording they have today, character for character. */
  function text(spec) {
    if (typeof spec.plain === 'string') return spec.plain;
    return [spec.question, ...(spec.items || []), ...(spec.lines || [])].join('\n');
  }

  let open = false;

  function ask(spec) {
    const dialog = document.getElementById(DIALOG_ID);
    /* jsdom and any browser without <dialog> land here, as does a page that
     * declares no dialog at all. */
    if (!dialog || typeof dialog.showModal !== 'function') {
      return Promise.resolve(window.confirm(text(spec)));
    }
    /* A second question cannot be asked while the first is unanswered, and
     * ignoring the later click is the answer that submits nothing. */
    if (open) return Promise.resolve(false);

    const title = dialog.querySelector('.sp-dialog-title');
    const body = dialog.querySelector('.sp-dialog-copy');
    const accept = dialog.querySelector('.sp-dialog-accept');
    const cancel = dialog.querySelector('.sp-dialog-cancel');
    if (!title || !body || !accept || !cancel) {
      return Promise.resolve(window.confirm(text(spec)));
    }

    title.textContent = spec.question;
    accept.textContent = spec.confirm || COPY.confirm;
    cancel.textContent = COPY.cancel;
    fill(body, [
      ...(spec.items && spec.items.length
        ? [fill(el('ul'), spec.items.map((item) => el('li', item)))]
        : []),
      ...(spec.lines || []).map((line) => el('p', line)),
    ]);

    open = true;
    return new Promise((resolve) => {
      const settle = (answer) => {
        if (!open) return;
        open = false;
        accept.removeEventListener('click', confirmed);
        cancel.removeEventListener('click', cancelled);
        dialog.removeEventListener('close', closed);
        if (dialog.open) dialog.close();
        resolve(answer);
      };
      function confirmed() {
        settle(true);
      }
      function cancelled() {
        settle(false);
      }
      /* Escape closes a modal <dialog> natively; that is the Cancel answer. */
      function closed() {
        settle(false);
      }
      accept.addEventListener('click', confirmed);
      cancel.addEventListener('click', cancelled);
      dialog.addEventListener('close', closed);
      dialog.showModal();
      cancel.focus();
    });
  }

  /* ──────────────────────────────────────────────────────────────────────
   * NOT_FOUND
   * ────────────────────────────────────────────────────────────────────── */

  // NOT_FOUND is not permission to repeat an operation. Forget only the local
  // browser record after a separate operator decision; never resubmit here.
  function missing(result, message, key) {
    if (result.status !== 'NOT_FOUND') return false;
    const id = result.request_id;
    message.textContent = `NOT_FOUND: ${result.message || 'No request or result is recorded in the current project.'} Request: ${id} `;
    const dismiss = el('button', COPY.dismiss);
    dismiss.type = 'button';
    /* Both skins, see the file header. */
    dismiss.className = 'button secondary sp-btn sp-btn-sm';
    dismiss.addEventListener('click', async () => {
      const answer = await ask({
        question: `Forget only this browser's saved request ${id}?`,
        lines: [
          'No server operation will be cancelled or repeated.',
          'Review any uncertain previous application before submitting a new change.',
        ],
        confirm: 'Forget local request',
        plain: `Forget only this browser's saved request ${id}? No server operation will be cancelled or repeated. Review any uncertain previous application before submitting a new change.`,
      });
      if (!answer) return;
      // Do not erase a newer request installed by another view in this tab.
      try {
        if (JSON.parse(sessionStorage.getItem(key) || 'null')?.request_id !== id) return;
      } catch (_) {
        return;
      }
      sessionStorage.removeItem(key);
      window.dispatchEvent(new Event('spvm-hosts-refresh'));
    });
    message.append(dismiss);
    return true;
  }

  window.SpvmResourceRequests = {
    COPY,
    missing,
    ask,
    text,
    stale,
    leaving,
    writable,
    live,
    field,
    check,
    fill,
    el,
  };
})();
