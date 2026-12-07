/* SPDX-License-Identifier: Apache-2.0
 *
 * Drives the review copy of the Host resource budgets page.
 *
 * Test fixture: it is never copied into SuperProtocol/assets/ and never
 * reaches the console image. It keeps the review copy offline — the page
 * scripts are the real ones, but the API they call is the fixture API, so a
 * published review copy never depends on a live SPVM API and never shows a
 * real host, project, pool path or request ID.
 *
 * It must run before the page scripts, which is why the page loads it first:
 * window.fetch has to be the fake one by the time they start, and
 * SP_CONSOLE_MANUAL_INIT has to be set before the shell self-starts.
 */
window.SP_CONSOLE_MANUAL_INIT = true;

(() => {
  'use strict';

  const fixtures = window.SpvmHostFixtures;
  let scenario = 'healthy';

  /* The one scenario that is not about the data: the shell decided this
   * document is a cached copy from an earlier release, so every write refuses
   * and the banner says why. */
  const STALE = 'stale';

  const NOTES = {
    healthy:
      'One enabled host with a budget, a pool and a GPU; one unconfigured host that is also '
      + 'blocked by active instances. Open a card: the scheduling controls, the two tables and '
      + 'the three editors are inside. Every confirmation is the shared dialog, and Cancel '
      + 'submits nothing.',
    long:
      'The same page with the longest strings and the largest numbers it has to survive: an '
      + '84-character hostname, a 9-digit GiB total, four blockers, and a lifecycle observation '
      + 'an hour old, which reads as UNKNOWN rather than as a state.',
    empty: 'Nothing has been delegated for resource management, and no operation is recorded.',
    error: 'The SPVM API does not answer. The page says so and shows no stale card.',
    loading: 'The first load, before the API answers.',
    stale:
      'The shell found this document is a cached copy from an earlier console release. The page '
      + 'can still be read; every write refuses and says why. Try Disable new launches.',
  };

  const ORDER = ['healthy', 'long', 'empty', 'error', 'loading', STALE];

  function label(name) {
    if (name === STALE) return 'Stale page';
    return (fixtures.SCENARIOS[name] || {}).label || name;
  }

  function install() {
    window.fetch = fixtures.fakeFetch(scenario === STALE ? 'healthy' : scenario);
  }

  /* A scenario switch is a fresh read of the page, so nothing a previous
   * scenario stored may leak into it. */
  function forgetRequests() {
    for (const key of Object.keys(window.sessionStorage)) {
      if (key.indexOf('spvm.') === 0) window.sessionStorage.removeItem(key);
    }
  }

  function render() {
    install();
    forgetRequests();
    document.getElementById('g-scenario-note').textContent = NOTES[scenario] || '';
    for (const button of document.querySelectorAll('#g-scenarios button')) {
      button.setAttribute('aria-pressed', String(button.dataset.scenario === scenario));
    }

    /* The shell's verdict on this document is what the page reads to decide
     * whether it may write. */
    window.SPConsole.pageStatus = scenario === STALE ? 'stale' : 'current';
    const header = document.getElementById('sp-shell');
    const banner = header.querySelector('.sp-banner');
    if (scenario === STALE) window.SPConsole.showStaleBanner(header);
    else if (banner) banner.remove();

    window.SpvmHostBudgets.refresh();
    window.SpvmHostOperations.refresh(1, true);
  }

  function switcher() {
    const group = document.getElementById('g-scenarios');
    for (const name of ORDER) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = label(name);
      button.dataset.scenario = name;
      button.setAttribute('aria-pressed', 'false');
      button.addEventListener('click', () => {
        scenario = name;
        render();
      });
      group.append(button);
    }
  }

  function start() {
    install();
    window.SPConsole.init({
      document,
      href: window.location.href,
      navigate: () => {},
      fetch: window.fetch,
    });
    switcher();
    /* The page's own controls, wired the way the page wires them when it
     * starts itself. */
    document.getElementById('refresh').addEventListener('click', () =>
      window.SpvmHostBudgets.refresh()
    );
    document.getElementById('refresh-operations').addEventListener('click', () =>
      window.SpvmHostOperations.refresh(1, true)
    );
    window.addEventListener('spvm-hosts-refresh', () => window.SpvmHostBudgets.refresh());
    render();
  }

  document.addEventListener('DOMContentLoaded', start, { once: true });
})();
