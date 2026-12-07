/* SPDX-License-Identifier: Apache-2.0
 *
 * Drives the review copy of the Create Swarm cluster page.
 *
 * Test fixture: it is never copied into SuperProtocol/assets/ and never
 * reaches the console image. It keeps the review copy offline — the page
 * script is the real one, but the API it calls is the fixture API, so a
 * published review copy never depends on a live SPVM API and never shows a
 * real project, template, host, domain or request ID.
 *
 * It must run before the page scripts, which is why the page loads it first:
 * window.fetch has to be the fake one by the time they start, and
 * SP_CONSOLE_MANUAL_INIT has to be set before the shell self-starts.
 */
window.SP_CONSOLE_MANUAL_INIT = true;

(() => {
  'use strict';

  const fixtures = window.SwarmCreateFixtures;

  /* The one state that is not about the data: the shell decided this document
   * is a cached copy from an earlier release, so every write refuses. */
  const STALE = 'stale';

  /* Two states are the same catalog with a different answer from the creation
   * endpoint, because what they show only appears once a request was made. */
  const OUTCOMES = { review: 'review', rejected: 'rejected' };
  const DATA = { stale: 'ready', review: 'ready', rejected: 'ready' };

  const LABELS = {
    stale: 'Stale page',
    review: 'Creation needs review',
    rejected: 'Creation refused',
  };

  const NOTES = {
    ready:
      'A complete form on three nodes. Each field carries its own feedback: the resources of the '
      + 'chosen flavor, how many reported hosts the chosen release may be placed on, and whether '
      + 'publication is configured. Press Create cluster — the confirmation is the shared dialog, '
      + 'Cancel and Escape submit nothing, and Confirm fills the request log as the fixture '
      + 'operation advances. Switch the SPVM image to the debug release and back to see an '
      + 'explicit host being cleared.',
    blocked:
      'Publication is not configured, so a public creation is refused: Create cluster is offered '
      + 'only once "No public UI publication" is chosen explicitly. The blocking checks are the '
      + "publisher's own codes.",
    capacity:
      'The host catalog did not answer. The warning sits where the choice is made, and placement '
      + 'offers Auto only.',
    long:
      'The longest strings and the largest numbers the form has to survive: an 84-character '
      + 'template name, a flavor name longer than its control, 9-digit GiB figures and a '
      + '66-character host name.',
    empty: 'Nothing is enrolled for this user: no template, no release, no flavor.',
    error: 'The SPVM API does not answer. The page says so and offers no form.',
    loading: 'The first load, before the API answers.',
    stale:
      'The shell found this document is a cached copy from an earlier console release. The form '
      + 'can still be read; Create cluster is withdrawn and a forced submit refuses and says why.',
    review:
      'The same form, with an operation that ends in REVIEW_REQUIRED. Press Create cluster and '
      + 'confirm: the stored request ID stays, because it is the one to quote and never to '
      + 'replay.',
    rejected:
      'The same form, with a creation the server refuses before acceptance. Press Create cluster '
      + 'and confirm: the request is forgotten and the form is offered again.',
  };

  const ORDER = [
    'ready', 'blocked', 'capacity', 'long', 'empty', 'error', 'loading', STALE, 'review',
    'rejected',
  ];

  let scenario = 'ready';
  let pristine = null;

  function label(name) {
    return LABELS[name] || (fixtures.SCENARIOS[name] || {}).label || name;
  }

  function install() {
    window.fetch = fixtures.fakeFetch(DATA[scenario] || scenario, null, {
      outcome: OUTCOMES[scenario] || null,
    });
  }

  /* A scenario switch is a fresh read of the page, so nothing a previous
   * scenario stored may leak into it. */
  function forgetRequests() {
    for (const key of Object.keys(window.sessionStorage)) {
      if (key.indexOf('spvm.') === 0) window.sessionStorage.removeItem(key);
    }
  }

  /* The form, as the document declared it. Replacing the live form with a
   * fresh copy is what makes a scenario switch a reload rather than a second
   * render over the first one's state: the old listeners go with the old
   * nodes, and the page's own start() wires the new ones. */
  function restoreForm() {
    const live = document.getElementById('create-form');
    live.parentNode.replaceChild(pristine.cloneNode(true), live);
    document.getElementById('status').textContent = 'Loading approved configurations…';
    document.getElementById('status').classList.remove('sp-status-bad');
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

    restoreForm();
    window.SPCreate.bootstrap();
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
    pristine = document.getElementById('create-form').cloneNode(true);
    window.SPConsole.init({
      document,
      href: window.location.href,
      navigate: () => {},
      fetch: window.fetch,
    });
    switcher();
    render();
  }

  document.addEventListener('DOMContentLoaded', start, { once: true });
})();
