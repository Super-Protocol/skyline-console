/* SPDX-License-Identifier: Apache-2.0
 *
 * Drives the design-check gallery. Test fixture: it is never copied into
 * SuperProtocol/assets/ and never reaches the console image.
 *
 * It keeps the gallery offline. sp-shell.js is the real module, but it is
 * started by hand with a stubbed project call, so the page renders the
 * healthy scope without any network at all — a published review copy must
 * never depend on a live SPVM API, and must never show a real project.
 */
window.SP_CONSOLE_MANUAL_INIT = true;

(() => {
  'use strict';

  const PROJECT = {
    id: '00000000-0000-4000-8000-000000000001',
    name: 'SWARM',
    workload_project_id: '00000000-0000-4000-8000-000000000001',
    workload_project_name: 'SWARM',
    is_workload_project: true,
  };

  function startShell() {
    if (!window.SPConsole) return;
    window.SPConsole.init({
      document,
      href: window.location.href,
      navigate: () => {},
      fetch: () => Promise.resolve({ ok: true, json: () => Promise.resolve(PROJECT) }),
    });
  }

  function wireSegmented() {
    document.querySelectorAll('.sp-seg').forEach((group) => {
      group.addEventListener('click', (event) => {
        const pressed = event.target.closest('button');
        if (!pressed) return;
        group.querySelectorAll('button').forEach((button) => {
          button.setAttribute('aria-pressed', String(button === pressed));
        });
      });
    });
  }

  /* The destructive confirmation, wired the way the real page will wire it:
   * the confirm button stays disabled until the exact name is typed and the
   * policy is acknowledged, and Cancel submits nothing. */
  function wireDialog() {
    const dialog = document.getElementById('sp-delete-dialog');
    const name = document.getElementById('sp-delete-name');
    const confirm = document.getElementById('sp-delete-confirm');
    const policy = document.getElementById('sp-delete-policy');
    const go = document.getElementById('sp-delete-go');
    if (!dialog || !name || !confirm || !policy || !go) return;

    let target = '';
    const sync = () => {
      go.disabled = !(confirm.value.trim() === target && policy.checked);
    };
    confirm.addEventListener('input', sync);
    policy.addEventListener('change', sync);

    document.querySelectorAll('[data-sp-delete]').forEach((button) => {
      button.addEventListener('click', () => {
        target = button.dataset.spDelete;
        name.textContent = target;
        confirm.value = '';
        confirm.placeholder = target;
        policy.checked = false;
        sync();
        dialog.showModal();
        confirm.focus();
      });
    });
  }

  document.addEventListener(
    'DOMContentLoaded',
    () => {
      startShell();
      wireSegmented();
      wireDialog();
    },
    { once: true }
  );
})();
