// SPDX-License-Identifier: Apache-2.0
// Unit tests for SuperProtocol/assets/swarm-clusters.js.
//
// What is pinned here is what an operator is harmed by if it breaks: the
// order the clusters appear in (the one that needs a human must be first),
// the gate on the destructive dialog, and the request-ID semantics of the
// deletion flow — stored before the POST, resumed rather than replaced, and
// never sent from a page that is out of date.

const PATH = '../assets/swarm-clusters.js';

function load() {
  jest.resetModules();
  window.SP_CONSOLE_MANUAL_INIT = true;
  delete window.SPClusters;
  require(PATH);
  return window.SPClusters;
}

/* The page's DOM, reduced to the nodes the flows touch. jsdom 11 has no
 * <dialog> implementation, so showModal/close are stubbed: the test drives
 * the outcome the browser would produce, and the real dialog behaviour
 * (method="dialog", Escape, the submit button's value) is covered by the
 * Playwright pass on the production build. */
function page() {
  document.documentElement.innerHTML = `
    <head></head>
    <body><div class="sp-shell">
      <header id="sp-shell" data-section="clusters"></header>
      <div class="sp-stats" id="summary" hidden></div>
      <input id="search" type="search">
      <div class="sp-seg" id="groups" role="group"></div>
      <p id="status" role="status"></p>
      <div id="clusters" class="sp-list"></div>
      <div class="sp-rules" id="rules"></div>
      <button id="refresh" type="button"></button>
      <p id="copy-status"></p>
      <dialog class="sp-dialog" id="delete-dialog">
        <form class="sp-dialog-body" id="delete-form" method="dialog">
          <h2 class="sp-dialog-title" id="delete-title">Delete <span id="delete-name"></span>?</h2>
          <p id="delete-lead"></p>
          <ul id="delete-consequences"></ul>
          <label for="delete-confirm" id="delete-confirm-label"></label>
          <input id="delete-confirm" type="text">
          <p class="sp-hint" id="delete-hint"></p>
          <button id="delete-cancel" type="submit" value="cancel"></button>
          <button id="delete-go" type="submit" value="delete" disabled></button>
        </form>
      </dialog>
    </div></body>`;
  const dialog = document.getElementById('delete-dialog');
  dialog.returnValue = '';
  dialog.open = false;
  dialog.showModal = jest.fn(() => {
    dialog.open = true;
  });
  dialog.close = jest.fn((value) => {
    dialog.open = false;
    if (value !== undefined) dialog.returnValue = value;
    dialog.dispatchEvent(new window.Event('close'));
  });
  return dialog;
}

/* Fill the dialog the way an operator would, then press one of its buttons. */
function answerDialog({ typed, press }) {
  const dialog = document.getElementById('delete-dialog');
  const input = document.getElementById('delete-confirm');
  if (typed !== undefined) {
    input.value = typed;
    input.dispatchEvent(new window.Event('input'));
  }
  dialog.close(press);
}

const cluster = (over) => ({
  id: '4f1c9a2e-7b55-4d31-98ac-0e2d6b7f1a44',
  name: 'swarm-staging-02',
  status: 'ACTIVE',
  expected: 3,
  ready_nodes: 3,
  minimum_ready_nodes: 3,
  not_ready_nodes: 0,
  instance_count: 3,
  host_health_warning: null,
  history_warning: null,
  metadata_warning: false,
  url: null,
  publication: null,
  can_publish: false,
  publication_existing: false,
  discovery: null,
  can_add_node: true,
  diagnostics: null,
  can_delete: true,
  deletion: null,
  deletion_unavailable_reason: null,
  nodes: [],
  ...over,
});

let SPClusters;

beforeEach(() => {
  SPClusters = load();
  // Re-required per test, so the page-lifetime sets start empty — which is
  // what a browser reload does to them.
  SPClusters.attempted.clear();
  window.SPConsole = { pageStatus: 'current' };
  window.sessionStorage.clear();
  global.crypto = { randomUUID: () => '11111111-2222-3333-4444-555555555555' };
  window.crypto = global.crypto;
});

afterEach(() => {
  delete global.fetch;
  delete window.fetch;
  jest.useRealTimers();
});

/* ======================================================================
 * The status model and the order it produces
 * ====================================================================== */

describe('status model', () => {
  it('maps every status the API can report, and nothing is left ungrouped', () => {
    Object.keys(SPClusters.STATES).forEach((status) => {
      const state = SPClusters.clusterState(cluster({ status }));
      expect(state.known).toBe(true);
      expect(state.label).toBe(status);
      expect(SPClusters.GROUP_ORDER).toContain(state.group);
      expect(state.reason).toEqual(expect.any(String));
    });
  });

  it('shows an unrecognised status verbatim and puts it with the clusters that need a human', () => {
    const state = SPClusters.clusterState(cluster({ status: 'SOMETHING_NEW' }));
    expect(state.label).toBe('SOMETHING_NEW');
    expect(state.known).toBe(false);
    expect(state.group).toBe('attention');
    expect(state.rank).toBe(0);
  });

  it('keeps a healthy state healthy when no server field asks for a human', () => {
    const state = SPClusters.clusterState(cluster());
    expect(state.group).toBe('healthy');
    expect(state.concern).toBeNull();
  });

  it('moves an ACTIVE cluster with a failed node into the attention group, keeping its badge', () => {
    const state = SPClusters.clusterState(cluster({
      nodes: [{ name: 'n1', status: 'ERROR', issue: 'No SPVM readiness reported.' }],
    }));
    expect(state.label).toBe('ACTIVE');
    expect(state.tone).toBe('ok');
    expect(state.group).toBe('attention');
    expect(state.concern.key).toBe('node-issue');
    expect(state.rank).toBe(1);
  });

  it('reports a blocked precheck, an unverified host, history and metadata, in that severity order', () => {
    const blocked = cluster({
      diagnostics: { blockers: [{ code: 'X', message: 'y' }] },
      host_health_warning: 'unverified',
      history_warning: 'unverified',
      metadata_warning: true,
    });
    expect(SPClusters.clusterState(blocked).concern.key).toBe('addition-blocked');
    expect(SPClusters.clusterState(cluster({ host_health_warning: 'unverified', metadata_warning: true }))
      .concern.key).toBe('host-health');
    expect(SPClusters.clusterState(cluster({ metadata_warning: true })).concern.key).toBe('metadata');
  });

  it('does not let a concern override a state that already needs a human', () => {
    const state = SPClusters.clusterState(cluster({
      status: 'DEGRADED',
      nodes: [{ name: 'n1', status: 'ERROR', issue: 'failed' }],
    }));
    expect(state.rank).toBe(0);
    expect(state.concern).toBeNull();
  });
});

describe('ordering', () => {
  it('lists the clusters that need a human first and the settled ones last', () => {
    const list = [
      cluster({ id: 'a', name: 'alpha-healthy', status: 'ACTIVE' }),
      cluster({ id: 'b', name: 'bravo-building', status: 'BUILD', ready_nodes: 1 }),
      cluster({ id: 'c', name: 'charlie-degraded', status: 'DEGRADED', ready_nodes: 1 }),
      cluster({
        id: 'd',
        name: 'delta-active-with-failed-node',
        status: 'ACTIVE',
        nodes: [{ name: 'n', status: 'ERROR', issue: 'failed' }],
      }),
      cluster({ id: 'e', name: 'echo-unknown', status: 'WHAT_IS_THIS' }),
    ];
    expect(SPClusters.orderClusters(list).map((entry) => entry.id))
      .toEqual(['c', 'e', 'd', 'b', 'a']);
  });

  it('breaks a tie by name and then by id, so a refresh never reshuffles the list', () => {
    const list = [
      cluster({ id: 'z', name: 'same' }),
      cluster({ id: 'a', name: 'same' }),
      cluster({ id: 'm', name: 'earlier' }),
    ];
    const once = SPClusters.orderClusters(list).map((entry) => entry.id);
    const twice = SPClusters.orderClusters(list.slice().reverse()).map((entry) => entry.id);
    expect(once).toEqual(['m', 'a', 'z']);
    expect(twice).toEqual(once);
  });

  it('does not mutate the array it was given', () => {
    const list = [cluster({ id: 'a', status: 'ACTIVE' }), cluster({ id: 'b', status: 'DEGRADED' })];
    SPClusters.orderClusters(list);
    expect(list.map((entry) => entry.id)).toEqual(['a', 'b']);
  });

  it('survives a payload with no clusters array at all', () => {
    expect(SPClusters.orderClusters(undefined)).toEqual([]);
    expect(SPClusters.orderClusters(null)).toEqual([]);
  });
});

describe('filtering and summary', () => {
  it('filters on the three identifiers an operator has in hand', () => {
    const entry = cluster({ url: 'https://staging-02.swarm.example.org/' });
    expect(SPClusters.matches(entry, 'STAGING')).toBe(true);
    expect(SPClusters.matches(entry, '4f1c9a2e')).toBe(true);
    expect(SPClusters.matches(entry, 'example.org')).toBe(true);
    expect(SPClusters.matches(entry, 'nothing')).toBe(false);
    expect(SPClusters.matches(entry, '   ')).toBe(true);
  });

  it('counts only what the server sent', () => {
    const counts = SPClusters.summary([
      cluster({ status: 'ACTIVE', not_ready_nodes: 0, publication: { phase: 'UI_READY' } }),
      cluster({ status: 'DEGRADED', not_ready_nodes: 2, publication: { phase: 'PUBLISHING' } }),
      cluster({ status: 'BUILD', not_ready_nodes: 1, publication: { phase: 'NOT_REQUESTED' } }),
    ]);
    expect(counts).toEqual({
      total: 3, attention: 1, notReady: 3, published: 1, publishing: 1,
    });
  });

  it('ignores a missing not_ready_nodes rather than producing NaN', () => {
    expect(SPClusters.summary([cluster({ not_ready_nodes: undefined })]).notReady).toBe(0);
  });
});

describe('readiness track', () => {
  it('shows one segment per node the server expects', () => {
    const track = SPClusters.readinessTrack(cluster({
      ready_nodes: 2,
      minimum_ready_nodes: 3,
      expected: 3,
      nodes: [
        { name: 'a', status: 'ACTIVE', readiness: 'READY' },
        { name: 'b', status: 'ACTIVE', readiness: 'READY' },
        { name: 'c', status: 'ERROR', issue: 'failed' },
      ],
    }));
    expect(track.segments).toEqual(['on', 'on', 'bad']);
  });

  it('shows the slots the server still expects as pending', () => {
    const track = SPClusters.readinessTrack(cluster({
      ready_nodes: 1, minimum_ready_nodes: 3, expected: 3, nodes: [{ name: 'a', status: 'ACTIVE' }],
    }));
    expect(track).toMatchObject({ ready: 1, failed: 0, pending: 2 });
    expect(track.segments).toEqual(['on', 'pend', 'pend']);
  });

  it('never loses a ready node to a smaller expected count', () => {
    const track = SPClusters.readinessTrack(cluster({
      ready_nodes: 4, minimum_ready_nodes: 3, expected: 3, nodes: [],
    }));
    expect(track.segments.filter((tone) => tone === 'on')).toHaveLength(4);
  });
});

describe('publication and discovery', () => {
  it('explains a known phase and shows an unknown one verbatim', () => {
    expect(SPClusters.publicationState(cluster({ publication: { phase: 'WAITING_DNS' } })))
      .toMatchObject({ phase: 'WAITING_DNS', label: 'Waiting for DNS', note: null });
    const unknown = SPClusters.publicationState(cluster({ publication: { phase: 'NEW_PHASE' } }));
    expect(unknown.label).toBe('NEW_PHASE');
    expect(unknown.note).toEqual(expect.any(String));
  });

  it('hides discovery until a publication has been asked for', () => {
    const discovery = { status: 'READY', gateway_count: 3, reason: null, last_success_at: 1 };
    expect(SPClusters.discoveryState(cluster({ discovery, publication: null }))).toBeNull();
    expect(SPClusters.discoveryState(cluster({
      discovery, publication: { phase: 'NOT_REQUESTED' },
    }))).toBeNull();
    expect(SPClusters.discoveryState(cluster({
      discovery, publication: { phase: 'PUBLISHING' },
    }))).toMatchObject({ ready: true, label: '3 gateways' });
  });

  it('maps every reason the discovery report can carry, including KNOT_ANSWER_REJECTED', () => {
    ['KNOT_UNAVAILABLE', 'KNOT_ANSWERS_DIVERGE', 'KNOT_ANSWER_REJECTED', 'GATEWAYS_UNAVAILABLE',
      'PKI_UNAVAILABLE', 'INGRESS_APPLY_REVIEW_REQUIRED', 'DISCOVERY_UNAVAILABLE',
    ].forEach((reason) => {
      const state = SPClusters.discoveryState(cluster({
        discovery: { status: 'WAITING_KNOT', gateway_count: 0, reason, last_success_at: null },
        publication: { phase: 'PUBLISHING' },
      }));
      expect(state.note).toEqual(expect.any(String));
      expect(state.note).not.toBe('Waiting for a verified update');
    });
  });

  it('only links a DNS-only HTTPS origin', () => {
    expect(SPClusters.safeClusterUrl('https://ui.example.org/')).not.toBeNull();
    ['http://ui.example.org/', 'https://user:pw@ui.example.org/', 'https://ui.example.org:8443/',
      'https://ui.example.org/path', 'https://ui.example.org/?q=1', 'javascript:alert(1)', '', null,
    ].forEach((value) => expect(SPClusters.safeClusterUrl(value)).toBeNull());
  });
});

/* ======================================================================
 * The delete gate
 * ====================================================================== */

describe('delete gate', () => {
  const base = { typed: 'swarm-prod-01', name: 'swarm-prod-01', pageStatus: 'current' };

  it('opens on the exact name', () => {
    expect(SPClusters.deleteGate(base)).toBe(true);
  });

  it('refuses an empty, wrong, differently cased or whitespace-padded name', () => {
    ['', 'swarm-prod-02', 'SWARM-PROD-01', ' swarm-prod-01', 'swarm-prod-01 ']
      .forEach((typed) => expect(SPClusters.deleteGate({ ...base, typed })).toBe(false));
  });

  it('refuses on a stale page, whatever else is filled in', () => {
    expect(SPClusters.deleteGate({ ...base, pageStatus: 'stale' })).toBe(false);
  });

  it('refuses while a request for the same cluster is already in flight', () => {
    expect(SPClusters.deleteGate({ ...base, inFlight: true })).toBe(false);
  });

  it('locks the card button only on the page that tried to send the request', () => {
    const stored = { request_id: 'rid', name: 'swarm-prod-01' };
    // The page that just failed: one more click would resume without a
    // dialog, so it is shut.
    expect(SPClusters.deleteButtonDisabled({ stored, attempted: true })).toBe(true);
    // After a reload: this click IS the documented resume of that same
    // request ID, and the only way back to it.
    expect(SPClusters.deleteButtonDisabled({ stored, attempted: false })).toBe(false);
    expect(SPClusters.deleteButtonDisabled({ stored })).toBe(false);
    // An attempt with nothing left in storage locks nothing.
    expect(SPClusters.deleteButtonDisabled({ stored: null, attempted: true })).toBe(false);
    expect(SPClusters.deleteButtonDisabled({ inFlight: true })).toBe(true);
    expect(SPClusters.deleteButtonDisabled({ pageStatus: 'stale' })).toBe(true);
    expect(SPClusters.deleteButtonDisabled({})).toBe(false);
    expect(SPClusters.deleteButtonDisabled()).toBe(false);
  });

  it('reads a stored request, and treats unparsable storage as none', () => {
    page();
    expect(SPClusters.storedDeletion('c')).toBeNull();
    window.sessionStorage.setItem('spvm.pendingClusterDeletion.c', '{"request_id":"rid"}');
    expect(SPClusters.storedDeletion('c')).toEqual({ request_id: 'rid' });
    window.sessionStorage.setItem('spvm.pendingClusterDeletion.c', 'not json');
    expect(SPClusters.storedDeletion('c')).toBeNull();
  });

  it('refuses when there is no cluster name to match against', () => {
    expect(SPClusters.deleteGate({ ...base, name: '', typed: '' })).toBe(false);
    expect(SPClusters.deleteGate({})).toBe(false);
    expect(SPClusters.deleteGate()).toBe(false);
  });
});

/* ======================================================================
 * The deletion flow
 * ====================================================================== */

describe('deletion flow', () => {
  const target = cluster({ id: 'cluster-1', name: 'swarm-prod-01' });
  const key = 'spvm.pendingClusterDeletion.cluster-1';

  it('sends nothing when the dialog is cancelled', async () => {
    page();
    const fetchMock = jest.fn();
    window.fetch = fetchMock;
    global.fetch = fetchMock;

    const flow = SPClusters.deleteCluster(target);
    answerDialog({ typed: 'swarm-prod-01', press: 'cancel' });
    await flow;

    expect(fetchMock).not.toHaveBeenCalled();
    expect(window.sessionStorage.getItem(key)).toBeNull();
    expect(SPClusters.logs.get('cluster-1')[0].lead).toBe(SPClusters.COPY.deleteCancelled);
  });

  it('sends nothing when the dialog closes with the wrong name typed', async () => {
    page();
    const fetchMock = jest.fn();
    window.fetch = fetchMock;
    global.fetch = fetchMock;

    const flow = SPClusters.deleteCluster(target);
    answerDialog({ typed: 'swarm-prod-02', press: 'delete' });
    await flow;

    expect(fetchMock).not.toHaveBeenCalled();
    expect(window.sessionStorage.getItem(key)).toBeNull();
  });

  it('accepts the exact name alone, stores the request ID and posts the agreed body', async () => {
    page();
    const order = [];
    const fetchMock = jest.fn((url, options) => {
      // What is in sessionStorage at the moment the POST leaves is the point.
      order.push({ url, stored: window.sessionStorage.getItem(key), body: options && options.body });
      return Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
    });
    window.fetch = fetchMock;
    global.fetch = fetchMock;

    const flow = SPClusters.deleteCluster(target);
    const input = document.getElementById('delete-confirm');
    const go = document.getElementById('delete-go');
    expect(go.disabled).toBe(true);
    input.value = 'swarm-prod-01';
    input.dispatchEvent(new window.Event('input'));
    expect(go.disabled).toBe(false);
    answerDialog({ press: 'delete' });
    await flow;

    const post = order.find((call) => call.url === SPClusters.API.deletions);
    expect(post).toBeDefined();
    expect(JSON.parse(post.stored)).toMatchObject({ request_id: '11111111-2222-3333-4444-555555555555' });
    expect(JSON.parse(post.body)).toEqual({
      cluster: 'cluster-1',
      name: 'swarm-prod-01',
      request_id: '11111111-2222-3333-4444-555555555555',
      dns_cleanup: 'external',
    });
  });

  it('resumes a stored request without reopening the dialog and without a new ID', async () => {
    page();
    const stored = {
      cluster: 'cluster-1',
      name: 'swarm-prod-01',
      request_id: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
      dns_cleanup: 'external',
    };
    window.sessionStorage.setItem(key, JSON.stringify(stored));
    const dialog = page();
    window.sessionStorage.setItem(key, JSON.stringify(stored));
    const bodies = [];
    const fetchMock = jest.fn((url, options) => {
      if (options && options.body) bodies.push(JSON.parse(options.body));
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve({ status: 'REVIEW_REQUIRED', phase: 'PERMIT_REVIEW_REQUIRED' }),
      });
    });
    window.fetch = fetchMock;
    global.fetch = fetchMock;

    await SPClusters.deleteCluster(target);

    expect(dialog.showModal).not.toHaveBeenCalled();
    expect(bodies).toEqual([stored]);
    expect(window.sessionStorage.getItem(key)).toBe(JSON.stringify(stored));
  });

  it('refuses to send anything from a page the shell reported stale', async () => {
    const dialog = page();
    window.SPConsole = { pageStatus: 'stale' };
    const fetchMock = jest.fn();
    window.fetch = fetchMock;
    global.fetch = fetchMock;

    await SPClusters.deleteCluster(target);

    expect(dialog.showModal).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(window.sessionStorage.getItem(key)).toBeNull();
    expect(SPClusters.logs.get('cluster-1')[0].lead).toBe(SPClusters.COPY.staleRefused);
  });

  it('drops the stored request only when the server says it was not accepted', async () => {
    page();
    const fetchMock = jest.fn(() => Promise.resolve({
      ok: false,
      json: () => Promise.resolve({ request_accepted: false, error: 'Refused before any change' }),
    }));
    window.fetch = fetchMock;
    global.fetch = fetchMock;

    const flow = SPClusters.deleteCluster(target);
    answerDialog({ typed: 'swarm-prod-01', press: 'delete' });
    await flow;

    expect(window.sessionStorage.getItem(key)).toBeNull();
    expect(SPClusters.logs.get('cluster-1')[0].lead).toBe('Refused before any change');
  });

  it('keeps the stored request when the failure says nothing about acceptance', async () => {
    page();
    const fetchMock = jest.fn(() => Promise.resolve({
      ok: false,
      json: () => Promise.resolve({ error: 'Gateway timeout' }),
    }));
    window.fetch = fetchMock;
    global.fetch = fetchMock;

    const flow = SPClusters.deleteCluster(target);
    answerDialog({ typed: 'swarm-prod-01', press: 'delete' });
    await flow;

    expect(window.sessionStorage.getItem(key)).not.toBeNull();
    expect(SPClusters.logs.get('cluster-1')[0].body).toBe(SPClusters.COPY.deleteKeepId);
  });
});

/* ======================================================================
 * The request log
 * ====================================================================== */

describe('request log', () => {
  it('shows the cleanup stage and instance in a retirement review', () => {
    const status = { status: 'REVIEW_REQUIRED', phase: 'CLEANUP_REVIEW_REQUIRED' };
    const row = SPClusters.deletionEvent({
      ...status,
      failure_stage: 'nova-delete',
      instance_uuid: 'a8ba9b1f-502d-4fe1-b196-2c45c6709d03',
    }, 'rid');
    expect(row.body).toContain('Nova instance deletion');
    expect(row.body).toContain('Instance a8ba9b1f-502d-4fe1-b196-2c45c6709d03');
    expect(row.dedupe).not.toBe(SPClusters.deletionEvent(status, 'rid').dedupe);
    expect(SPClusters.deletionEvent({ ...status, failure_stage: 'unexpected', instance_uuid: 'host text' }, 'rid').body)
      .toBe(SPClusters.deletionEvent(status, 'rid').body);
  });

  it('keeps the newest row first and collapses a poll that reports the same phase', () => {
    const first = SPClusters.deletionEvent({ status: 'RUNNING', phase: 'RETIRING' }, 'rid');
    const again = SPClusters.deletionEvent({ status: 'RUNNING', phase: 'RETIRING' }, 'rid');
    const moved = SPClusters.deletionEvent({ status: 'RUNNING', phase: 'FINALIZING' }, 'rid');

    let log = SPClusters.appendEvent([], first);
    log = SPClusters.appendEvent(log, again);
    expect(log).toHaveLength(1);
    log = SPClusters.appendEvent(log, moved);
    expect(log).toHaveLength(2);
    expect(log[0].lead).toContain('FINALIZING');
  });

  it('bounds the log rather than growing without limit', () => {
    let log = [];
    for (let index = 0; index < SPClusters.LOG_LIMIT + 5; index += 1) {
      log = SPClusters.appendEvent(log, SPClusters.event({ lead: `row ${index}` }));
    }
    expect(log).toHaveLength(SPClusters.LOG_LIMIT);
    expect(log[0].lead).toBe(`row ${SPClusters.LOG_LIMIT + 4}`);
  });

  it('carries the request ID and both server fields on every deletion row', () => {
    const row = SPClusters.deletionEvent({ status: 'SUCCEEDED', phase: 'DELETED' }, 'rid-1');
    expect(row.lead).toBe('Deletion SUCCEEDED · DELETED');
    expect(row.requestId).toBe('rid-1');
    expect(row.body).toBe(SPClusters.COPY.deleteSucceeded);
    expect(row.tone).toBe('ok');
  });

  it('explains every status and phase pair the retirement report can hold', () => {
    [['RUNNING', 'RETIRING'], ['RUNNING', 'FINALIZING'], ['SUCCEEDED', 'DELETED'],
      ['REVIEW_REQUIRED', 'PERMIT_REVIEW_REQUIRED'], ['REVIEW_REQUIRED', 'CLEANUP_REVIEW_REQUIRED'],
      ['REVIEW_REQUIRED', 'UNTRUSTED_RETIREMENT_REPORT'], ['QUEUED', 'WAITING_OPERATOR_APPROVAL'],
    ].forEach(([status, phase]) => {
      const row = SPClusters.deletionEvent({ status, phase }, 'rid');
      expect(row.lead).toBe(`Deletion ${status} · ${phase}`);
      expect(['ok', 'bad', 'wait']).toContain(row.tone);
    });
  });
});

/* ======================================================================
 * Load order and the stale document
 * ====================================================================== */

describe('load order', () => {
  it('treats a missing shell as "not stale" rather than throwing', async () => {
    page();
    delete window.SPConsole;
    const fetchMock = jest.fn(() => Promise.resolve({ ok: true, json: () => Promise.resolve({}) }));
    window.fetch = fetchMock;
    global.fetch = fetchMock;

    const flow = SPClusters.deleteCluster(cluster({ id: 'c', name: 'n' }));
    answerDialog({ typed: 'n', press: 'delete' });
    await flow;

    expect(fetchMock).toHaveBeenCalled();
  });

  it('keeps the destructive button disabled on a card rendered from a stale page', async () => {
    page();
    window.SPConsole = { pageStatus: 'stale' };
    const fetchMock = jest.fn(() => Promise.resolve({
      ok: true,
      json: () => Promise.resolve({ clusters: [cluster({ id: 'c', name: 'n' })] }),
    }));
    window.fetch = fetchMock;
    global.fetch = fetchMock;

    await SPClusters.refresh();

    const remove = Array.from(document.querySelectorAll('#clusters button'))
      .find((node) => node.textContent === SPClusters.COPY.deleteOpen);
    expect(remove).toBeDefined();
    expect(remove.disabled).toBe(true);
  });
});

/* ======================================================================
 * The states that carry risk
 * ====================================================================== */

describe('empty, error and loading states', () => {
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

  it('loads one cluster on disclosure and can retry a gateway timeout without clearing the list', async () => {
    page();
    const alpha = { id: 'alpha', name: 'Cluster Alpha', domain: 'searchable.test', status: 'ACTIVE', nodes: [] };
    const beta = { id: 'beta', name: 'Cluster Beta', status: 'ACTIVE', nodes: [] };
    const notJson = jest.fn(() => Promise.reject(new Error('HTML')));
    const fetchMock = jest.fn()
      .mockResolvedValueOnce({ ok: true, json: async () => ({ clusters: [alpha, beta] }) })
      .mockResolvedValueOnce({ ok: false, status: 504, json: notJson })
      .mockResolvedValueOnce({ ok: true, json: async () => ({
        cluster: cluster({ ...alpha, nodes: [{ name: 'missing-member', status: 'MISSING' }] }),
      }) });
    window.fetch = global.fetch = fetchMock;
    await SPClusters.refresh();
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([SPClusters.API.clusters]);
    expect(SPClusters.matches(alpha, 'searchable.test')).toBe(true);

    const disclosure = () => document.querySelector('#sp-cluster-alpha details.sp-more');
    const toggle = (open) => {
      disclosure().open = open;
      disclosure().dispatchEvent(new window.Event('toggle'));
    };
    toggle(true);
    await settle();
    expect(notJson).not.toHaveBeenCalled();
    expect(disclosure().textContent).toContain(SPClusters.COPY.detailsTimeout);
    expect(document.getElementById('sp-cluster-beta')).not.toBeNull();
    disclosure().querySelector('button').click();
    await settle();
    expect(disclosure().textContent).toContain('missing-member');
    toggle(false);
    toggle(true);
    await settle();
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      SPClusters.API.clusters, SPClusters.API.cluster('alpha'), SPClusters.API.cluster('alpha'),
    ]);
  });

  it.each([[401, 'signIn'], [504, 'listTimeout']])(
    'reports HTTP %s before attempting to decode the body',
    async (status, message) => {
      page();
      const json = jest.fn(() => Promise.reject(new Error('HTML')));
      window.fetch = global.fetch = jest.fn().mockResolvedValue({ ok: false, status, json });
      await SPClusters.refresh();
      expect(document.querySelector('#clusters .sp-empty').textContent).toContain(SPClusters.COPY[message]);
      expect(json).not.toHaveBeenCalled();
    },
  );

  it('says so when the project has no clusters, and offers the one next step', async () => {
    page();
    const fetchMock = jest.fn(() => Promise.resolve({
      ok: true, json: () => Promise.resolve({ clusters: [] }),
    }));
    window.fetch = fetchMock;
    global.fetch = fetchMock;

    await SPClusters.refresh();

    const empty = document.querySelector('#clusters .sp-empty');
    expect(empty).not.toBeNull();
    expect(empty.textContent).toContain(SPClusters.COPY.emptyTitle);
    expect(empty.querySelector('a').getAttribute('href')).toBe('/swarm-create.html');
  });

  it('shows the server reason and a retry when the list cannot be loaded', async () => {
    page();
    const fetchMock = jest.fn(() => Promise.resolve({
      ok: false, json: () => Promise.resolve({ error: 'Not authenticated' }),
    }));
    window.fetch = fetchMock;
    global.fetch = fetchMock;

    await SPClusters.refresh();

    const empty = document.querySelector('#clusters .sp-empty');
    expect(empty.textContent).toContain('Not authenticated');
    expect(empty.querySelector('button').textContent).toBe(SPClusters.COPY.retry);
  });

  it('renders a card whose long name and unknown status do not lose either value', async () => {
    page();
    const long = 'swarm-' + 'extremely-long-cluster-name-'.repeat(4) + 'end';
    const fetchMock = jest.fn(() => Promise.resolve({
      ok: true,
      json: () => Promise.resolve({
        clusters: [cluster({ id: 'c', name: long, status: 'A_STATUS_WE_DO_NOT_KNOW' })],
      }),
    }));
    window.fetch = fetchMock;
    global.fetch = fetchMock;

    await SPClusters.refresh();

    const card = document.querySelector('#clusters .sp-card');
    expect(card.querySelector('.sp-card-name').textContent).toContain(long);
    expect(card.querySelector('.sp-badge').textContent).toBe('A_STATUS_WE_DO_NOT_KNOW');
    expect(card.className).toContain('sp-card-unknown');
  });

  it('leaves the button disabled after a failed POST, so a second click cannot re-post', async () => {
    // The failure keeps the request stored on purpose: the operator resumes
    // that same request after a reload. Until then the button stays shut,
    // because deleteCluster() resumes a stored request WITHOUT reopening the
    // dialog — an enabled button would send a destructive request with no
    // confirmation in front of it.
    page();
    const target = cluster({ id: 'c', name: 'n' });
    const posts = [];
    const fetchMock = jest.fn((url, options) => {
      if (url === SPClusters.API.clusters) {
        return Promise.resolve({ ok: true, json: () => Promise.resolve({ clusters: [target] }) });
      }
      posts.push(options && options.method);
      return Promise.resolve({ ok: false, json: () => Promise.resolve({ error: 'Gateway timeout' }) });
    });
    window.fetch = fetchMock;
    global.fetch = fetchMock;
    await SPClusters.refresh();

    const remove = () => Array.from(document.querySelectorAll('#clusters button'))
      .find((node) => node.textContent === SPClusters.COPY.deleteOpen);
    expect(remove().disabled).toBe(false);

    const flow = SPClusters.deleteCluster(target);
    answerDialog({ typed: 'n', press: 'delete' });
    await flow;

    expect(posts.filter((method) => method === 'POST')).toHaveLength(1);
    expect(window.sessionStorage.getItem('spvm.pendingClusterDeletion.c')).not.toBeNull();
    expect(remove().disabled).toBe(true);

    // And a click on it anyway must not reach the network a second time.
    remove().click();
    await Promise.resolve();
    expect(posts.filter((method) => method === 'POST')).toHaveLength(1);
  });

  it('frees the button again once the server says the request was never accepted', async () => {
    page();
    const target = cluster({ id: 'c', name: 'n' });
    const fetchMock = jest.fn((url) => Promise.resolve(
      url === SPClusters.API.clusters
        ? { ok: true, json: () => Promise.resolve({ clusters: [target] }) }
        : { ok: false, json: () => Promise.resolve({ request_accepted: false, error: 'Refused' }) },
    ));
    window.fetch = fetchMock;
    global.fetch = fetchMock;
    await SPClusters.refresh();

    const flow = SPClusters.deleteCluster(target);
    answerDialog({ typed: 'n', press: 'delete' });
    await flow;

    expect(window.sessionStorage.getItem('spvm.pendingClusterDeletion.c')).toBeNull();
    const remove = Array.from(document.querySelectorAll('#clusters button'))
      .find((node) => node.textContent === SPClusters.COPY.deleteOpen);
    expect(remove.disabled).toBe(false);
  });

  it('lets a reloaded page resume the stored request — one POST, same ID, no dialog', async () => {
    // The case the lock must not break: a POST failed with a network error,
    // the server never recorded it, and the copy told the operator to
    // reload. A fresh page has an empty `attempted` set, so the button comes
    // back enabled and the click resumes that same request ID. Locking here
    // would strand the request for the life of the tab, and the only escape
    // would be a new tab — i.e. a new request ID, which is the one thing
    // the request-ID rule exists to prevent.
    const dialog = page();
    const stored = {
      cluster: 'c',
      name: 'n',
      request_id: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
      dns_cleanup: 'external',
    };
    window.sessionStorage.setItem('spvm.pendingClusterDeletion.c', JSON.stringify(stored));
    const posts = [];
    const fetchMock = jest.fn((url, options) => {
      if (url === SPClusters.API.clusters) {
        return Promise.resolve({
          ok: true,
          json: () => Promise.resolve({ clusters: [cluster({ id: 'c', name: 'n' })] }),
        });
      }
      if (options && options.method === 'POST') posts.push(JSON.parse(options.body));
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve({ status: 'RUNNING', phase: 'RETIRING' }),
      });
    });
    window.fetch = fetchMock;
    global.fetch = fetchMock;

    await SPClusters.refresh();

    const remove = () => Array.from(document.querySelectorAll('#clusters button'))
      .find((node) => node.textContent === SPClusters.COPY.deleteOpen);
    expect(remove().disabled).toBe(false);

    await SPClusters.deleteCluster(cluster({ id: 'c', name: 'n' }));

    expect(dialog.showModal).not.toHaveBeenCalled();
    expect(posts).toEqual([stored]);
    // Having now attempted it, this page locks the button like any other.
    expect(remove().disabled).toBe(true);
  });

  it('shows the publication phase and action only inside the Details disclosure', async () => {
    page();
    const fetchMock = jest.fn(() => Promise.resolve({
      ok: true,
      json: () => Promise.resolve({
        clusters: [cluster({ id: 'c', name: 'n', can_publish: true, publication: { phase: 'WAITING_GATEWAY' } })],
      }),
    }));
    window.fetch = fetchMock;
    global.fetch = fetchMock;

    await SPClusters.refresh();

    const card = document.querySelector('#sp-cluster-c');
    const details = card.querySelector('details');
    expect(details.querySelector('summary').textContent).toBe('Details');
    expect(details.hasAttribute('open')).toBe(false);
    expect(card.querySelector('.sp-card-head').textContent).not.toContain('Publish UI');
    expect(details.textContent).toContain('Publish UI');
    expect(Array.from(card.children).filter((node) => node !== details)
      .some((node) => node.textContent.includes(SPClusters.COPY.blockPublicUi))).toBe(false);
    const block = Array.from(details.querySelectorAll('.sp-block'))
      .find((node) => node.textContent.startsWith(SPClusters.COPY.blockPublicUi));
    expect(block.querySelector('.sp-v').textContent).toBe('WAITING_GATEWAY');
    expect(block.querySelector('.sp-sub').textContent)
      .toBe(SPClusters.publicationLabel('WAITING_GATEWAY'));
  });

  it('keeps the failed node visible without the manual recovery banner', async () => {
    page();
    const failing = cluster({
      id: 'c',
      not_ready_nodes: 1,
      nodes: [{ name: 'failed-node', status: 'ERROR', issue: 'Nova reported ERROR.' }],
    });
    const fetchMock = jest.fn(async () => ({
      ok: true,
      json: async () => ({ clusters: [failing] }),
    }));
    window.fetch = fetchMock;
    global.fetch = fetchMock;

    await SPClusters.refresh();

    const card = document.querySelector('#sp-cluster-c');
    expect(card.textContent).toContain('failed-node');
    expect(card.textContent).toContain('ERROR');
    expect(card.textContent).not.toMatch(/recovery is manual|then add a replacement node/i);
  });

  it('does not say "node addition is blocked" twice on the same card', async () => {
    page();
    const fetchMock = jest.fn(() => Promise.resolve({
      ok: true,
      json: () => Promise.resolve({
        clusters: [cluster({
          id: 'c',
          name: 'n',
          can_add_node: false,
          diagnostics: { blockers: [{ code: 'X', message: 'y' }], contacts: [] },
        })],
      }),
    }));
    window.fetch = fetchMock;
    global.fetch = fetchMock;

    await SPClusters.refresh();

    const notes = Array.from(document.querySelectorAll('.sp-card > .sp-note'))
      .map((node) => node.textContent);
    expect(notes.filter((text) => text.includes('blocked'))).toHaveLength(1);
  });

  it('opens the panel that holds a refused request, instead of hiding the reason', async () => {
    page();
    const fetchMock = jest.fn((url) => Promise.resolve(
      url === SPClusters.API.clusters
        ? { ok: true, json: () => Promise.resolve({ clusters: [cluster({ id: 'c', name: 'n' })] }) }
        : { ok: false, json: () => Promise.resolve({ error: 'Refused' }) },
    ));
    window.fetch = fetchMock;
    global.fetch = fetchMock;
    await SPClusters.refresh();
    expect(document.querySelector('.sp-card details.sp-more').open).toBe(false);

    const flow = SPClusters.deleteCluster(cluster({ id: 'c', name: 'n' }));
    answerDialog({ typed: 'n', press: 'delete' });
    await flow;

    const details = document.querySelector('.sp-card details.sp-more');
    expect(details.open).toBe(true);
    expect(details.textContent).toContain('Refused');
  });

  it('does not close a panel the operator opened when the list re-renders', async () => {
    page();
    const fetchMock = jest.fn(() => Promise.resolve({
      ok: true, json: () => Promise.resolve({ clusters: [cluster({ id: 'c', name: 'n' })] }),
    }));
    window.fetch = fetchMock;
    global.fetch = fetchMock;
    await SPClusters.refresh();

    const details = document.querySelector('.sp-card details.sp-more');
    details.open = true;
    details.dispatchEvent(new window.Event('toggle'));
    await SPClusters.refresh();

    expect(document.querySelector('.sp-card details.sp-more').open).toBe(true);
  });

  it('seeds the request log from a deletion the server already knows about', async () => {
    page();
    window.sessionStorage.setItem('spvm.pendingClusterDeletion.c',
      JSON.stringify({ request_id: 'rid-stored' }));
    const fetchMock = jest.fn(() => Promise.resolve({
      ok: true,
      json: () => Promise.resolve({
        clusters: [cluster({
          id: 'c',
          name: 'n',
          status: 'DELETE_REVIEW_REQUIRED',
          deletion: { status: 'REVIEW_REQUIRED', phase: 'CLEANUP_REVIEW_REQUIRED' },
        })],
      }),
    }));
    window.fetch = fetchMock;
    global.fetch = fetchMock;

    await SPClusters.refresh();

    const rows = SPClusters.logs.get('c');
    expect(rows[0].lead).toBe('Deletion REVIEW_REQUIRED · CLEANUP_REVIEW_REQUIRED');
    expect(rows[0].requestId).toBe('rid-stored');
    // A REVIEW_REQUIRED deletion is never polled: there is no automatic retry.
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
