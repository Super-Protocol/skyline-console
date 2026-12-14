/* SPDX-License-Identifier: Apache-2.0
 *
 * Swarm clusters — the hub page of the Super Protocol console.
 *
 * What this page is for: an operator opens it to find out which cluster
 * needs them. Everything here serves that one question. One status block
 * per cluster answers it (state, the reason for that state, ready N of
 * minimum M); the node strip, the request log and the diagnostics table are
 * the detail behind the answer, in that order of weight.
 *
 * Rules this file keeps, on purpose:
 *
 *   1. It renders only what the server sent. Every status, count, reason,
 *      host and URL on this page is a field of /spvm-api/v1/clusters. The
 *      ordering and the reason sentences are a fixed mapping of those
 *      values — a presentation table, not a second source of truth. A
 *      status this build does not recognise is shown verbatim and sorted
 *      with the clusters that need a human, because an unknown state is
 *      exactly the case where guessing is worst.
 *
 *   2. The API contract is untouched. Same endpoints, same request bodies,
 *      same 5s deletion poll, same sessionStorage request-ID semantics as
 *      the page this replaces: the ID is written before the POST, a stored
 *      request is resumed rather than replaced, and nothing is ever
 *      replayed under a new ID.
 *
 *   3. Writes refuse to run on a stale document. sp-shell.js loads first and
 *      publishes SPConsole.pageStatus; when it says 'stale' the browser is
 *      showing HTML from an earlier console release, so a POST built from
 *      that DOM could mean something other than what the operator read.
 *
 *   4. Every user-facing string is in COPY below. Nothing user-facing is
 *      written inline in the rendering code.
 *
 * The model — status mapping, ordering, the delete gate, the request log —
 * is pure functions over explicit arguments, published on window.SPClusters
 * so SuperProtocol/test can exercise them with no browser and no network.
 */
'use strict';
(() => {
  /* ======================================================================
   * Endpoints and storage keys — unchanged from the page this replaces
   * ====================================================================== */

  const API = {
    clusters: '/spvm-api/v1/clusters?view=summary',
    cluster: (id) => '/spvm-api/v1/clusters/' + encodeURIComponent(id),
    deletions: '/spvm-api/v1/cluster-deletions',
    deletion: (cluster) => '/spvm-api/v1/cluster-deletions/' + encodeURIComponent(cluster),
    ui: (cluster) => '/spvm-api/v1/cluster-ui/' + encodeURIComponent(cluster),
    publicationSettings: '/spvm-api/v1/publication-settings',
    publications: '/spvm-api/v1/cluster-publications',
    publication: (request) => '/spvm-api/v1/cluster-publications/' + encodeURIComponent(request),
  };

  const STORE = {
    deletion: (cluster) => 'spvm.pendingClusterDeletion.' + cluster,
    publication: (cluster) => 'spvm.clusterPublication.' + cluster,
  };

  const POLL_MS = 5000;
  const LOG_LIMIT = 12;

  /* ======================================================================
   * Copy
   * ====================================================================== */

  const COPY = {
    title: 'Swarm clusters',
    lede:
      'State is observed from Nova, compute-host heartbeats and SPVM readiness. '
      + 'It is not application health and not live Swarm quorum.',
    refresh: 'Refresh',
    refreshing: 'Refreshing…',
    create: 'Create cluster',

    filterLabel: 'Filter clusters',
    filterPlaceholder: 'Name, UUID or domain',
    groupLabel: 'Show',
    groups: { all: 'All', attention: 'Needs attention', busy: 'In progress', healthy: 'Healthy' },

    statClusters: 'Clusters',
    statClustersNone: 'none yet',
    statClustersNote: (n) => (n ? `${n} need${n === 1 ? 's' : ''} attention` : 'all settled'),
    statNotReady: 'Nodes not ready',
    statNotReadyNote: (n) => (n ? 'recovery is manual' : 'none reported'),
    statPublished: 'Public UIs ready',
    statPublishedNote: (n) => (n ? `${n} in progress` : 'none in progress'),

    countShown: (shown, total) => `${shown} of ${total} shown.`,
    countNone: 'No clusters match this filter.',

    blockReadiness: 'Readiness',
    blockReadinessMinimum: (minimum) => `of minimum ${minimum}`,
    blockReadinessNodes: (count, expected) =>
      `${count} Nova instance${count === 1 ? '' : 's'} · requested ${expected}`,
    blockReadinessTrack: (ready, failed, pending) => {
      const parts = [`${ready} ready`];
      if (failed) parts.push(`${failed} not ready`);
      if (pending) parts.push(`${pending} still expected`);
      return parts.join(', ');
    },
    blockPublicUi: 'Public UI',
    blockDiscovery: 'Knot discovery',
    blockState: 'State',

    uuidLabel: 'cluster UUID',
    requestIdLabel: 'request ID',
    measurementLabelShort: 'measurement',
    copy: 'copy',
    copyLabel: 'Copy',
    copied: (what) => `Copied the ${what}.`,
    copyFailed: 'Copying is unavailable in this browser; select the value instead.',

    addNode: 'Add node',
    addNodeBlocked: 'Node addition blocked — see diagnostics below.',
    addNodeUnavailable: 'Node addition unavailable — enrollment and readiness are required.',
    publish: 'Publish UI',
    publishChecking: 'Checking the existing request…',
    deleteOpen: 'Delete…',

    openUi: (host) => `Open Swarm UI · ${host}`,

    nodesLabel: 'Nodes',
    nodeNoHost: 'host not reported',
    nodeUnknownHost: 'UNKNOWN',

    diagnostics: 'Diagnostics, request log and nodes',
    detailsLoading: 'Loading cluster details…',
    detailsUnavailable: 'Cluster details could not be loaded.',
    detailsTimeout: 'Cluster details timed out. Retry to check this cluster.',
    listTimeout: 'The cluster list timed out. Retry to reload it.',
    signIn: 'Sign in to Skyline and retry.',
    publicationInDetails: 'See cluster details',
    logTitle: 'Request log',
    logEmpty: 'No request has been made from this browser for this cluster.',
    logNote: 'Times are when this browser observed the phase, not server timestamps.',
    logRequest: 'Request ',

    diagReadiness: (ready) =>
      `${ready} node${ready === 1 ? ' reports' : 's report'} SPVM readiness.`,
    diagPublicUi: (state) => `Public UI: ${state} — last publication observation, not a live HTTP check.`,
    diagContacts: 'Join contacts',
    diagContactsNote:
      'Verified Nova and Neutron candidates. This is not a guest service health check.',
    diagBlockers: 'Blockers',
    diagNoContacts: 'No verified contacts available.',
    diagPrecheck: (value) => `Add-node precheck: ${value}`,
    diagCheckUi: 'Check public UI over HTTPS',
    diagCheckingUi: 'Checking HTTPS…',
    diagUiUnavailable: 'UI check unavailable; verify enrollment and history.',
    diagUiResult: (state, at, note) => `Public UI: ${state} · ${at}${note ? '. ' + note : ''}`,

    tableCaption: 'Nodes, hosts and attestation',
    tableColumns: ['Instance', 'Role', 'Compute host', 'Nova status', 'SPVM readiness'],
    tableEmpty: 'This cluster has no Nova instances and no verified historical nodes.',
    measurement: 'Measurement and signature',
    measurementLabel: 'Measurement:',
    signature: (status, type) => `Signature: ${status} · Type: ${type}`,
    signatureStatus: {
      ABSENT: 'Absent',
      PRESENT: 'Present',
      UNAVAILABLE: 'Check unavailable',
      NOT_REQUIRED_DEBUG: 'Not required (debug)',
      UNKNOWN: 'Not checked yet',
    },
    untrustedDebug: 'Untrusted debug · no confidential-hardware attestation',
    measureYourself: 'Check it yourself from a compute host: ',

    loading: 'Loading clusters…',
    emptyTitle: 'No Swarm clusters in this project',
    emptyBody:
      'Nothing managed by SPVM was found in the project you are signed in to. '
      + 'If you expected a cluster here, check the project selector in Skyline first.',
    errorTitle: 'Clusters could not be loaded',
    retry: 'Retry',

    staleRefused:
      'This page is out of date, so no request was sent. Reload bypassing the cache '
      + '(Ctrl+Shift+R, or Shift+Cmd+R on macOS) and try again.',

    deleteTitle: (name) => `Delete ${name}?`,
    deleteLead: 'This is permanent. It is not Stop or Pause, and there is no undo.',
    deleteConsequences: [
      ['All cluster VMs and their encrypted data', ' are destroyed.'],
      ['Ingress routes', ' for the public UI are removed.'],
      ['DNS records are not removed', ' — delete them with your DNS administrator.'],
      ['Shared networks, templates, images and flavors', ' are preserved.'],
    ],
    deleteConfirmLabel: 'Type the cluster name to confirm',
    deleteConfirmHint: (name) => `Exactly: ${name}`,
    deletePolicy: 'A root-approved retirement policy exists for this cluster.',
    deleteCancel: 'Cancel',
    deleteGo: 'Delete permanently',
    deleteCancelled: 'Deletion cancelled. No request was sent.',
    deleteUnavailable: 'Deletion unavailable',
    deleteStatusUnavailable: 'Deletion status unavailable',
    deleteKeepId: 'Reload to inspect this same request; never submit a different request ID.',
    deleteSucceeded:
      'Cluster VMs and ingress routes were removed. DNS records were not deleted — remove them '
      + 'separately. Shared networks, templates, images and flavors were preserved.',
    deletePermitReview:
      'Deletion authorization could not be verified. No cleanup was started. Ask the operator '
      + 'to review this same request.',
    deleteCleanupReview:
      'Cleanup paused. Remaining resources and journals are retained for operator review. '
      + 'There is no automatic retry.',
    deleteWaitingApproval: 'Waiting for operator authorization checks. No resources have been deleted.',
    deleteRequested: 'Deletion requested.',

    publishConfirmNew:
      'Publish this cluster UI through the approved ingress? No VM will be restarted or '
      + 'recreated, and the original creation history is preserved.',
    publishConfirmExisting:
      'Publish this existing cluster UI after validating its retained birth and cloud '
      + 'authority? No VM will be restarted or recreated, and the original creation history '
      + 'is preserved.',
    publishRequested: 'Publication requested. Refresh clusters to inspect progress.',
    publishRefused: 'Publication refused',
    publishSettingsUnavailable: 'Publication settings unavailable',
    publishInspectFailed: 'Unable to inspect the existing publication request',
    publishNoReplay: 'There is no automatic replay. Keep this request ID.',
    publishReviewBefore: 'Refresh and review before making another request.',

    rules: [
      {
        title: 'What ACTIVE means',
        items: [
          'At least the minimum nodes are Nova ACTIVE and SPVM READY.',
          'Not an application check and not a live Swarm quorum check.',
          'Statuses reflect Nova state, compute-host heartbeats and SPVM readiness.',
        ],
      },
      {
        title: 'Recovery',
        items: [
          'Always manual. No VM is automatically restarted, replaced or deleted.',
          'Failed additions and surplus-node failures are listed separately and do not '
            + 'degrade a cluster that keeps its minimum.',
          'Current-project instances and verified missing historical nodes are shown.',
        ],
      },
      {
        title: 'Deletion and node addition',
        items: [
          'Deletion is permanent and needs the exact cluster name plus a root-approved '
            + 'retirement policy.',
          'DNS records are never removed by OpenStack.',
          'Adding a web node also requires cluster enrollment and publisher permission.',
        ],
      },
    ],
  };

  /* ======================================================================
   * Status model
   * ======================================================================
   *
   * One table, keyed by the server's `status`. `rank` is only a tie-break
   * inside a group; the group is what decides the order on the page.
   *
   *   group 'attention'  the state itself needs a human
   *   group 'busy'       the cloud is working on it; nothing to do yet
   *   group 'healthy'    settled
   *
   * `tone` picks the badge and the card's state rail, nothing else.
   */

  const STATES = {
    ACTIVE: {
      group: 'healthy',
      tone: 'ok',
      reason: 'The minimum number of nodes is ready.',
    },
    BUILD: {
      group: 'busy',
      tone: 'busy',
      reason: 'Cluster creation is in progress. Wait for it to finish.',
    },
    SEED_READY: {
      group: 'busy',
      tone: 'busy',
      reason: 'The first node is ready; the remaining nodes are still joining.',
    },
    WAITING_SIGNATURE: {
      group: 'busy',
      tone: 'busy',
      reason: 'Waiting for a launch signature. Nothing has failed yet.',
    },
    WAITING_CA: {
      group: 'busy',
      tone: 'busy',
      reason: 'Waiting for the cluster CA. Nothing has failed yet.',
    },
    REGISTRY_UNAVAILABLE: {
      group: 'busy',
      tone: 'busy',
      reason: 'The release registry is unavailable, so creation cannot continue yet.',
    },
    DELETING: {
      group: 'busy',
      tone: 'busy',
      reason: 'Deletion is running. No VM is restarted or replaced.',
    },
    DEGRADED: {
      group: 'attention',
      tone: 'bad',
      reason: 'Fewer nodes are ready than the minimum. Recovery is manual.',
    },
    DELETED: {
      group: 'attention',
      tone: 'warn',
      reason: 'Deletion finished, but Nova records still exist. Operator review is required.',
    },
    DELETE_REVIEW_REQUIRED: {
      group: 'attention',
      tone: 'warn',
      reason: 'Deletion needs operator review. There is no automatic retry.',
    },
  };

  const UNKNOWN_STATE = {
    group: 'attention',
    tone: 'unknown',
    reason:
      'This build does not recognise that status, so it is shown exactly as the API '
      + 'reported it and listed with the clusters that need a human.',
  };

  /* Reasons a cluster whose state is otherwise fine still needs a human.
   * Each entry is a server field; the first one that holds is the reason
   * shown, so the order here is the order of severity. */
  const CONCERNS = [
    {
      key: 'node-issue',
      holds: (cluster) => nodesOf(cluster).some((node) => node.issue),
      lead: 'A node needs attention; recovery is manual.',
      body:
        'Nothing is restarted, replaced or deleted automatically. Inspect the failed node '
        + 'and its host, then add a replacement node when you are ready.',
      tone: 'warn',
    },
    {
      key: 'addition-blocked',
      holds: (cluster) => blockersOf(cluster).length > 0,
      lead: 'Node addition is blocked.',
      body: 'The read-only precheck refused. The blockers are listed in the diagnostics below.',
      tone: 'warn',
    },
    {
      key: 'host-health',
      holds: (cluster) => Boolean(cluster.host_health_warning),
      lead: 'Compute host availability is unverified.',
      body: null,
      tone: 'warn',
    },
    {
      key: 'history',
      holds: (cluster) => Boolean(cluster.history_warning),
      lead: 'Node history is unverified.',
      body: null,
      tone: 'warn',
    },
    {
      key: 'metadata',
      holds: (cluster) => cluster.metadata_warning === true,
      lead: 'Some display metadata is inconsistent.',
      body: 'Resource and launch authority are unchanged; only what is shown here may be wrong.',
      tone: 'warn',
    },
  ];

  /* The group order on the page: the cluster that needs a human first, the
   * cluster nothing can be done about last. */
  const GROUP_ORDER = ['attention', 'busy', 'healthy'];

  const number = (value) => (Number.isFinite(value) ? String(value) : '—');
  const nodesOf = (cluster) => (Array.isArray(cluster && cluster.nodes) ? cluster.nodes : []);
  const blockersOf = (cluster) => {
    const list = cluster && cluster.diagnostics && cluster.diagnostics.blockers;
    return Array.isArray(list) ? list : [];
  };

  /* The whole status answer for one cluster, in one object.
   *
   *   label      the state word, verbatim from the server
   *   known      false when this build has no row for that word
   *   group      'attention' | 'busy' | 'healthy' — decides the order
   *   tone       badge and card rail
   *   reason     why the cluster is in that state
   *   concern    the first unmet server condition that needs a human, or null
   *   rank       sort key: 0 broken, 1 fine-but-needs-a-human, 2 busy, 3 settled
   */
  function clusterState(cluster) {
    const label = typeof (cluster && cluster.status) === 'string' && cluster.status
      ? cluster.status
      : '—';
    const known = Object.prototype.hasOwnProperty.call(STATES, label);
    const row = known ? STATES[label] : UNKNOWN_STATE;
    const concern = row.group === 'attention'
      ? null
      : CONCERNS.find((entry) => entry.holds(cluster || {})) || null;
    const group = row.group === 'attention' || concern ? 'attention' : row.group;
    let rank;
    if (row.group === 'attention') rank = 0;
    else if (concern) rank = 1;
    else rank = row.group === 'busy' ? 2 : 3;
    return { label, known, group, tone: row.tone, reason: row.reason, concern, rank };
  }

  /* Order: by rank, then by name, then by id. Name and id make the order
   * total, so two refreshes of the same data never reshuffle the list under
   * the operator's pointer. Returns a new array. */
  function orderClusters(list) {
    return (Array.isArray(list) ? list.slice() : []).sort((left, right) => {
      const difference = clusterState(left).rank - clusterState(right).rank;
      if (difference) return difference;
      const byName = String(left.name || '').localeCompare(String(right.name || ''));
      return byName || String(left.id || '').localeCompare(String(right.id || ''));
    });
  }

  /* Free-text filter over the three identifiers an operator actually has in
   * hand: the name, the UUID and the published domain. */
  function matches(cluster, query) {
    const needle = String(query || '').trim().toLowerCase();
    if (!needle) return true;
    return [cluster.name, cluster.id, cluster.domain, cluster.url]
      .some((value) => typeof value === 'string' && value.toLowerCase().includes(needle));
  }

  function inGroup(cluster, group) {
    return !group || group === 'all' || clusterState(cluster).group === group;
  }

  /* The page summary. Every number is a sum of server fields. */
  function summary(list) {
    const clusters = Array.isArray(list) ? list : [];
    const publication = (cluster) => (cluster.publication && cluster.publication.phase) || null;
    return {
      total: clusters.length,
      attention: clusters.filter((cluster) => clusterState(cluster).group === 'attention').length,
      notReady: clusters.reduce(
        (sum, cluster) => sum + (Number.isFinite(cluster.not_ready_nodes) ? cluster.not_ready_nodes : 0),
        0,
      ),
      published: clusters.filter((cluster) => publication(cluster) === 'UI_READY').length,
      publishing: clusters.filter((cluster) => {
        const phase = publication(cluster);
        return Boolean(phase) && phase !== 'UI_READY' && phase !== 'NOT_REQUESTED';
      }).length,
    };
  }

  /* One track segment per node the cluster is supposed to have, so "2 of 3"
   * is a shape as well as a sentence. Ready nodes first, then the nodes that
   * reported a problem, then the slots the server still expects. */
  function readinessTrack(cluster) {
    const nodes = nodesOf(cluster);
    const ready = Number.isFinite(cluster.ready_nodes) ? Math.max(0, cluster.ready_nodes) : 0;
    const failed = nodes.filter((node) => node.issue || node.status === 'MISSING'
      || node.status === 'ERROR').length;
    const expected = Math.max(
      Number.isFinite(cluster.minimum_ready_nodes) ? cluster.minimum_ready_nodes : 0,
      Number.isFinite(cluster.expected) ? cluster.expected : 0,
      nodes.length,
      ready + failed,
    );
    const pending = Math.max(0, expected - ready - failed);
    const segments = [];
    for (let index = 0; index < ready; index += 1) segments.push('on');
    for (let index = 0; index < failed; index += 1) segments.push('bad');
    for (let index = 0; index < pending; index += 1) segments.push('pend');
    return { segments, ready, failed, pending };
  }

  /* ======================================================================
   * Publication and discovery — fixed maps of the server's phase values
   * ====================================================================== */

  const PUBLICATION_PHASES = {
    NOT_REQUESTED: 'Not requested',
    WAITING_PUBLICATION: 'Queued for publication',
    INSTANCES_READY: 'Instances ready; publication not started',
    WAITING_DNS: 'Waiting for DNS',
    PUBLISHING: 'Applying ingress routes',
    WAITING_GATEWAY: 'Waiting for a reachable gateway',
    VERIFYING_HTTPS: 'Verifying HTTPS',
    UI_READY: 'Ready',
    PUBLICATION_REVIEW_REQUIRED: 'Publication needs operator review',
  };

  const DISCOVERY_REASONS = {
    KNOT_UNAVAILABLE: 'Waiting for internal Knot DNS',
    KNOT_ANSWERS_DIVERGE: 'Waiting for Knot answers to agree',
    KNOT_ANSWER_REJECTED: 'A Knot answer was rejected',
    GATEWAYS_UNAVAILABLE: 'No discovered OpenResty is reachable',
    PKI_UNAVAILABLE: 'Original cluster CA endpoint is unavailable',
    INGRESS_APPLY_REVIEW_REQUIRED: 'Ingress application requires operator review',
    DISCOVERY_UNAVAILABLE: 'Discovery observation is unavailable or stale',
  };

  /* The Public UI block. `phase` is kept verbatim as the value; the sentence
   * underneath is this build's explanation of it. */
  const publicationLabel = (phase) =>
    (Object.prototype.hasOwnProperty.call(PUBLICATION_PHASES, phase)
      ? PUBLICATION_PHASES[phase]
      : phase);

  function publicationState(cluster) {
    const publication = cluster && cluster.publication;
    if (!publication) return { phase: null, label: 'Not observed', note: null, tone: 'mute' };
    const phase = publication.phase || publication.status || 'NOT_REQUESTED';
    const known = Object.prototype.hasOwnProperty.call(PUBLICATION_PHASES, phase);
    return {
      phase,
      label: publicationLabel(phase),
      note: known ? null : 'Phase reported by the API but not recognised by this build.',
      tone: phase === 'UI_READY' ? 'ok' : phase === 'NOT_REQUESTED' ? 'mute' : 'busy',
    };
  }

  /* Discovery is only meaningful once publication has been asked for — the
   * same gate the page this replaces used. */
  function discoveryState(cluster) {
    const discovery = cluster && cluster.discovery;
    const publication = cluster && cluster.publication;
    if (!discovery || !publication || publication.phase === 'NOT_REQUESTED') return null;
    const count = Number.isInteger(discovery.gateway_count) ? discovery.gateway_count : 0;
    const ready = discovery.status === 'READY';
    return {
      status: discovery.status,
      ready,
      label: ready ? `${count} gateway${count === 1 ? '' : 's'}` : discovery.status,
      note: ready
        ? null
        : DISCOVERY_REASONS[discovery.reason] || 'Waiting for a verified update',
      verifiedAt: Number.isFinite(discovery.last_success_at) ? discovery.last_success_at : null,
    };
  }

  /* ======================================================================
   * The delete gate
   * ======================================================================
   *
   * The destructive button is enabled only when all four hold. Separated
   * from the DOM so the rule is one readable boolean and a test can state
   * every combination that must refuse.
   */
  function deleteGate(state) {
    const settings = state || {};
    if (settings.pageStatus === 'stale') return false;
    if (settings.inFlight === true) return false;
    if (settings.policy !== true) return false;
    const name = typeof settings.name === 'string' ? settings.name : '';
    if (!name) return false;
    return typeof settings.typed === 'string' && settings.typed === name;
  }

  /* Whether the Delete button on a card is pressable.
   *
   * `stored` is a deletion request that is still in sessionStorage: a network
   * error, a 5xx or a REVIEW_REQUIRED leaves it there on purpose, so the
   * operator can resume the *same* request ID instead of inventing a second
   * one. `attempted` is whether THIS page is the one that tried to send it.
   *
   * Both are needed, and the pair is the whole point:
   *
   *   stored && attempted   the page that just failed. Locked — because
   *                         deleteCluster() resumes a stored request without
   *                         reopening the dialog, so one more click here
   *                         would send a destructive request with no
   *                         confirmation in front of it at all.
   *   stored && !attempted  a reload, which is exactly what the failure told
   *                         the operator to do. Enabled — this click is the
   *                         documented resume, and it is the only way back
   *                         to that request ID. Locking here would strand
   *                         the request for the life of the tab, and the
   *                         only escape would be a new tab, which means a
   *                         new ID: the one thing the request-ID rule
   *                         exists to prevent.
   *
   * `attempted` lives in memory, never in storage, so a reload clears it on
   * its own. That is what makes this the base page's behaviour: it disabled
   * the button it had just clicked, and a reload built a fresh enabled one. */
  function deleteButtonDisabled(state) {
    const settings = state || {};
    return settings.inFlight === true
      || settings.pageStatus === 'stale'
      || (Boolean(settings.stored) && settings.attempted === true);
  }

  /* ======================================================================
   * The request log
   * ======================================================================
   *
   * Replaces the page's old grey <p> of sentences joined with "\n". One row
   * per observed phase of a request the operator made, newest first, with
   * the request ID the operator would quote. A 5s poll that keeps reporting
   * the same phase adds nothing, so consecutive rows with the same dedupe
   * key collapse into the first one.
   */
  function appendEvent(log, event) {
    const rows = Array.isArray(log) ? log : [];
    const previous = rows[0];
    if (previous && event.dedupe && previous.dedupe === event.dedupe) return rows;
    return [event, ...rows].slice(0, LOG_LIMIT);
  }

  function event(options) {
    return {
      tone: options.tone || 'ok',
      lead: options.lead,
      body: options.body || null,
      requestId: options.requestId || null,
      at: options.at instanceof Date ? options.at : new Date(),
      dedupe: options.dedupe || null,
    };
  }

  /* The deletion phase, as a log row. Both server fields are kept verbatim
   * in the lead; the sentence under it is this build's explanation. */
  function deletionEvent(value, requestId, at) {
    const status = (value && value.status) || '—';
    const phase = (value && value.phase) || '—';
    const bodies = {
      SUCCEEDED: COPY.deleteSucceeded,
      PERMIT_REVIEW_REQUIRED: COPY.deletePermitReview,
      CLEANUP_REVIEW_REQUIRED: COPY.deleteCleanupReview,
      UNTRUSTED_RETIREMENT_REPORT: COPY.deleteCleanupReview,
      WAITING_OPERATOR_APPROVAL: COPY.deleteWaitingApproval,
    };
    const tone = status === 'SUCCEEDED'
      ? 'ok'
      : status === 'REVIEW_REQUIRED' ? 'bad' : 'wait';
    return event({
      tone,
      lead: `Deletion ${status} · ${phase}`,
      body: bodies[phase] || bodies[status] || null,
      requestId,
      at,
      dedupe: `deletion:${status}:${phase}`,
    });
  }

  /* ======================================================================
   * Everything below touches the DOM
   * ====================================================================== */

  const byId = (id) => document.getElementById(id);

  let clusters = [];
  let group = 'all';
  let phase = 'loading';
  let failure = null;
  const logs = new Map();
  const clusterDetails = new Map();
  const deleting = new Set();
  const polling = new Set();
  /* Clusters this page has tried to send a deletion for. Page-lifetime and
   * deliberately not persisted: a reload must forget it, so the stored
   * request becomes resumable again. See deleteButtonDisabled(). */
  const attempted = new Set();
  /* Which clusters have their detail disclosure open. The list re-renders on
   * every refresh and on every 5s deletion poll, so without this the panel
   * would shut under the operator's pointer; and because the request log
   * lives inside it, a refused request would land somewhere nobody is
   * looking. Recording an event therefore opens the panel that holds it. */
  const expanded = new Set();

  const hasDetails = (cluster) => Object.prototype.hasOwnProperty.call(cluster, 'diagnostics');

  async function getClusterData(url, unavailable, timeout) {
    const response = await fetch(url, { credentials: 'same-origin', cache: 'no-store' });
    if (response.status === 401) throw new Error(COPY.signIn);
    if (response.status === 504) throw new Error(timeout);
    let value;
    try {
      value = await response.json();
    } catch (error) {
      throw new Error(unavailable);
    }
    if (!response.ok || !value) throw new Error(value?.error || unavailable);
    return value;
  }

  function resumeDeletion(cluster) {
    if (!cluster.deletion) return;
    if (cluster.deletion.status === 'SUCCEEDED') sessionStorage.removeItem(STORE.deletion(cluster.id));
    const requestId = (storedDeletion(cluster.id) || {}).request_id || null;
    logs.set(cluster.id, appendEvent(logOf(cluster.id), deletionEvent(cluster.deletion, requestId)));
    if (['QUEUED', 'RUNNING'].includes(cluster.deletion.status)) {
      deletionProgress(cluster.id, requestId).catch((error) => {
        record(cluster.id, event({ tone: 'bad', lead: error.message, requestId }));
      });
    }
  }

  async function loadClusterDetails(cluster, retry = false) {
    const existing = clusterDetails.get(cluster.id);
    if (hasDetails(cluster) || (existing && !(retry && existing.error))) return;
    const entry = {};
    clusterDetails.set(cluster.id, entry);
    const rerender = () => {
      const current = byId('sp-cluster-' + cluster.id);
      if (!current) return;
      const restoreFocus = current.contains(document.activeElement);
      const next = renderCard(cluster);
      current.replaceWith(next);
      if (restoreFocus) next.querySelector('summary').focus();
    };
    if (retry) rerender();
    try {
      const value = await getClusterData(API.cluster(cluster.id), COPY.detailsUnavailable, COPY.detailsTimeout);
      if (clusterDetails.get(cluster.id) !== entry) return;
      if (value.cluster?.id !== cluster.id || !hasDetails(value.cluster)) {
        throw new Error(COPY.detailsUnavailable);
      }
      entry.cluster = value.cluster;
      resumeDeletion(value.cluster);
    } catch (error) {
      if (clusterDetails.get(cluster.id) !== entry) return;
      entry.error = error.message || COPY.detailsUnavailable;
    }
    rerender();
  }

  const pageStatus = () => (window.SPConsole ? window.SPConsole.pageStatus : null);

  /* The deletion request this browser has already made for a cluster, or null.
   * Unparsable storage counts as none rather than throwing in a render. */
  function storedDeletion(cluster) {
    try {
      return JSON.parse(sessionStorage.getItem(STORE.deletion(cluster)) || 'null');
    } catch (_) {
      return null;
    }
  }
  const logOf = (cluster) => logs.get(cluster) || [];
  const record = (cluster, entry) => {
    logs.set(cluster, appendEvent(logOf(cluster), entry));
    expanded.add(cluster);
    render();
  };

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

  function link(text, href, external) {
    const node = element('a', null, text);
    node.href = href;
    if (external) {
      node.target = '_blank';
      node.rel = 'noopener noreferrer';
    }
    return node;
  }

  function button(text, className, onClick) {
    const node = element('button', className, text);
    node.type = 'button';
    if (onClick) node.addEventListener('click', onClick);
    return node;
  }

  function keyValue(label, value, sub) {
    const block = element('div', 'sp-block');
    block.append(element('div', 'sp-k', label));
    const node = element('div', 'sp-v');
    if (typeof value === 'string') node.textContent = value;
    else if (value) node.append(value);
    block.append(node);
    if (sub) block.append(element('div', 'sp-sub', sub));
    return block;
  }

  /* Only a DNS-only HTTPS origin is ever turned into a link — the same
   * defence in depth the page this replaces applied to cluster.url. */
  function safeClusterUrl(value) {
    if (typeof value !== 'string' || !value) return null;
    let url;
    try {
      url = new URL(value);
    } catch (_) {
      return null;
    }
    const safe = url.protocol === 'https:' && !url.username && !url.password && !url.port
      && url.pathname === '/' && !url.search && !url.hash && /^[a-z0-9.-]+$/.test(url.hostname);
    return safe ? url : null;
  }

  function measurementEndpoint(ip) {
    if (typeof ip !== 'string' || !/^\d+\.\d+\.\d+\.\d+$/.test(ip)) return null;
    const parts = ip.split('.').map(Number);
    if (parts.some((value) => value > 255) || parts.join('.') !== ip
      || !(parts[0] === 10 || (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31)
        || (parts[0] === 192 && parts[1] === 168))) return null;
    return `http://${ip}:9180/api/v1/getMeasure`;
  }

  /* ----------------------------------------------------------------------
   * The delete dialog
   * ---------------------------------------------------------------------- */

  /* Open the dialog for one cluster and resolve with the typed name, or with
   * null when the operator cancelled — Escape included. Resolving null is
   * the only exit that does not send a request, and the caller treats it as
   * exactly that: no fetch, no stored request ID, nothing. */
  function confirmDeletion(cluster) {
    const dialog = byId('delete-dialog');
    const form = byId('delete-form');
    const input = byId('delete-confirm');
    const policy = byId('delete-policy');
    const go = byId('delete-go');
    if (!dialog || !form || !input || !policy || !go || !dialog.showModal) return Promise.resolve(null);

    const name = byId('delete-name');
    const hint = byId('delete-hint');
    if (name) name.textContent = cluster.name;
    if (hint) hint.textContent = COPY.deleteConfirmHint(cluster.name);
    input.value = '';
    policy.checked = false;

    const gate = () => deleteGate({
      typed: input.value,
      name: cluster.name,
      policy: policy.checked,
      pageStatus: pageStatus(),
      inFlight: deleting.has(cluster.id),
    });
    const sync = () => {
      go.disabled = !gate();
    };
    sync();

    return new Promise((resolve) => {
      const done = () => {
        input.removeEventListener('input', sync);
        policy.removeEventListener('change', sync);
        dialog.removeEventListener('close', onClose);
        /* Read the gate once more at the moment of submission rather than
         * trusting the button's disabled state: that is the invariant, and
         * it holds even if something re-enabled the button, or a request for
         * this cluster started while the dialog was open. */
        resolve(dialog.returnValue === 'delete' && gate() ? input.value : null);
      };
      const onClose = () => done();
      input.addEventListener('input', sync);
      policy.addEventListener('change', sync);
      dialog.addEventListener('close', onClose);
      dialog.returnValue = '';
      dialog.showModal();
      input.focus();
    });
  }

  /* ----------------------------------------------------------------------
   * Flows — endpoints, bodies and request-ID handling unchanged
   * ---------------------------------------------------------------------- */

  async function deleteCluster(cluster) {
    if (deleting.has(cluster.id)) return;
    if (pageStatus() === 'stale') {
      record(cluster.id, event({ tone: 'bad', lead: COPY.staleRefused, dedupe: 'stale' }));
      return;
    }
    const key = STORE.deletion(cluster.id);
    let request = storedDeletion(cluster.id);
    if (!request) {
      const typed = await confirmDeletion(cluster);
      if (typed === null) {
        record(cluster.id, event({ tone: 'wait', lead: COPY.deleteCancelled }));
        return;
      }
      request = {
        cluster: cluster.id,
        name: typed,
        request_id: crypto.randomUUID(),
        dns_cleanup: 'external',
      };
      /* Stored before the POST, so a reload mid-flight finds the same
       * request ID and resumes it instead of creating a second one. */
      sessionStorage.setItem(key, JSON.stringify(request));
      record(cluster.id, event({
        tone: 'wait',
        lead: COPY.deleteRequested,
        requestId: request.request_id,
        dedupe: `deletion:requested:${request.request_id}`,
      }));
    }
    deleting.add(cluster.id);
    /* From here this page owns the attempt: whatever the POST does, the
     * button stays shut until a reload. */
    attempted.add(cluster.id);
    render();
    try {
      const response = await fetch(API.deletions, {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(request),
      });
      const value = await response.json();
      if (!response.ok) {
        if (value.request_accepted === false) sessionStorage.removeItem(key);
        throw new Error(value.error || COPY.deleteUnavailable);
      }
      await deletionProgress(cluster.id, request.request_id);
    } catch (error) {
      record(cluster.id, event({
        tone: 'bad',
        lead: error.message,
        body: COPY.deleteKeepId,
        requestId: request.request_id,
      }));
    } finally {
      deleting.delete(cluster.id);
      render();
    }
  }

  async function deletionProgress(cluster, requestId) {
    if (polling.has(cluster)) return;
    polling.add(cluster);
    try {
      const response = await fetch(API.deletion(cluster), {
        credentials: 'same-origin',
        cache: 'no-store',
      });
      const value = await response.json();
      if (!response.ok) throw new Error(value.error || COPY.deleteStatusUnavailable);
      record(cluster, deletionEvent(value, requestId));
      if (value.status === 'SUCCEEDED') {
        sessionStorage.removeItem(STORE.deletion(cluster));
        await refresh();
      } else if (value.status !== 'REVIEW_REQUIRED') {
        setTimeout(() => {
          polling.delete(cluster);
          deletionProgress(cluster, requestId).catch((error) => {
            record(cluster, event({ tone: 'bad', lead: error.message, requestId }));
          });
        }, POLL_MS);
      }
      if (!['QUEUED', 'RUNNING'].includes(value.status)) polling.delete(cluster);
    } catch (error) {
      polling.delete(cluster);
      throw error;
    }
  }

  async function publishCluster(cluster, control) {
    if (pageStatus() === 'stale') {
      record(cluster.id, event({ tone: 'bad', lead: COPY.staleRefused, dedupe: 'stale' }));
      return;
    }
    const key = STORE.publication(cluster.id);
    const stored = sessionStorage.getItem(key);
    if (stored) {
      /* A request already exists: inspect it, never create another. */
      const saved = JSON.parse(stored);
      try {
        const response = await fetch(API.publication(saved.request_id), {
          credentials: 'same-origin',
          cache: 'no-store',
          redirect: 'error',
        });
        const result = await response.json();
        if (!response.ok) throw new Error(COPY.publishInspectFailed);
        const refused = ['REFUSED', 'NOT_FOUND'].includes(result.status);
        if (refused) sessionStorage.removeItem(key);
        record(cluster.id, event({
          tone: refused ? 'bad' : 'wait',
          lead: `${result.phase || result.status}${result.message ? ' · ' + result.message : ''}`,
          body: refused ? COPY.publishReviewBefore : null,
          requestId: saved.request_id,
          dedupe: `publication:${result.phase || result.status}:${saved.request_id}`,
        }));
      } catch (error) {
        record(cluster.id, event({
          tone: 'bad',
          lead: error.message,
          body: COPY.publishNoReplay,
          requestId: saved.request_id,
        }));
      }
      return;
    }
    const prompt = cluster.publication_existing ? COPY.publishConfirmExisting : COPY.publishConfirmNew;
    if (!window.confirm(prompt)) return;
    control.disabled = true;
    let accepted = false;
    try {
      const response = await fetch(API.publicationSettings, {
        credentials: 'same-origin',
        cache: 'no-store',
      });
      const settings = await response.json();
      if (!response.ok) throw new Error(settings.error || COPY.publishSettingsUnavailable);
      const body = {
        cluster: cluster.id,
        generation: settings.generation,
        request_id: crypto.randomUUID(),
        ...(cluster.publication_existing ? { existing: true } : {}),
      };
      sessionStorage.setItem(key, JSON.stringify(body));
      const posted = await fetch(API.publications, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const result = await posted.json();
      if (!posted.ok) {
        if (result.request_accepted === false) sessionStorage.removeItem(key);
        throw new Error(result.error || COPY.publishRefused);
      }
      accepted = true;
      record(cluster.id, event({
        tone: 'wait',
        lead: COPY.publishRequested,
        requestId: result.request_id,
        dedupe: `publication:requested:${result.request_id}`,
      }));
    } catch (error) {
      record(cluster.id, event({
        tone: 'bad',
        lead: error.message,
        body: COPY.publishNoReplay,
      }));
      if (!accepted && !sessionStorage.getItem(key)) control.disabled = false;
    }
  }

  /* ----------------------------------------------------------------------
   * Rendering
   * ---------------------------------------------------------------------- */

  function renderSummary(list) {
    const node = byId('summary');
    if (!node) return;
    const counts = summary(list);
    const tile = (label, value, note, tone) => {
      const stat = element('div', 'sp-stat');
      stat.append(element('div', 'sp-k', label));
      stat.append(element('div', `sp-v${tone ? ' sp-v-' + tone : ''}`, String(value)));
      stat.append(element('div', 'sp-n', note));
      return stat;
    };
    fill(node, [
      tile(COPY.statClusters, counts.total, COPY.statClustersNote(counts.attention),
        counts.attention ? 'warn' : null),
      tile(COPY.statNotReady, counts.notReady, COPY.statNotReadyNote(counts.notReady),
        counts.notReady ? 'warn' : null),
      list.every(hasDetails)
        ? tile(COPY.statPublished, counts.published, COPY.statPublishedNote(counts.publishing),
          counts.published ? 'ok' : null)
        : tile(COPY.statPublished, '—', COPY.publicationInDetails),
    ]);
    node.hidden = false;
  }

  /* An identifier an operator has to read, compare or quote: UUID, request
   * ID, measurement hash. It stays on one line, truncates when the column is
   * narrower than it is, and ships a copy button, so the full value is always
   * one click away without a wrapped string or a scrollbar a keyboard cannot
   * reach. One page-level live region announces every copy, rather than one
   * region per identifier. */
  function renderCopyable(value, label) {
    const host = element('span', 'sp-copyable');
    const text = element('span', 'sp-uuid', value);
    text.title = value;
    const copy = button(COPY.copy, null, async () => {
      const announce = byId('copy-status');
      try {
        await navigator.clipboard.writeText(value);
        if (announce) announce.textContent = COPY.copied(label);
      } catch (_) {
        if (announce) announce.textContent = COPY.copyFailed;
      }
    });
    copy.setAttribute('aria-label', `${COPY.copyLabel} ${label}`);
    host.append(text, copy);
    return host;
  }

  function renderIdentity(cluster) {
    const meta = element('div', 'sp-meta');
    meta.append(renderCopyable(cluster.id, COPY.uuidLabel));
    return meta;
  }

  function renderBlocks(cluster, state) {
    const blocks = element('div', 'sp-blocks');

    const readiness = readinessTrack(cluster);
    const value = element('div', 'sp-v');
    value.append(
      element('b', null, String(readiness.ready)),
      document.createTextNode(' ready '),
      element('span', 'sp-mute', COPY.blockReadinessMinimum(number(cluster.minimum_ready_nodes))),
    );
    const readinessBlock = element('div', 'sp-block');
    readinessBlock.append(element('div', 'sp-k', COPY.blockReadiness), value);
    readinessBlock.append(element('div', 'sp-sub', COPY.blockReadinessNodes(
      Number.isFinite(cluster.instance_count) ? cluster.instance_count : nodesOf(cluster).length,
      number(cluster.expected),
    )));
    const track = element('div', 'sp-track');
    track.setAttribute('role', 'img');
    track.setAttribute('aria-label', COPY.blockReadinessTrack(
      readiness.ready, readiness.failed, readiness.pending,
    ));
    readiness.segments.forEach((tone) => track.append(element('span', `sp-${tone}`)));
    readinessBlock.append(track);
    blocks.append(readinessBlock);

    const publication = publicationState(cluster);
    const url = publication.phase === 'UI_READY' ? safeClusterUrl(cluster.url) : null;
    /* The value is the server's own phase, or the published URL once there
     * is one; this build's explanation of that phase goes underneath. The
     * operator must be able to read the state the API reported, not only our
     * paraphrase of it — the same shape the discovery block uses. */
    const publicationValue = url
      ? link(COPY.openUi(url.hostname), url.href, true)
      : publication.phase || (hasDetails(cluster) ? publication.label : COPY.publicationInDetails);
    if (url) publicationValue.className = 'sp-link-ext';
    const publicationNote = [publication.note, url || !hasDetails(cluster) ? null : publication.label]
      .filter(Boolean).join(' ');
    blocks.append(keyValue(COPY.blockPublicUi, publicationValue, publicationNote || null));

    const discovery = discoveryState(cluster);
    if (discovery) {
      const parts = [];
      if (discovery.note) parts.push(discovery.note);
      if (discovery.verifiedAt) {
        parts.push(`Last verified ${new Date(discovery.verifiedAt * 1000).toLocaleString()}`);
      }
      blocks.append(keyValue(COPY.blockDiscovery, discovery.label, parts.join(' · ') || null));
    } else {
      blocks.append(keyValue(COPY.blockState, state.label, state.reason));
    }
    return blocks;
  }

  function renderConcern(state) {
    if (!state.concern) return null;
    const note = element('p', `sp-note${state.concern.tone === 'bad' ? ' sp-note-bad' : ''}`);
    const glyph = element('span', 'sp-g', '!');
    glyph.setAttribute('aria-hidden', 'true');
    const body = element('span');
    body.append(element('b', null, state.concern.lead));
    if (state.concern.body) body.append(document.createTextNode(' ' + state.concern.body));
    note.append(glyph, body);
    return note;
  }

  /* The state's own reason, shown as a note when the state itself is what
   * needs a human — a DEGRADED cluster should not make the operator read
   * the blocks to find out why. */
  function renderStateNote(state) {
    if (state.group !== 'attention' || state.concern) return null;
    const note = element('p', `sp-note${state.tone === 'bad' ? ' sp-note-bad' : ''}`);
    const glyph = element('span', 'sp-g', '!');
    glyph.setAttribute('aria-hidden', 'true');
    const body = element('span');
    body.append(element('b', null, `${state.label}.`), document.createTextNode(' ' + state.reason));
    note.append(glyph, body);
    return note;
  }

  /* The node strip: one chip per node, the compute host on the second line.
   *
   * The confidential-hardware slot (.sp-cc) is deliberately not filled.
   * /v1/clusters carries no per-node launch mode, and the admin host
   * catalogue describes the host's mode *now*, not the mode a node was
   * launched with — so a marker derived from it would be a guess about the
   * one property an operator would most want to trust. It stays empty until
   * the API reports the field (SUP-1032 follow-up).
   */
  function renderNodes(cluster) {
    const nodes = nodesOf(cluster);
    if (!nodes.length) return null;
    const strip = element('div', 'sp-nodes');
    strip.setAttribute('role', 'list');
    strip.setAttribute('aria-label', COPY.nodesLabel);
    nodes.forEach((node) => {
      const tone = node.issue || node.status === 'MISSING' || node.status === 'ERROR'
        ? 'bad'
        : node.readiness === 'READY' && node.status === 'ACTIVE'
          ? 'ok'
          : node.status === 'ACTIVE' || node.status === 'BUILD' ? 'pend' : 'unknown';
      const chip = element('div', `sp-node${tone === 'ok' ? '' : ' sp-node-' + tone}`);
      chip.setAttribute('role', 'listitem');
      const dot = element('span', 'sp-st');
      dot.setAttribute('aria-hidden', 'true');
      const identity = element('span', 'sp-node-id');
      identity.append(element('span', 'sp-nm', node.name));
      identity.append(element('span', 'sp-hs', [
        node.role,
        node.compute_host || COPY.nodeNoHost,
        node.status,
        node.host_status || COPY.nodeUnknownHost,
      ].filter(Boolean).join(' · ')));
      chip.append(dot, identity);
      strip.append(chip);
    });
    return strip;
  }

  function renderLog(cluster) {
    const rows = logOf(cluster.id);
    const log = element('div', 'sp-log');
    log.append(element('p', 'sp-rules-title', COPY.logTitle));
    if (!rows.length) {
      log.append(element('p', 'sp-log-empty', COPY.logEmpty));
      return log;
    }
    rows.forEach((row) => {
      const line = element('div', `sp-ev${row.tone === 'ok' ? '' : ' sp-ev-' + row.tone}`);
      const mark = element('span', 'sp-m');
      mark.setAttribute('aria-hidden', 'true');
      const text = element('p');
      text.append(element('b', null, row.lead));
      if (row.body) text.append(document.createTextNode(' ' + row.body));
      if (row.requestId) {
        const rid = element('span', 'sp-rid');
        rid.append(
          document.createTextNode(COPY.logRequest),
          renderCopyable(row.requestId, COPY.requestIdLabel),
        );
        text.append(rid);
      }
      const time = element('span', 'sp-t', row.at.toLocaleTimeString());
      line.append(mark, text, time);
      log.append(line);
    });
    log.append(element('p', 'sp-log-empty', COPY.logNote));
    return log;
  }

  function renderNodeTable(cluster) {
    const wrap = element('div', 'sp-table-wrap');
    wrap.tabIndex = 0;
    const table = element('table', 'sp-table');
    const caption = element('caption', null, COPY.tableCaption);
    table.append(caption);
    const head = element('thead');
    const headRow = element('tr');
    COPY.tableColumns.forEach((label) => {
      const cell = element('th', null, label);
      cell.scope = 'col';
      headRow.append(cell);
    });
    head.append(headRow);
    const body = element('tbody');
    const nodes = nodesOf(cluster);
    if (!nodes.length) {
      const row = element('tr');
      const cell = element('td', 'sp-table-empty', COPY.tableEmpty);
      cell.colSpan = COPY.tableColumns.length;
      row.append(cell);
      body.append(row);
    }
    nodes.forEach((node) => {
      const row = element('tr');
      const name = element('td', 'sp-id');
      if (node.id) name.append(link(node.name, '/compute/instance/detail/' + encodeURIComponent(node.id)));
      else name.append(element('span', null, node.name));
      if (node.issue) name.append(element('p', 'sp-err', node.issue));

      const readiness = element('td', null);
      readiness.textContent = node.readiness || '—';
      const signature = node.signature;
      if (signature && signature.trust === 'untrusted-debug') {
        readiness.append(element('p', 'sp-err', COPY.untrustedDebug));
      }
      if (signature && signature.measurement) {
        /* A compact disclosure, not the shared .sp-more: that one is sized
         * for a card edge and would blow a table cell open. */
        const details = element('details', 'sp-detail');
        details.append(element('summary', null, COPY.measurement));
        const panel = element('div', 'sp-detail-body');
        panel.append(element('p', null, COPY.signature(
          COPY.signatureStatus[signature.signature_status] || COPY.signatureStatus.UNKNOWN,
          signature.measurement_type,
        )));
        const hash = element('p', null, COPY.measurementLabel + ' ');
        hash.append(renderCopyable(signature.measurement, COPY.measurementLabelShort));
        panel.append(hash);
        const api = signature.measurement_api;
        if (typeof api === 'string'
          && /^http:\/\/\d+\.\d+\.\d+\.\d+:9180\/api\/v1\/getMeasure$/.test(api)
          && measurementEndpoint(new URL(api).hostname) === api) {
          const hint = element('p', null, COPY.measureYourself);
          hint.append(link(api, api, true));
          panel.append(hint);
        }
        details.append(panel);
        readiness.append(details);
      }

      row.append(
        name,
        element('td', null, node.role),
        element('td', 'sp-id', node.compute_host || COPY.nodeNoHost),
        element('td', null, node.status),
        readiness,
      );
      body.append(row);
    });
    table.append(head, body);
    wrap.append(table);
    wrap.setAttribute('aria-label', COPY.tableCaption);
    wrap.setAttribute('role', 'group');
    return wrap;
  }

  function renderDiagnostics(cluster) {
    const diagnostics = cluster.diagnostics;
    const details = element('details', 'sp-more');
    details.open = expanded.has(cluster.id);
    details.addEventListener('toggle', () => {
      if (!details.isConnected) return;
      if (details.open) {
        expanded.add(cluster.id);
        loadClusterDetails(cluster);
      } else {
        expanded.delete(cluster.id);
      }
    });
    details.append(element('summary', null, COPY.diagnostics));
    if (!hasDetails(cluster)) {
      const error = clusterDetails.get(cluster.id)?.error;
      const message = element('p', 'sp-note sp-note-info', error || COPY.detailsLoading);
      message.setAttribute('role', 'status');
      details.append(message);
      if (error) details.append(button(COPY.retry, 'sp-btn sp-btn-sm',
        () => loadClusterDetails(cluster, true)));
      details.append(renderLog(cluster));
      return details;
    }
    const body = element('div', 'sp-rules');

    if (diagnostics) {
      const column = element('div');
      column.append(element('p', 'sp-rules-title', COPY.blockReadiness));
      column.append(element('p', null, COPY.diagReadiness(diagnostics.vm_ready_nodes)));
      if (diagnostics.public_ui) {
        column.append(element('p', null, COPY.diagPublicUi(diagnostics.public_ui.state)));
      }
      const observation = element('p');
      column.append(button(COPY.diagCheckUi, 'sp-btn sp-btn-sm', async (press) => {
        const control = press.currentTarget;
        control.disabled = true;
        observation.textContent = COPY.diagCheckingUi;
        try {
          const response = await fetch(API.ui(cluster.id), {
            credentials: 'same-origin',
            cache: 'no-store',
            redirect: 'error',
          });
          const value = await response.json();
          if (!response.ok) throw new Error(COPY.diagUiUnavailable);
          observation.textContent = COPY.diagUiResult(
            value.state, value.checked_at, value.reason || value.note,
          );
        } catch (error) {
          observation.textContent = error.message;
        } finally {
          control.disabled = false;
        }
      }), observation);
      body.append(column);

      const contacts = element('div');
      contacts.append(element('p', 'sp-rules-title', COPY.diagContacts));
      contacts.append(element('p', null, COPY.diagContactsNote));
      const list = element('ul');
      const peers = Array.isArray(diagnostics.contacts) ? diagnostics.contacts : [];
      if (!peers.length) list.append(element('li', null, COPY.diagNoContacts));
      peers.forEach((peer) => {
        list.append(element('li', null, `${peer.node_name} · ${peer.role} · ${peer.ip}`));
      });
      contacts.append(list);
      contacts.append(element('p', null, COPY.diagPrecheck(diagnostics.addition_precheck)));
      if (diagnostics.admission_note) contacts.append(element('p', null, diagnostics.admission_note));
      body.append(contacts);

      const blockers = blockersOf(cluster);
      if (blockers.length) {
        const column3 = element('div');
        column3.append(element('p', 'sp-rules-title', COPY.diagBlockers));
        const items = element('ul');
        blockers.forEach((blocker) => {
          items.append(element('li', null, `${blocker.code}: ${blocker.message}`));
        });
        column3.append(items);
        body.append(column3);
      }
    }
    details.append(body);
    details.append(renderLog(cluster));
    details.append(renderNodeTable(cluster));
    return details;
  }

  function renderCard(summary) {
    const cluster = clusterDetails.get(summary.id)?.cluster || summary;
    const state = clusterState(cluster);
    const rail = { ok: '', bad: ' sp-card-bad', warn: ' sp-card-warn', busy: ' sp-card-busy', unknown: ' sp-card-unknown' };
    const card = element('article', `sp-card${rail[state.tone] || ''}`);
    card.id = 'sp-cluster-' + cluster.id;

    const head = element('div', 'sp-card-head');
    const title = element('div', 'sp-card-title');
    const name = element('h2', 'sp-card-name', cluster.name);
    const badgeTone = { ok: 'sp-badge-ok', bad: 'sp-badge-bad', warn: 'sp-badge-warn', busy: 'sp-badge-busy' };
    const badge = element('span', `sp-badge${badgeTone[state.tone] ? ' ' + badgeTone[state.tone] : ''}`);
    badge.append(element('i'), document.createTextNode(state.label));
    badge.querySelector('i').setAttribute('aria-hidden', 'true');
    name.append(badge);
    title.append(name, renderIdentity(cluster));
    head.append(title);

    const acts = element('div', 'sp-card-acts');
    if (cluster.can_add_node) {
      const add = link(COPY.addNode, '/swarm-nodes.html?cluster=' + encodeURIComponent(cluster.id));
      add.className = 'sp-btn sp-btn-sm';
      acts.append(add);
    }
    if (cluster.can_publish) {
      /* Deliberately not given the Delete button's stored-request lock. A
       * publish request that is already stored makes the next click *inspect*
       * it (publishCluster returns after the GET), never post a second one —
       * so a button rebuilt enabled costs a status read, not a write. */
      const publish = button(COPY.publish, 'sp-btn sp-btn-sm', () => publishCluster(cluster, publish));
      acts.append(publish);
    }
    if (cluster.can_delete) {
      const remove = button(COPY.deleteOpen, 'sp-btn sp-btn-sm sp-btn-danger',
        () => deleteCluster(cluster));
      remove.disabled = deleteButtonDisabled({
        inFlight: deleting.has(cluster.id),
        pageStatus: pageStatus(),
        stored: storedDeletion(cluster.id),
        attempted: attempted.has(cluster.id),
      });
      acts.append(remove);
    }
    if (acts.childElementCount) head.append(acts);
    card.append(head);

    card.append(renderBlocks(cluster, state));
    const note = renderStateNote(state) || renderConcern(state);
    if (note) card.append(note);

    if (cluster.can_add_node === false && !(state.concern && state.concern.key === 'addition-blocked')) {
      const why = element('p', 'sp-note sp-note-info');
      const glyph = element('span', 'sp-g', 'i');
      glyph.setAttribute('aria-hidden', 'true');
      why.append(glyph, element('span', null, blockersOf(cluster).length
        ? COPY.addNodeBlocked
        : COPY.addNodeUnavailable));
      card.append(why);
    }
    if (!cluster.can_delete && cluster.deletion_unavailable_reason) {
      const why = element('p', 'sp-note sp-note-info');
      const glyph = element('span', 'sp-g', 'i');
      glyph.setAttribute('aria-hidden', 'true');
      why.append(glyph, element('span', null, cluster.deletion_unavailable_reason));
      card.append(why);
    }

    const nodes = renderNodes(cluster);
    if (nodes) card.append(nodes);
    card.append(renderDiagnostics(cluster));
    return card;
  }

  function renderSkeleton() {
    const list = element('div', 'sp-list');
    for (let index = 0; index < 2; index += 1) {
      const card = element('article', 'sp-card sp-card-unknown');
      const head = element('div', 'sp-card-head');
      const title = element('div', 'sp-card-title');
      title.append(element('div', 'sp-skeleton'));
      title.append(element('div', 'sp-skeleton sp-skeleton-line'));
      head.append(title);
      const blocks = element('div', 'sp-blocks');
      for (let block = 0; block < 3; block += 1) {
        const column = element('div', 'sp-block');
        column.append(element('div', 'sp-skeleton sp-skeleton-line'));
        blocks.append(column);
      }
      card.append(head, blocks);
      list.append(card);
    }
    list.setAttribute('aria-hidden', 'true');
    return list;
  }

  function renderEmpty(title, body, action) {
    const empty = element('div', 'sp-empty');
    empty.append(element('p', 'sp-empty-title', title));
    empty.append(element('p', 'sp-empty-body', body));
    if (action) empty.append(action);
    return empty;
  }

  function render() {
    const host = byId('clusters');
    const status = byId('status');
    if (!host || !status) return;

    const summaryHost = byId('summary');
    if (phase === 'loading') {
      status.textContent = COPY.loading;
      fill(host, [renderSkeleton()]);
      if (summaryHost) summaryHost.hidden = true;
      return;
    }
    if (phase === 'error') {
      status.textContent = COPY.errorTitle;
      if (summaryHost) summaryHost.hidden = true;
      fill(host, [renderEmpty(
        COPY.errorTitle,
        failure,
        button(COPY.retry, 'sp-btn sp-btn-primary', refresh),
      )]);
      return;
    }
    if (!clusters.length) {
      status.textContent = COPY.emptyTitle;
      status.className = 'sp-sr';
      if (summaryHost) summaryHost.hidden = true;
      const create = link(COPY.create, '/swarm-create.html');
      create.className = 'sp-btn sp-btn-primary';
      fill(host, [renderEmpty(COPY.emptyTitle, COPY.emptyBody, create)]);
      return;
    }

    status.className = 'sp-count';
    renderSummary(clusters);
    const search = byId('search');
    const query = search ? search.value : '';
    const visible = orderClusters(clusters)
      .filter((cluster) => inGroup(cluster, group) && matches(cluster, query));
    status.textContent = visible.length
      ? COPY.countShown(visible.length, clusters.length)
      : COPY.countNone;
    fill(host, visible.length
      ? visible.map(renderCard)
      : [renderEmpty(COPY.countNone, COPY.emptyBody)]);
  }

  async function refresh() {
    const control = byId('refresh');
    if (control) control.disabled = true;
    try {
      const result = await getClusterData(API.clusters, COPY.errorTitle, COPY.listTimeout);
      if (!Array.isArray(result.clusters)) throw new Error(COPY.errorTitle);
      clusterDetails.clear();
      clusters = result.clusters;
      phase = 'ready';
      failure = null;
      clusters.forEach((cluster) => {
        if (cluster.deletion && hasDetails(cluster)) expanded.add(cluster.id);
        resumeDeletion(cluster);
      });
      render();
    } catch (error) {
      clusters = [];
      phase = 'error';
      failure = error.message || COPY.errorTitle;
      render();
    } finally {
      if (control) control.disabled = false;
    }
  }

  /* ----------------------------------------------------------------------
   * Static page copy and wiring
   * ---------------------------------------------------------------------- */

  function renderRules() {
    const host = byId('rules');
    if (!host) return;
    fill(host, COPY.rules.map((section) => {
      const column = element('div');
      column.append(element('p', 'sp-rules-title', section.title));
      const list = element('ul');
      section.items.forEach((item) => list.append(element('li', null, item)));
      column.append(list);
      return column;
    }));
  }

  function renderDialogCopy() {
    const list = byId('delete-consequences');
    if (!list) return;
    fill(list, COPY.deleteConsequences.map(([lead, rest]) => {
      const item = element('li');
      item.append(element('b', null, lead), document.createTextNode(rest));
      return item;
    }));
    const text = {
      'delete-lead': COPY.deleteLead,
      'delete-confirm-label': COPY.deleteConfirmLabel,
      'delete-policy-label': COPY.deletePolicy,
      'delete-cancel': COPY.deleteCancel,
      'delete-go': COPY.deleteGo,
    };
    Object.entries(text).forEach(([id, value]) => {
      const node = byId(id);
      if (node) node.textContent = value;
    });
  }

  function init() {
    const search = byId('search');
    if (search) {
      search.placeholder = COPY.filterPlaceholder;
      search.addEventListener('input', render);
    }
    const control = byId('refresh');
    if (control) control.addEventListener('click', refresh);
    const groups = byId('groups');
    if (groups) {
      Object.entries(COPY.groups).forEach(([key, label]) => {
        const node = button(label, null, () => {
          group = key;
          groups.querySelectorAll('button').forEach((other) => {
            other.setAttribute('aria-pressed', String(other === node));
          });
          render();
        });
        node.setAttribute('aria-pressed', String(key === group));
        groups.append(node);
      });
    }
    renderRules();
    renderDialogCopy();
    render();
    return refresh();
  }

  window.SPClusters = {
    API,
    STORE,
    COPY,
    STATES,
    CONCERNS,
    GROUP_ORDER,
    POLL_MS,
    LOG_LIMIT,
    clusterState,
    orderClusters,
    matches,
    inGroup,
    summary,
    readinessTrack,
    publicationState,
    publicationLabel,
    discoveryState,
    deleteGate,
    deleteButtonDisabled,
    storedDeletion,
    appendEvent,
    event,
    deletionEvent,
    safeClusterUrl,
    measurementEndpoint,
    confirmDeletion,
    deleteCluster,
    expanded,
    attempted,
    deletionProgress,
    publishCluster,
    render,
    refresh,
    init,
    /* Test seam: the in-memory request log, keyed by cluster id. */
    logs,
  };

  if (!window.SP_CONSOLE_MANUAL_INIT) {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', () => init(), { once: true });
    } else {
      init();
    }
  }
})();
