/* SPDX-License-Identifier: Apache-2.0
 *
 * Create Swarm cluster — the Super Protocol console form.
 *
 * What changed against the page this replaces (SUP-1036, variant B):
 *
 *   · the form is grouped — release and template, nodes and placement,
 *     publication, provider-configuration files — instead of one flat column
 *     of labels;
 *   · the feedback that belongs to a field is rendered next to that field,
 *     from the values /spvm-api/v1/cluster-catalog already returns: the
 *     resources of the chosen flavor, which hosts the chosen release is
 *     eligible for, what the host catalog reported, and why a public
 *     creation is blocked;
 *   · the five paragraphs of rules moved behind a "Rules and limits"
 *     disclosure, with their sentences unchanged;
 *   · creation progress is a request log with the request ID on every row,
 *     not a grey paragraph of sentences joined with "\n";
 *   · the confirmation is the page's shared <dialog> rather than confirm().
 *
 * What did not change, and must not:
 *
 *   · the endpoints, the request bodies and the key set of each body;
 *   · the publication default — 'public' unless 'none' is explicitly chosen —
 *     and the refusal to submit a public creation before publication is
 *     configured;
 *   · validation, in the browser and in the markup (required, pattern,
 *     maxlength) alike;
 *   · request-ID handling: one ID per creation, written to sessionStorage
 *     before the POST, resumed by a reload and never replayed, and the
 *     completed form is not re-armed for a second click.
 *
 * The capacity rule from the plan on SUP-1032: this page performs no capacity
 * arithmetic of its own. Everything it shows about hosts and resources is a
 * value the API returned or the same eligibility filter the page already
 * applied; the server owns the decision, and `check_capacity` still refuses a
 * request the page let through.
 *
 * Everything above renderNodes() is a pure function over explicit arguments,
 * exported on window.SPCreate so the unit tests can state it without a
 * browser.
 */
'use strict';
(() => {
  /* ======================================================================
   * Endpoints and storage — unchanged from the page this replaces
   * ====================================================================== */

  const API = {
    catalog: 'cluster-catalog',
    clusters: 'clusters',
    providerTemplates: 'provider-templates',
    providerTemplate: (id) => 'provider-templates/' + encodeURIComponent(id),
    operation: (id) => 'operations/' + encodeURIComponent(id),
  };

  const STORE = { creation: 'spvm.pendingClusterCreation.v1' };

  const POLL_MS = 5000;
  const MIN_NODES = 3;
  const MAX_NODES = 16;

  /* Provider-config import limits, exactly as the page this replaces had
   * them. They are the browser's half of a check the server repeats. */
  const TEMPLATE = {
    name: /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/,
    maxFiles: 32,
    maxFileBytes: 65536,
    maxTotalBytes: 524288,
    path: /^[A-Za-z0-9_./-]+$/,
    required: 'swarm/config.yaml',
  };

  /* ======================================================================
   * Copy
   * ======================================================================
   *
   * Every string this script can put on the screen. The page's static prose —
   * titles, labels, legends and the hints that never change — lives in
   * swarm-create.html; everything derived lives here.
   */

  const COPY = {
    /* Form state, in the status line above the form. Verbatim from the page
     * this replaces wherever that page had a sentence for the same event. */
    ready: 'Ready. No resources have been created.',
    noConfiguration:
      'No approved creation configuration, SPVM image or measured flavor is available to this '
      + 'user. Ask the operator to enroll a creation template.',
    bootFailed: (message) => `${message}. Sign in to Skyline and retry.`,
    editorOpen: 'Save or cancel the new provider template before creating a cluster.',
    templateInvalid:
      'Enter a DNS-safe template name and select a provider-config directory (1–32 files).',
    templateSaved: 'Provider template saved in Barbican and selected. No cluster was created.',
    templateReview: 'Import outcome needs review. Do not repeat under another name.',
    submitBlocked: 'The form cannot be submitted in its current state. Check the fields above.',
    inFlight:
      'This browser already has a creation request. Reload to follow it; do not create a second '
      + 'request ID.',

    /* Fields */
    flavorLabel: 'Measured flavor',
    hostLabel: 'Compute host',
    seed: 'Seed',
    join: (index) => `Join ${index}`,
    remove: 'Remove',
    autoHost: 'Auto — Nova selects a compatible host',
    flavorText: (profile) => {
      const r = profile.resources;
      return `${profile.display_name || profile.name} — ${r.vcpus} vCPU / ${r.ram_gib} GiB RAM `
        + `/ ${r.state_gib} GiB state / ${r.gpu.count} ${profile.gpu_display_name || 'GPU'}`;
    },
    flavorHint: (profile) => {
      const r = profile.resources;
      return `${r.vcpus} vCPU · ${r.ram_gib} GiB RAM · ${r.state_gib} GiB state · `
        + `${r.gpu.count} ${profile.gpu_display_name || 'GPU'}`;
    },
    hostAuto: 'Nova selects a compatible host for this node.',
    hostExplicit: 'An explicit host must fit the entire VM; no fallback to another host is used.',
    nodesNote: (count) =>
      `${count} node${count === 1 ? '' : 's'} · minimum ${MIN_NODES} · maximum ${MAX_NODES}. `
      + "Select each node's CPU, RAM, state disk and GPU through its measured flavor.",
    zone: (suffix) =>
      `Allowed DNS zone: *.${suffix}. Suggested names follow the cluster name; your edits are `
      + 'preserved. Blank fields use defaults.',
    submitNote: (count) =>
      `${count} new VM${count === 1 ? '' : 's'} will be launched. Every launch receives a unique `
      + 'node name.',

    /* Placement feedback — host catalog values, rendered where the choice is
     * made rather than in a paragraph under the form. */
    hostsEligible: (eligible, total) =>
      `Eligible compute hosts for the chosen release: ${eligible} of ${total} reported.`,
    hostsNoneEligible:
      'No reported compute host is eligible for the chosen release. Every node falls back to Auto '
      + 'placement, and the request may be refused.',
    hostsAdminOnly:
      'Explicit host selection is available to administrators. Nova selects a compatible host for '
      + 'every node.',
    hostsDropped: (names) =>
      `The chosen SPVM release changed which hosts are eligible, so the explicit host was cleared `
      + `for ${names}. Auto placement is used unless another host is selected.`,

    /* Publication — the sentences of the page this replaces, unchanged. */
    publicationNone: 'Public UI will not be published.',
    publicationReady:
      'Publication configured; Swarm DNS and public HTTPS will be checked after VM readiness.',
    publicationBlocked:
      'Public UI publication is not configured. Open General settings or explicitly choose no '
      + 'publication.',
    publicationStatus: (status) => `Publisher status: ${status}`,
    publicationBlockers: 'Blocking checks reported by the publisher:',

    /* The confirmation. `plain` below is the exact string the page this
     * replaces passed to confirm(), character for character. */
    confirmQuestion: (name, count) => `Create ${name} with ${count} new VMs?`,
    confirmButton: 'Create cluster',
    confirmNodes: (count) =>
      `Nodes: ${count} (1 seed, ${count - 1} join${count - 1 === 1 ? '' : 's'})`,
    confirmRelease: (name, release) => `Release: ${name} (${release})`,
    confirmTemplate: (name) => `Provider configuration: ${name}`,
    confirmSwarm: (domain) => `Swarm DNS name: ${domain}`,
    confirmPki: (domain) => `PKI DNS name: ${domain}`,
    confirmMarketplaces: (urls) => `Marketplace callbacks: ${urls.join(', ')}`,
    confirmPublication: (mode) =>
      `Swarm UI publication: ${mode === 'public' ? 'public' : 'none'}`,
    confirmAdvisory: 'Resource checks are advisory, not reservations.',
    confirmRetains: 'Failed or interrupted creation retains its resources for review.',
    defaultDomain: 'default',

    /* The request log */
    logEmpty: 'No creation request has been made from this browser.',
    logRequested: 'Creation requested',
    logRequestedBody: 'The request ID is stored in this browser until the request settles.',
    logResuming: 'Following the request this browser already made',
    logResumingBody: 'Nothing was submitted again; this is the same request ID.',
    logCancelled: 'Creation cancelled',
    logCancelledBody: 'Nothing was submitted.',
    logRejected: 'Request rejected before acceptance.',
    logUncertain: 'Outcome may be uncertain. Reload to check the same request.',
    logPollFailed: 'Reload to check this same operation; do not create another request.',
    logRolledBack: 'No resources have been created.',
    logReviewRequired: 'Operator review required. Do not submit a new request ID.',
    logPublished: (url) => `Public Swarm UI is ready: ${url}`,
    logNoPublication: 'Instances are ready. No public UI publication was requested.',
    logStaleRefused:
      'Nothing was submitted: this page is out of date. Reload bypassing the cache and make the '
      + 'request again.',
    progressLead: (status, phase) => `${status} · ${phase}`,
    progressCluster: (node) => `Cluster ${node}.`,
    progressNode: (entry) => `${entry.role}: ${entry.status} / ${entry.readiness || 'BOOTING'}`,

    /* The rules disclosure. Every sentence is the sentence the page this
     * replaces carried in body copy under the form. */
    rules: [
      {
        title: 'Placement',
        items: [
          'Use Auto placement or select a compute host for each node (administrators).',
          'An explicit host must fit the entire VM; no fallback to another host is used.',
          'Resource checks are advisory, not reservations.',
        ],
      },
      {
        title: 'Join order',
        items: [
          'The seed must pass signature and CA readiness before any join starts.',
          'No SSH or VM restart is used.',
          'Every launch receives a unique node name.',
        ],
      },
      {
        title: 'Nodes and flavors',
        items: [
          'At least three nodes are required.',
          "Select each node's CPU, RAM, state disk and GPU through its measured flavor.",
          'Failed or interrupted creation retains its resources for review.',
        ],
      },
      {
        title: 'Public Swarm UI',
        items: [
          'In public mode the configured publisher waits for Swarm DNS and verifies public HTTPS '
            + 'after instance readiness.',
          'Instance readiness alone does not mean the public Swarm UI is reachable.',
        ],
      },
    ],
  };

  /* ======================================================================
   * Pure model
   * ====================================================================== */

  const listOf = (value) => (Array.isArray(value) ? value : []);

  /* A debug release may only launch on a host that reports the debug trait,
   * and a confidential release only on a CC-ready host. This is the filter
   * the page this replaces already applied; nothing here is new data. */
  function isDebugRelease(image) {
    return Boolean(image) && typeof image.release === 'string' && image.release.endsWith('-debug');
  }

  function eligibleHosts(hosts, image) {
    const debug = isDebugRelease(image);
    return listOf(hosts).filter((host) => (debug ? host.debug_ready : host.cc_ready));
  }

  /* The explicit host choices a release change invalidates, as the indices of
   * the nodes that lose them. Separated from the DOM because "which choices
   * silently disappeared" is the one thing the operator has to be told. */
  function droppedHosts(selection, hosts) {
    const allowed = new Set(listOf(hosts).map((host) => host.id));
    return listOf(selection).reduce((dropped, host, index) => {
      if (host && !allowed.has(host)) dropped.push(index);
      return dropped;
    }, []);
  }

  const nodeName = (index) => (index ? COPY.join(index) : COPY.seed);

  /* Publication readiness, from the publication snapshot the catalog carries.
   * `ready` is the same condition the page this replaces used to decide
   * whether a public creation may be submitted: ENABLED with no blocker. */
  function publicationState(catalog, mode) {
    const publication = (catalog || {}).publication || null;
    const ready = Boolean(publication) && publication.status === 'ENABLED'
      && !listOf(publication.blockers).length;
    if (mode === 'none') {
      return { ready, tone: 'info', note: COPY.publicationNone, status: null, blockers: [] };
    }
    if (ready) {
      return { ready, tone: 'ok', note: COPY.publicationReady, status: null, blockers: [] };
    }
    return {
      ready,
      tone: 'warn',
      note: (catalog || {}).publication_error || COPY.publicationBlocked,
      status: publication ? publication.status : null,
      blockers: publication ? listOf(publication.blockers) : [],
    };
  }

  /* May the form be submitted? One readable boolean, so the enabled state of
   * the button and the check made after the confirmation are the same rule
   * rather than two copies of it that can drift apart.
   *
   * The confirmation is a modal <dialog> and therefore asynchronous, unlike
   * the confirm() it replaces: the answer arrives in a later turn of the
   * event loop, so the gate is read again at that point and not trusted from
   * before the question was asked. */
  function submitGate(state) {
    const settings = state || {};
    if (settings.busy === true) return false;
    if (settings.editorOpen === true) return false;
    if (settings.pageStatus === 'stale') return false;
    if (!settings.templates || !settings.images || !settings.profiles) return false;
    if (settings.mode === 'public' && settings.publicationReady !== true) return false;
    return true;
  }

  /* The suggested DNS names. `automatic` says which field still follows the
   * cluster name; an edited field is left alone, which is what the page this
   * replaces did and what its hint promises. */
  function suggestDomains(state) {
    const settings = state || {};
    const suffix = settings.suffix || '';
    const suggested = suffix && settings.name ? `${settings.name}.${suffix}` : '';
    const swarm = settings.automatic.swarm_domain ? suggested : settings.swarm_domain;
    const base = (swarm || '').trim() || suggested;
    const pki = settings.automatic.pki_domain
      ? (base ? 'ca.' + base : '')
      : settings.pki_domain;
    return { swarm_domain: swarm, pki_domain: pki };
  }

  /* The marketplace callbacks typed into the form, one per line. Blank lines
   * and repeats are dropped here so the request carries what the operator
   * meant; the bridge still validates every URL and refuses the rest. */
  function marketplaceRedirects(text) {
    const seen = [];
    for (const line of String(text || '').split('\n')) {
      const url = line.trim();
      if (url && !seen.includes(url)) seen.push(url);
    }
    return seen;
  }

  /* The creation request. The key set and every value are what the page this
   * replaces sent; `requestId` is passed in so the caller owns the one place
   * an ID is minted. An unused callback list is left out entirely, so a
   * creation that names none sends exactly the body it sent before. */
  function creationBody(form) {
    const redirects = marketplaceRedirects(form.marketplace_redirects);
    return {
      template: form.template,
      name: form.name,
      image: form.image,
      profiles: [...form.profiles],
      request_id: form.requestId,
      publication_mode: form.publication_mode,
      hosts: form.profiles.map((_, index) => form.hosts[index] || ''),
      swarm_domain: (form.swarm_domain || '').trim().toLowerCase(),
      pki_domain: (form.pki_domain || '').trim().toLowerCase(),
      ...(redirects.length ? { marketplace_redirects: redirects } : {}),
    };
  }

  /* One observed phase of a creation operation, as a log row. The server's
   * own words are the lead; the sentences under it are this build's. */
  /* What a settled operation means, in one sentence: the only part of a
   * progress row the status line repeats, because it is the part an operator
   * acts on. Null while the operation is still running. */
  function outcomeSentence(operation) {
    const value = operation || {};
    if (value.status === 'DELETED') return COPY.logRolledBack;
    if (value.status === 'REVIEW_REQUIRED') return value.error || COPY.logReviewRequired;
    if (value.status === 'SUCCEEDED') {
      return value.publication === 'UI_READY' && value.url
        ? COPY.logPublished(value.url)
        : COPY.logNoPublication;
    }
    return null;
  }

  function progressEvent(operation, requestId, at) {
    const value = operation || {};
    const status = value.status || '—';
    const phase = value.phase || 'Starting';
    const progress = listOf(value.progress).map(COPY.progressNode);
    const parts = [];
    if (value.node) parts.push(COPY.progressCluster(value.node));
    if (progress.length) parts.push(progress.join(' · '));
    const outcome = outcomeSentence(value);
    if (outcome) parts.push(outcome);
    const tone = status === 'SUCCEEDED'
      ? 'ok'
      : status === 'DELETED' || status === 'REVIEW_REQUIRED' ? 'bad' : 'wait';
    return window.SPRequestLog.event({
      tone,
      lead: COPY.progressLead(status, phase),
      body: parts.length ? parts.join(' ') : null,
      requestId,
      at,
      dedupe: `creation:${status}:${phase}:${progress.join('|')}`,
    });
  }

  /* The provider-config directory, read into the body the import endpoint
   * takes. Every refusal here is a refusal the server repeats; `files` is an
   * array of File-like objects, so the check is testable without a browser.
   * File contents never reach localStorage or sessionStorage. */
  async function collectFiles(files) {
    const chosen = listOf(files);
    const collected = {};
    let total = 0;
    let root = null;
    for (const file of chosen) {
      const parts = String(file.webkitRelativePath || '').split('/');
      const directory = parts.shift();
      const relative = parts.join('/');
      if (root === null) root = directory;
      total += file.size;
      if (root !== directory || !relative || file.size > TEMPLATE.maxFileBytes
        || total > TEMPLATE.maxTotalBytes || !TEMPLATE.path.test(relative)
        || relative.split('/').some((part) => !part || part === '.' || part === '..')
        || (relative !== 'authorized_keys' && !/\.ya?ml$/.test(relative))
        || Object.prototype.hasOwnProperty.call(collected, relative)) {
        throw Object.assign(
          new Error('Unsupported provider file path/type or directory size. Select only the '
            + 'intended provider-config directory.'),
          { requestAccepted: false },
        );
      }
      // eslint-disable-next-line no-await-in-loop
      collected[relative] = await file.text();
    }
    if (!Object.prototype.hasOwnProperty.call(collected, TEMPLATE.required)) {
      throw Object.assign(new Error(`The directory must contain ${TEMPLATE.required}.`),
        { requestAccepted: false });
    }
    return collected;
  }

  const templateDraftValid = (name, count) =>
    TEMPLATE.name.test(name) && count >= 1 && count <= TEMPLATE.maxFiles;

  /* ======================================================================
   * Everything below touches the DOM
   * ====================================================================== */

  const byId = (id) => document.getElementById(id);
  const requests = () => window.SpvmResourceRequests;
  const logger = () => window.SPRequestLog;
  const pageStatus = () => (window.SPConsole ? window.SPConsole.pageStatus : null);

  let catalog = null;
  let pending = null;
  let busy = true;
  let log = [];
  const nodeProfiles = [];
  const nodeHosts = [];
  const dropped = [];
  const automatic = { swarm_domain: true, pki_domain: true };

  async function api(path, body) {
    const response = await fetch('/spvm-api/v1/' + path, {
      method: body ? 'POST' : 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: body ? { 'Content-Type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined,
    });
    const value = await response.json();
    if (!response.ok) {
      const error = new Error(value.error || 'Cluster request failed');
      error.requestAccepted = value.request_accepted;
      throw error;
    }
    return value;
  }

  function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function fill(node, children) {
    while (node.firstChild) node.removeChild(node.firstChild);
    children.filter(Boolean).forEach((child) => node.append(child));
    return node;
  }

  /* The status line above the form: what the form wants from the operator.
   * Request outcomes go to the log, which is the record of what was sent. */
  function say(text, bad) {
    const status = byId('status');
    if (!status) return;
    status.textContent = text;
    status.classList.toggle('sp-status-bad', Boolean(bad));
  }

  /* True when the row was added, false when it collapsed into the newest one.
   * The caller uses that to decide whether the status line should repeat
   * itself: a five-second poll reporting the same phase announces nothing. */
  function record(entry) {
    const next = logger().append(log, entry);
    const added = next !== log;
    log = next;
    if (added) renderLog();
    return added;
  }

  function renderLog() {
    const host = byId('request-log');
    if (!host) return;
    fill(host, [logger().render(log, { empty: COPY.logEmpty })]);
  }

  function note(tone, text, items) {
    const classes = { ok: 'sp-note-ok', info: 'sp-note-info', warn: '', bad: 'sp-note-bad' };
    const box = element('p', `sp-note sp-note-flush ${classes[tone] || ''}`.trim());
    const glyph = element('span', 'sp-g', tone === 'warn' || tone === 'bad' ? '!' : 'i');
    glyph.setAttribute('aria-hidden', 'true');
    const body = element('span');
    body.append(document.createTextNode(text));
    if (items && items.length) {
      const list = element('ul', 'sp-items');
      items.forEach((item) => list.append(element('li', null, item)));
      body.append(list);
    }
    box.append(glyph, body);
    return box;
  }

  function fieldHint(id, text) {
    const hint = element('p', 'sp-hint', text);
    hint.id = id;
    return hint;
  }

  function select(id, labelText, entries, value, text, onChange, hintText) {
    const field = element('div', 'sp-field');
    const label = element('label', null, labelText);
    label.htmlFor = id;
    const control = element('select');
    control.id = id;
    control.disabled = busy;
    entries.forEach((entry) => {
      const option = element('option', null, text(entry));
      option.value = entry.id;
      control.append(option);
    });
    control.value = value;
    control.addEventListener('change', () => onChange(control.value));
    field.append(label, control);
    const hint = fieldHint(`${id}-hint`, hintText || '');
    control.setAttribute('aria-describedby', hint.id);
    field.append(hint);
    return { field, control, hint };
  }

  /* ----------------------------------------------------------------------
   * Rendering
   * ---------------------------------------------------------------------- */

  /* The flavor a fresh form starts on: the first one that asks for no GPU,
   * which is the choice the page this replaces made. */
  function defaultProfile() {
    return listOf(catalog.profiles).find((entry) => !entry.resources.gpu.count)
      || listOf(catalog.profiles)[0];
  }

  function selectedImage() {
    return listOf(catalog.images).find((image) => image.id === byId('image').value) || null;
  }

  /* Clear an explicit host a release change made ineligible, and report the
   * nodes that lost one. The page this replaces cleared them silently, which
   * is the one placement change an operator cannot see. `dropped` is reset by
   * the handlers that make the question current again — a new release, or a
   * new host choice — so the notice neither vanishes on an unrelated
   * re-render nor outlives the decision it describes. */
  function reconcileHosts(hosts) {
    const cleared = droppedHosts(nodeHosts, hosts);
    cleared.forEach((index) => { nodeHosts[index] = ''; });
    if (cleared.length) dropped.splice(0, dropped.length, ...cleared.map(nodeName));
  }

  /* A node can only be added when there is a measured flavor to give it. The
   * page this replaces offered the button with an empty flavor catalog, which
   * added a node no option could be selected for. */
  function mayAddNode(disabled) {
    return !disabled && listOf(catalog.profiles).length > 0 && nodeProfiles.length < MAX_NODES;
  }

  function renderNodes() {
    const hosts = eligibleHosts(catalog.hosts, selectedImage());
    reconcileHosts(hosts);

    fill(byId('nodes'), nodeProfiles.map((profile, index) => {
      const group = element('fieldset', 'sp-panel sp-group');
      group.append(element('legend', null, nodeName(index)));
      const fields = element('div', 'sp-fields sp-fields-pair');

      const chosen = () => listOf(catalog.profiles).find((entry) => entry.id === nodeProfiles[index])
        || listOf(catalog.profiles)[0];
      const flavor = select(
        `node-${index}`, COPY.flavorLabel, listOf(catalog.profiles), profile, COPY.flavorText,
        (value) => {
          nodeProfiles[index] = value;
          /* Only this node's own feedback changes, so the list is not rebuilt:
           * rebuilding it would take the focus off the control the operator
           * is using. */
          flavor.hint.textContent = chosen() ? COPY.flavorHint(chosen()) : '';
        },
        chosen() ? COPY.flavorHint(chosen()) : '',
      );
      const placement = select(
        `host-${index}`, COPY.hostLabel, [{ id: '', name: COPY.autoHost }, ...hosts],
        nodeHosts[index] || '', (host) => host.name,
        (value) => {
          nodeHosts[index] = value;
          placement.hint.textContent = value ? COPY.hostExplicit : COPY.hostAuto;
          dropped.splice(0, dropped.length);
          renderPlacement(hosts);
        },
        nodeHosts[index] ? COPY.hostExplicit : COPY.hostAuto,
      );
      fields.append(flavor.field, placement.field);
      group.append(fields);

      if (index >= MIN_NODES) {
        const acts = element('div', 'sp-acts');
        const remove = element('button', 'sp-btn sp-btn-sm', COPY.remove);
        remove.type = 'button';
        remove.disabled = busy;
        remove.setAttribute('aria-label', `${COPY.remove} ${nodeName(index)}`);
        remove.addEventListener('click', () => {
          if (busy) return;
          nodeProfiles.splice(index, 1);
          nodeHosts.splice(index, 1);
          renderNodes();
          renderSubmitNote();
          /* The control that had the focus no longer exists. Hand it to the
           * one that undoes this, rather than to the top of the document. */
          byId('add-node').focus();
        });
        acts.append(remove);
        group.append(acts);
      }
      return group;
    }));

    byId('nodes-note').textContent = COPY.nodesNote(nodeProfiles.length);
    byId('add-node').disabled = !mayAddNode(busy);
    renderPlacement(hosts);
  }

  /* The capacity feedback for the group: only values the catalog returned and
   * the eligibility filter the page already applies. */
  function renderPlacement(hosts) {
    const total = listOf(catalog.hosts).length;
    const notes = [];
    if (catalog.host_error) notes.push(note('warn', catalog.host_error));
    else if (!total) notes.push(note('info', COPY.hostsAdminOnly));
    else if (!hosts.length) notes.push(note('warn', COPY.hostsNoneEligible));
    else notes.push(note('info', COPY.hostsEligible(hosts.length, total)));
    if (dropped.length) notes.push(note('warn', COPY.hostsDropped(dropped.join(', '))));
    fill(byId('placement-feedback'), notes);
  }

  function renderPublication() {
    const state = publicationState(catalog, byId('publication-mode').value);
    const items = state.blockers.length ? state.blockers : null;
    const text = state.status
      ? `${state.note} ${COPY.publicationStatus(state.status)}`
      : state.note;
    fill(byId('publication-readiness'), [
      note(state.tone, text, items ? [COPY.publicationBlockers, ...items] : null),
    ]);
    return state;
  }

  function renderDomains() {
    const template = listOf(catalog.templates).find((entry) => entry.id === byId('template').value);
    const next = suggestDomains({
      name: byId('name').value,
      suffix: template ? template.domain_suffix : '',
      swarm_domain: byId('swarm_domain').value,
      pki_domain: byId('pki_domain').value,
      automatic,
    });
    byId('swarm_domain').value = next.swarm_domain;
    byId('pki_domain').value = next.pki_domain;
    byId('domains').textContent = template ? COPY.zone(template.domain_suffix) : '';
  }

  function renderSubmitNote() {
    byId('submit-note').textContent = COPY.submitNote(nodeProfiles.length);
  }

  function renderRules() {
    fill(byId('rules'), COPY.rules.map((section) => {
      const column = element('div');
      column.append(element('p', 'sp-rules-title', section.title));
      const list = element('ul');
      section.items.forEach((item) => list.append(element('li', null, item)));
      column.append(list);
      return column;
    }));
  }

  /* The enabled state of every control, and the one rule that decides whether
   * the form may be submitted. */
  function controls(disabled) {
    busy = disabled;
    for (const id of ['template', 'name', 'image', 'submit', 'add-node', 'swarm_domain',
      'marketplace-redirects',
      'pki_domain', 'suggest-domains', 'view-template', 'new-template', 'template-name',
      'provider-directory', 'save-template', 'cancel-template', 'publication-mode']) {
      byId(id).disabled = disabled;
    }
    for (const node of byId('nodes').querySelectorAll('select, button')) node.disabled = disabled;
    byId('add-node').disabled = !mayAddNode(disabled);
    byId('new-template').disabled = disabled || !catalog.can_create_template;
    byId('view-template').disabled = disabled || !listOf(catalog.templates).length;
    byId('save-template').disabled = disabled || !catalog.can_create_template
      || pageStatus() === 'stale';
    const publication = renderPublication();
    byId('submit').disabled = !submitGate({
      busy: disabled,
      editorOpen: byId('template-editor').hidden === false,
      pageStatus: pageStatus(),
      templates: listOf(catalog.templates).length,
      images: listOf(catalog.images).length,
      profiles: listOf(catalog.profiles).length,
      mode: byId('publication-mode').value,
      publicationReady: publication.ready,
    });
  }

  /* ----------------------------------------------------------------------
   * Flows — endpoints, bodies and request-ID handling unchanged
   * ---------------------------------------------------------------------- */

  async function poll(id) {
    const operation = await api(API.operation(id));
    const entry = progressEvent(operation, id);
    const added = record(entry);
    if (operation.status === 'DELETED') {
      sessionStorage.removeItem(STORE.creation);
      pending = null;
      byId('name').value = '';
      automatic.swarm_domain = true;
      automatic.pki_domain = true;
      byId('swarm_domain').value = '';
      byId('pki_domain').value = '';
      const cpu = defaultProfile();
      if (cpu) {
        nodeProfiles.splice(0, nodeProfiles.length, cpu.id, cpu.id, cpu.id);
        nodeHosts.splice(0, nodeHosts.length, '', '', '');
      }
      byId('template-editor').hidden = true;
      byId('provider-directory').value = '';
      byId('template-preview').hidden = true;
      byId('template-preview').textContent = '';
      renderNodes();
      renderDomains();
      renderSubmitNote();
      controls(false);
      say(COPY.ready);
    } else if (operation.status === 'SUCCEEDED') {
      sessionStorage.removeItem(STORE.creation);
      pending = null;
      say(outcomeSentence(operation) || entry.lead);
      // Do not immediately permit a second click on the completed form.
    } else if (operation.status === 'REVIEW_REQUIRED') {
      // The stored request ID stays: it is the one to quote, never to replay.
      say(outcomeSentence(operation) || entry.lead, true);
    } else {
      if (added) say(entry.lead);
      setTimeout(() => poll(id).catch((error) => {
        record(logger().event({ tone: 'bad', lead: error.message, body: COPY.logPollFailed }));
        say(error.message, true);
      }), POLL_MS);
    }
  }

  async function submit(body) {
    controls(true);
    try {
      await poll((await api(API.clusters, body)).id);
    } catch (error) {
      if (error.requestAccepted === false) {
        sessionStorage.removeItem(STORE.creation);
        pending = null;
        controls(false);
        record(logger().event({ tone: 'bad', lead: error.message, body: COPY.logRejected }));
        say(error.message, true);
      } else {
        record(logger().event({ tone: 'bad', lead: error.message, body: COPY.logUncertain }));
        say(error.message, true);
      }
    }
  }

  /* The gate as the form stands right now. Read before the confirmation and
   * again after it: the dialog is modal but asynchronous, so the answer
   * arrives in a later turn and nothing may be submitted on the strength of a
   * state that was true when the question was asked. */
  function maySubmit() {
    return submitGate({
      busy,
      editorOpen: byId('template-editor').hidden === false,
      pageStatus: pageStatus(),
      templates: listOf(catalog.templates).length,
      images: listOf(catalog.images).length,
      profiles: listOf(catalog.profiles).length,
      mode: byId('publication-mode').value,
      publicationReady: publicationState(catalog, byId('publication-mode').value).ready,
    });
  }

  /* The deletion of a request ID is never automatic, so the only way a second
   * ID could appear is this page minting one while another view of the same
   * tab holds one. sessionStorage is read fresh here rather than trusted from
   * `pending`, which is the in-memory copy. */
  function storedCreation() {
    try {
      return JSON.parse(sessionStorage.getItem(STORE.creation) || 'null');
    } catch (_) {
      return null;
    }
  }

  async function createCluster() {
    if (byId('template-editor').hidden === false) {
      say(COPY.editorOpen, true);
      return;
    }
    /* A document the shell found stale may not build a write at all, so the
     * question is never asked: the refusal is the answer. */
    if (!requests().writable(byId('status'))) {
      record(logger().event({ tone: 'bad', lead: COPY.logStaleRefused }));
      return;
    }
    if (!maySubmit()) {
      say(COPY.submitBlocked, true);
      return;
    }
    const count = nodeProfiles.length;
    const name = byId('name').value;
    const image = selectedImage();
    const template = listOf(catalog.templates).find((entry) => entry.id === byId('template').value);
    const mode = byId('publication-mode').value;
    const redirects = marketplaceRedirects(byId('marketplace-redirects').value);
    const answer = await requests().ask({
      question: COPY.confirmQuestion(name, count),
      items: [
        COPY.confirmNodes(count),
        COPY.confirmRelease(image ? image.name : '—', image ? image.release : '—'),
        COPY.confirmTemplate(template ? (template.name || template.id) : '—'),
        COPY.confirmSwarm(byId('swarm_domain').value.trim() || COPY.defaultDomain),
        COPY.confirmPki(byId('pki_domain').value.trim() || COPY.defaultDomain),
        COPY.confirmPublication(mode),
        /* An operator confirms which marketplaces the new cloud will trust;
           the list cannot be changed after the cloud is created. */
        ...(redirects.length ? [COPY.confirmMarketplaces(redirects)] : []),
      ],
      lines: [COPY.confirmAdvisory, COPY.confirmRetains],
      confirm: COPY.confirmButton,
      /* The exact string the page this replaces passed to confirm(), for a
       * browser that cannot open a <dialog>. */
      plain: COPY.confirmQuestion(name, count),
    });
    if (!answer) {
      record(logger().event({
        tone: 'wait', lead: COPY.logCancelled, body: COPY.logCancelledBody,
      }));
      return;
    }
    if (!maySubmit()) {
      say(COPY.submitBlocked, true);
      return;
    }
    if (storedCreation()) {
      say(COPY.inFlight, true);
      return;
    }
    pending = creationBody({
      template: byId('template').value,
      name: byId('name').value,
      image: byId('image').value,
      profiles: nodeProfiles,
      hosts: nodeHosts,
      requestId: crypto.randomUUID(),
      publication_mode: byId('publication-mode').value,
      swarm_domain: byId('swarm_domain').value,
      pki_domain: byId('pki_domain').value,
      marketplace_redirects: byId('marketplace-redirects').value,
    });
    /* Stored before the POST, so a reload mid-flight finds the same request
     * ID and follows it instead of creating a second one. */
    sessionStorage.setItem(STORE.creation, JSON.stringify(pending));
    record(logger().event({
      tone: 'wait',
      lead: COPY.logRequested,
      body: COPY.logRequestedBody,
      requestId: pending.request_id,
      dedupe: `creation:requested:${pending.request_id}`,
    }));
    say('');
    await submit(pending);
  }

  async function saveTemplate() {
    if (busy || !catalog.can_create_template) return;
    if (!requests().writable(byId('status'))) return;
    const name = byId('template-name').value.trim();
    const chosen = [...(byId('provider-directory').files || [])];
    if (!templateDraftValid(name, chosen.length)) {
      say(COPY.templateInvalid, true);
      return;
    }
    controls(true);
    let sent = false;
    try {
      const files = await collectFiles(chosen);
      // Never put file contents/credentials into localStorage or sessionStorage.
      sent = true;
      const saved = await api(API.providerTemplates,
        { name, files, request_id: crypto.randomUUID() });
      catalog = await api(API.catalog);
      fillSelect(byId('template'), catalog.templates, (t) => t.name || t.id);
      byId('template').value = saved.id;
      byId('provider-directory').value = '';
      byId('template-editor').hidden = true;
      byId('template-preview').hidden = true;
      byId('template-preview').textContent = '';
      controls(false);
      renderNodes();
      renderDomains();
      say(COPY.templateSaved);
    } catch (error) {
      const refused = !sent || error.requestAccepted === false;
      if (refused) controls(false);
      say(error.message, true);
      if (!refused) {
        record(logger().event({
          tone: 'bad', lead: error.message, body: COPY.templateReview,
        }));
      }
    }
  }

  function fillSelect(control, entries, text) {
    fill(control, listOf(entries).map((entry) => {
      const option = element('option', null, text(entry));
      option.value = entry.id;
      return option;
    }));
  }

  /* ----------------------------------------------------------------------
   * Wiring
   * ---------------------------------------------------------------------- */

  function wire() {
    byId('template').addEventListener('change', () => {
      byId('template-preview').hidden = true;
      byId('template-preview').textContent = '';
      renderDomains();
    });
    byId('new-template').addEventListener('click', () => {
      if (busy) return;
      byId('template-editor').hidden = false;
      byId('submit').disabled = true;
    });
    byId('cancel-template').addEventListener('click', () => {
      if (busy) return;
      byId('template-editor').hidden = true;
      byId('provider-directory').value = '';
      controls(false);
    });
    byId('view-template').addEventListener('click', async () => {
      if (busy || !byId('template').value) return;
      const selected = byId('template').value;
      byId('template-preview').hidden = true;
      byId('template-preview').textContent = '';
      try {
        const result = await api(API.providerTemplate(selected));
        if (selected !== byId('template').value) return;
        byId('template-preview').textContent = Object.entries(result.files)
          .map(([name, text]) => '# ' + name + '\n' + text).join('\n');
        byId('template-preview').hidden = false;
      } catch (error) {
        say(error.message, true);
      }
    });
    byId('save-template').addEventListener('click', saveTemplate);
    byId('name').addEventListener('input', renderDomains);
    byId('publication-mode').addEventListener('change', () => controls(busy));
    for (const id of ['swarm_domain', 'pki_domain']) {
      byId(id).addEventListener('input', () => {
        automatic[id] = false;
        renderDomains();
      });
    }
    byId('suggest-domains').addEventListener('click', () => {
      automatic.swarm_domain = true;
      automatic.pki_domain = true;
      renderDomains();
    });
    byId('add-node').addEventListener('click', () => {
      if (!mayAddNode(busy)) return;
      nodeProfiles.push(nodeProfiles[nodeProfiles.length - 1]);
      nodeHosts.push('');
      renderNodes();
      renderSubmitNote();
      const added = byId(`node-${nodeProfiles.length - 1}`);
      if (added) added.focus();
    });
    byId('image').addEventListener('change', () => {
      /* A new release asks the placement question again, so last answer's
       * notice goes before the new one is computed. */
      dropped.splice(0, dropped.length);
      renderNodes();
    });
    byId('create-form').addEventListener('submit', (event) => {
      event.preventDefault();
      createCluster();
    });
  }

  /* The module's state, as a freshly loaded page has it. The shipped page
   * calls start() once; the unit tests and the review copy call it again
   * against a fresh copy of the form, and a form rebuilt around state the
   * previous run left behind is not the page under review. */
  function reset() {
    catalog = null;
    pending = null;
    busy = true;
    log = [];
    nodeProfiles.length = 0;
    nodeHosts.length = 0;
    dropped.length = 0;
    automatic.swarm_domain = true;
    automatic.pki_domain = true;
  }

  async function start() {
    /* The shell is replacing this document with a fresh copy; it must not
     * spend a request or render a form nobody will see. */
    if (requests() && requests().leaving()) return;
    reset();
    renderRules();
    renderLog();
    wire();
    catalog = await api(API.catalog);
    fillSelect(byId('template'), catalog.templates, (t) => t.name || t.id);
    fillSelect(byId('image'), catalog.images, (i) => `${i.name} (${i.release})`);
    if ((!listOf(catalog.templates).length && !catalog.can_create_template)
      || !listOf(catalog.images).length || !listOf(catalog.profiles).length) {
      controls(false);
      say(COPY.noConfiguration, true);
      return;
    }
    const cpu = defaultProfile();
    nodeProfiles.push(cpu.id, cpu.id, cpu.id);
    renderNodes();
    renderSubmitNote();
    const saved = storedCreation();
    if (saved) {
      pending = saved;
      byId('name').value = pending.name;
      byId('publication-mode').value = pending.publication_mode;
      byId('template').value = pending.template;
      byId('image').value = pending.image;
      nodeProfiles.splice(0, nodeProfiles.length, ...pending.profiles);
      nodeHosts.splice(0, nodeHosts.length,
        ...(pending.hosts || pending.profiles.map(() => '')));
      renderNodes();
      renderSubmitNote();
      for (const id of ['swarm_domain', 'pki_domain']) {
        if (Object.prototype.hasOwnProperty.call(pending, id)) {
          byId(id).value = pending[id];
          automatic[id] = false;
        }
      }
      byId('marketplace-redirects').value = listOf(pending.marketplace_redirects).join('\n');
      record(logger().event({
        tone: 'wait',
        lead: COPY.logResuming,
        body: COPY.logResumingBody,
        requestId: pending.request_id,
        dedupe: `creation:resumed:${pending.request_id}`,
      }));
      // A reload observes an existing request; it must never launch resources.
      controls(true);
      await poll(pending.request_id);
    } else {
      controls(false);
      say(COPY.ready);
    }
    renderDomains();
  }

  /* The page's own entry point: start(), with the one failure it can end in
   * written where the operator is looking. The tests call this, not start(),
   * so the wiring under test is the wiring that ships. */
  function bootstrap() {
    return start().catch((error) => {
      say(COPY.bootFailed(error.message), true);
    });
  }

  const SPCreate = {
    API,
    STORE,
    POLL_MS,
    MIN_NODES,
    MAX_NODES,
    TEMPLATE,
    COPY,
    isDebugRelease,
    eligibleHosts,
    droppedHosts,
    nodeName,
    publicationState,
    submitGate,
    suggestDomains,
    marketplaceRedirects,
    creationBody,
    outcomeSentence,
    progressEvent,
    collectFiles,
    templateDraftValid,
    reset,
    start,
    bootstrap,
  };

  window.SPCreate = SPCreate;

  if (!window.SP_CONSOLE_MANUAL_INIT) bootstrap();
})();
