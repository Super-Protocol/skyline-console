/* SPDX-License-Identifier: Apache-2.0
 *
 * Super Protocol console — shared shell and page-version guard.
 *
 * Every migrated SPVM page carries two things in its HTML:
 *
 *   <meta name="sp-page" content="<page>/<n>">
 *   <header id="sp-shell" data-section="<section>"></header>
 *
 * This module fills that header with the product identity, the section
 * navigation and the authenticated scope, and it checks that the HTML the
 * browser is showing belongs to the same console release as this script.
 *
 * Why the guard exists: nginx serves every file under / with `expires 1d`,
 * and the ?v= rewrite in SuperProtocol/build/assemble-static.js only touches
 * src/href *inside* HTML. A browser holding yesterday's HTML can therefore
 * run today's JS against yesterday's DOM. On a mismatch we reload once with
 * a ?r=<n> cache key; if ?r is already set we stop and say so, so a stale
 * intermediate cache can never turn into a redirect loop.
 *
 * It replaces spvm-project.js for migrated pages and keeps its semantics
 * exactly: read the authenticated scope, never exchange a token, never
 * switch a project, tell the operator to select the workload project when
 * the current one is not it, and warn instead of guessing when the call
 * fails. spvm-project.js itself is untouched and still serves the pages
 * that have not been migrated yet.
 *
 * Everything is a pure function over explicit arguments so the unit tests
 * in SuperProtocol/test can exercise the states without a browser.
 */
(() => {
  'use strict';

  /* One static table. Every row is a section of the console: the path it
   * lives at, the label in the navigation, and the page version this build
   * expects that page's HTML to declare. Bump `version` in the row and in
   * the page's <meta name="sp-page"> together whenever a page's markup
   * changes in a way its own script depends on. */
  const PAGES = [
    { section: 'clusters', path: '/swarm-clusters.html', label: 'Clusters', version: 2 },
    { section: 'create', path: '/swarm-create.html', label: 'Create cluster', version: 1 },
    { section: 'nodes', path: '/swarm-nodes.html', label: 'Add node', version: 1 },
    { section: 'releases', path: '/swarm-releases.html', label: 'Releases', version: 1 },
    { section: 'flavors', path: '/spvm-flavors.html', label: 'Flavors', version: 1 },
    { section: 'budgets', path: '/spvm-host-budgets.html', label: 'Host resources', version: 1 },
    { section: 'settings', path: '/spvm-settings.html', label: 'Settings', version: 1 },
  ];

  /* The page key used in <meta name="sp-page"> is the file name without its
   * extension, so a page and its guard entry can never drift apart. */
  const pageKey = (path) => path.replace(/^\//, '').replace(/\.html$/, '');

  const HOME = '/swarm-clusters.html';
  const SKYLINE = '/compute/instance';
  const PROJECT_ENDPOINT = '/spvm-api/v1/project';
  const RELOAD_PARAM = 'r';

  /* Every user-facing string of the shell lives here, nowhere else. */
  const COPY = {
    product: 'Super Protocol',
    tagline: 'Confidential cloud console',
    navLabel: 'Console sections',
    skyline: 'Skyline',
    skylineTitle: 'Back to the Skyline dashboard',
    projectLabel: 'Project',
    projectChecking: 'Checking project…',
    projectUnknown: 'Project unavailable',
    projectError:
      'Unable to verify the current project. Check your Skyline login before submitting changes.',
    workloadHint: (name) =>
      name
        ? `For Swarm workloads, select ${name} in the Skyline project selector.`
        : 'For Swarm workloads, select the Swarm workload project in the Skyline project selector.',
    openSkyline: 'Open Skyline',
    staleLead: 'This page is out of date.',
    staleBody:
      'Your browser is showing a copy of this page from an earlier console release, so what you see may not match what the console does. Reload bypassing the cache (Ctrl+Shift+R, or Shift+Cmd+R on macOS) before submitting anything.',
  };

  /* ──────────────────────────────────────────────────────────────────────
   * Navigation
   * ────────────────────────────────────────────────────────────────────── */

  /* The navigation for one section. `current` is true for at most one row;
   * an unknown section simply has no current row rather than throwing. */
  function navigation(section) {
    return PAGES.map((page) => ({
      section: page.section,
      path: page.path,
      label: page.label,
      current: page.section === section,
    }));
  }

  /* ──────────────────────────────────────────────────────────────────────
   * Authenticated scope
   * ────────────────────────────────────────────────────────────────────── */

  /* Map the /spvm-api/v1/project payload onto what the shell shows. The
   * three states are: the workload project (ok), some other project (warn
   * plus the hint that tells the operator where to switch), and no usable
   * answer (muted plus the login warning). A payload that does not carry
   * both a string id and a string name counts as no usable answer — the
   * same check spvm-project.js has always made. */
  function projectState(payload) {
    const valid =
      payload !== null &&
      typeof payload === 'object' &&
      typeof payload.id === 'string' &&
      typeof payload.name === 'string';
    if (!valid) {
      return { tone: 'muted', label: COPY.projectUnknown, name: null, note: COPY.projectError, link: null };
    }
    if (payload.is_workload_project === true) {
      return { tone: 'ok', label: COPY.projectLabel, name: payload.name, note: null, link: null };
    }
    const workload =
      typeof payload.workload_project_name === 'string' ? payload.workload_project_name : null;
    return {
      tone: 'warn',
      label: COPY.projectLabel,
      name: payload.name,
      note: COPY.workloadHint(workload),
      link: '/',
    };
  }

  /* Read the authenticated scope. Any transport or shape problem resolves to
   * the same "no usable answer" state; this never rejects, so a page script
   * cannot be left waiting on it. */
  async function loadProject(options) {
    const settings = options || {};
    const call = settings.fetch || (typeof fetch === 'function' ? fetch : null);
    if (!call) return projectState(null);
    try {
      const response = await call(settings.endpoint || PROJECT_ENDPOINT, {
        credentials: 'same-origin',
        cache: 'no-store',
      });
      if (!response || !response.ok) return projectState(null);
      return projectState(await response.json());
    } catch (_) {
      return projectState(null);
    }
  }

  /* ──────────────────────────────────────────────────────────────────────
   * Page-version guard
   * ────────────────────────────────────────────────────────────────────── */

  /* Read <meta name="sp-page" content="<page>/<n>">. Returns null when the
   * page does not take part in the guard or the value is not well formed. */
  function declaredPage(doc) {
    const meta = doc && doc.querySelector ? doc.querySelector('meta[name="sp-page"]') : null;
    if (!meta) return null;
    const match = /^([a-z0-9-]+)\/(\d+)$/.exec((meta.getAttribute('content') || '').trim());
    return match ? { page: match[1], version: Number(match[2]) } : null;
  }

  /* The version this build expects for a page key, or null for a key it does
   * not know. */
  function expectedVersion(page) {
    const row = PAGES.find((entry) => pageKey(entry.path) === page);
    return row ? row.version : null;
  }

  /* Compare the HTML the browser is showing with what this script expects.
   *
   *   'absent'    the page carries no sp-page meta — nothing to guard
   *   'current'   HTML and script agree
   *   'reloading' one redirect issued, with a ?r=<n> cache key
   *   'stale'     this build's own redirect already happened, or the page key
   *               is unknown; the caller shows the banner and never
   *               redirects again
   *
   * The ?r value is the expected version, which is what makes the second
   * request a different cache key from the first. That is also why only
   * ?r=<expected> ends the retry: a URL carrying some *other* ?r — an older
   * release's cache key kept in a bookmark, a link in a chat, a pinned tab —
   * has never been fetched with this build's key, so it is still owed its one
   * redirect. Treating any ?r as "already tried" would strand exactly those
   * URLs on stale HTML forever, which is the case this guard exists for. */
  function checkPageVersion(options) {
    const settings = options || {};
    const doc = settings.document;
    const declared = declaredPage(doc);
    if (!declared) return 'absent';
    const expected = expectedVersion(declared.page);
    if (expected !== null && expected === declared.version) return 'current';
    let url;
    try {
      url = new URL(settings.href);
    } catch (_) {
      return 'stale';
    }
    if (expected === null) return 'stale';
    if (url.searchParams.get(RELOAD_PARAM) === String(expected)) return 'stale';
    url.searchParams.set(RELOAD_PARAM, String(expected));
    settings.navigate(url.toString());
    return 'reloading';
  }

  /* ──────────────────────────────────────────────────────────────────────
   * Rendering
   * ────────────────────────────────────────────────────────────────────── */

  /* Empty a node, then append the given children. Plain DOM calls on
   * purpose: replaceChildren() is not available in the jsdom the repository's
   * jest runs on, and this keeps the module testable without a shim. */
  function fill(node, children) {
    while (node.firstChild) node.removeChild(node.firstChild);
    children.forEach((child) => node.append(child));
    return node;
  }

  function element(doc, tag, className, text) {
    const node = doc.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function renderBrand(doc) {
    const brand = element(doc, 'a', 'sp-brand');
    brand.href = HOME;
    const mark = element(doc, 'span', 'sp-mark');
    mark.setAttribute('aria-hidden', 'true');
    const words = element(doc, 'span', null, COPY.product);
    words.append(element(doc, 'small', null, COPY.tagline));
    brand.append(mark, words);
    return brand;
  }

  /* Below 760px the nav is a horizontal scroller (sp-console.css). Whether
   * its trailing edge should carry the fade is a fact about one box, so it is
   * a pure function over that box's three numbers and can be tested without
   * a layout engine. True means there is still content past the trailing
   * edge; the 1px tolerance absorbs fractional layout widths, which would
   * otherwise leave the cue on forever at the end of the scroll. */
  function navOverflow(box) {
    if (!box) return false;
    const width = Number(box.scrollWidth);
    const visible = Number(box.clientWidth);
    const offset = Number(box.scrollLeft) || 0;
    if (!Number.isFinite(width) || !Number.isFinite(visible)) return false;
    return width - offset - visible > 1;
  }

  /* Reflect navOverflow() onto the element the stylesheet reads, and keep it
   * true as the operator scrolls or resizes. */
  function trackNavOverflow(nav) {
    if (!nav || !nav.addEventListener) return nav;
    const sync = () => {
      nav.dataset.overflow = String(navOverflow(nav));
    };
    sync();
    nav.addEventListener('scroll', sync, { passive: true });
    const win = nav.ownerDocument && nav.ownerDocument.defaultView;
    if (win && win.addEventListener) win.addEventListener('resize', sync, { passive: true });
    return nav;
  }

  function renderNav(doc, section) {
    const nav = element(doc, 'nav', 'sp-nav');
    nav.setAttribute('aria-label', COPY.navLabel);
    navigation(section).forEach((item) => {
      const link = element(doc, 'a', null, item.label);
      link.href = item.path;
      if (item.current) link.setAttribute('aria-current', 'page');
      nav.append(link);
    });
    return trackNavOverflow(nav);
  }

  function renderScope(doc) {
    const scope = element(doc, 'div', 'sp-scope');

    const skyline = element(doc, 'a', 'sp-pill');
    skyline.href = SKYLINE;
    skyline.title = COPY.skylineTitle;
    const arrow = element(doc, 'span', null, '←');
    arrow.setAttribute('aria-hidden', 'true');
    skyline.append(arrow, doc.createTextNode(COPY.skyline));

    const project = element(doc, 'span', 'sp-pill sp-pill-muted');
    project.id = 'sp-project';
    project.setAttribute('role', 'status');
    project.setAttribute('aria-live', 'polite');
    project.textContent = COPY.projectChecking;

    scope.append(skyline, project);
    return scope;
  }

  /* Fill (or create) the shell header. Idempotent: calling it twice replaces
   * the contents rather than appending a second copy. */
  function renderShell(options) {
    const settings = options || {};
    const doc = settings.document;
    let header = settings.header || doc.getElementById('sp-shell');
    if (!header) {
      header = element(doc, 'header');
      header.id = 'sp-shell';
      const host = doc.querySelector('.sp-shell') || doc.body;
      if (!host) return null;
      host.prepend(header);
    }
    const section = settings.section || header.dataset.section || '';
    header.dataset.section = section;
    fill(header, [renderBrand(doc), renderNav(doc, section), renderScope(doc)]);
    const note = element(doc, 'p', 'sp-scope-note');
    note.id = 'sp-project-note';
    note.hidden = true;
    header.append(note);
    return header;
  }

  /* Write a project state into an already rendered shell. */
  function applyProject(header, state) {
    if (!header) return;
    const doc = header.ownerDocument;
    const pill = header.querySelector('#sp-project');
    const note = header.querySelector('#sp-project-note');
    if (!pill || !note) return;

    const tone = { ok: 'sp-pill', warn: 'sp-pill sp-pill-warn', muted: 'sp-pill sp-pill-muted' };
    pill.className = tone[state.tone] || tone.muted;
    if (state.tone !== 'muted') {
      const dot = element(doc, 'span', 'sp-dot');
      dot.setAttribute('aria-hidden', 'true');
      fill(pill, [dot, doc.createTextNode(`${state.label} `), element(doc, 'b', null, state.name)]);
    } else {
      pill.textContent = state.label;
    }

    fill(note, []);
    note.hidden = !state.note;
    if (state.note) {
      note.append(doc.createTextNode(state.note));
      if (state.link) {
        note.append(doc.createTextNode(' '));
        const link = element(doc, 'a', null, COPY.openSkyline);
        link.href = state.link;
        note.append(link);
      }
    }
  }

  /* The stale-page banner. Shown once, at the top of the shell, with
   * role="alert" so it is announced rather than merely drawn. */
  function showStaleBanner(header) {
    if (!header || header.querySelector('.sp-banner')) return null;
    const doc = header.ownerDocument;
    const banner = element(doc, 'p', 'sp-banner');
    banner.setAttribute('role', 'alert');
    const glyph = element(doc, 'span', 'sp-g', '!');
    glyph.setAttribute('aria-hidden', 'true');
    const body = element(doc, 'span');
    body.append(element(doc, 'b', null, COPY.staleLead), doc.createTextNode(` ${COPY.staleBody}`));
    banner.append(glyph, body);
    header.append(banner);
    return banner;
  }

  /* ──────────────────────────────────────────────────────────────────────
   * Entry point
   * ────────────────────────────────────────────────────────────────────── */

  const SPConsole = {
    PAGES: PAGES.map((page) => Object.freeze({ ...page, key: pageKey(page.path) })),
    COPY,
    HOME,
    SKYLINE,
    PROJECT_ENDPOINT,
    RELOAD_PARAM,
    pageKey,
    navigation,
    navOverflow,
    projectState,
    loadProject,
    declaredPage,
    expectedVersion,
    checkPageVersion,
    renderShell,
    applyProject,
    showStaleBanner,
    /* Set by init(): 'absent' | 'current' | 'reloading' | 'stale'. A page
     * script can read this to refuse a write on a stale document. */
    pageStatus: null,
  };

  /* Guard first, then shell: a document we are about to leave must not spend
   * a request on the project call. */
  async function init(options) {
    const settings = options || {};
    const doc = settings.document || document;
    const win = doc.defaultView || window;
    SPConsole.pageStatus = checkPageVersion({
      document: doc,
      href: settings.href || win.location.href,
      navigate: settings.navigate || ((target) => win.location.replace(target)),
    });
    if (SPConsole.pageStatus === 'reloading') return SPConsole.pageStatus;
    const header = renderShell({ document: doc, section: settings.section });
    if (SPConsole.pageStatus === 'stale') showStaleBanner(header);
    applyProject(header, await loadProject({ fetch: settings.fetch }));
    return SPConsole.pageStatus;
  }

  SPConsole.init = init;

  if (typeof window !== 'undefined') {
    window.SPConsole = SPConsole;
    if (!window.SP_CONSOLE_MANUAL_INIT) {
      if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', () => init(), { once: true });
      } else {
        init();
      }
    }
  }
})();
