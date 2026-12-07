/* SPDX-License-Identifier: Apache-2.0
 *
 * Fixtures for the Host resource budgets page: the payload shapes the page
 * scripts actually read, and a fake /spvm-api/v1/ that serves them.
 *
 * One file, two consumers — the jest tests in SuperProtocol/test and the
 * review page in this directory — so the states a reviewer sees in a browser
 * are the states the tests assert on. It is a test fixture: it is never
 * copied into SuperProtocol/assets/ and never reaches the console image.
 *
 * Every value is invented. No real host, project, pool path, PCI address,
 * request ID or domain appears here, which is what makes a published review
 * copy safe.
 */
(function register(root, build) {
  const api = build();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.SpvmHostFixtures = api;
})(typeof self === 'undefined' ? this : self, function build() {
  'use strict';

  const GIB = 2 ** 30;
  const SNAPSHOT = 'a'.repeat(64);
  /* A fixed instant for everything that is only displayed, so a screenshot
   * taken twice is the same screenshot. 2026-06-01T12:00:00Z. */
  const OBSERVED = 1780315200;

  /* A lifecycle observation is not only displayed: the page measures its age
   * and calls anything older than three minutes unknown. So a healthy fixture
   * has to be observed recently, and a stale one long ago. */
  const seconds = () => Math.floor(Date.now() / 1000);
  const FRESH = 30;
  const EXPIRED = 3600;

  /* ──────────────────────────────────────────────────────────────────────
   * One healthy host and one that needs a human
   * ────────────────────────────────────────────────────────────────────── */

  const budgets = () => ({
    hosts: [
      {
        host: 'compute-01',
        generation: 7,
        blockers: [],
        hardware: {
          logical_cpus: 128,
          memory_mb: 1048576,
          pools: [{ id: 'state-nvme', total_gib: 3576, available_gib: 3100 }],
        },
        current: {
          vcpus: 96,
          memory_mb: 786432,
          pools: [{ id: 'state-nvme', budget_gib: 2400, reserve_gib: 200 }],
        },
      },
      {
        host: 'compute-02',
        generation: 3,
        blockers: ['ACTIVE_INSTANCES_PRESENT', 'RESERVATION_OPEN'],
        hardware: {
          logical_cpus: 64,
          memory_mb: 524288,
          pools: [{ id: 'state-ssd', total_gib: 1788, available_gib: 1500 }],
        },
        current: {
          vcpus: null,
          memory_mb: null,
          pools: [],
        },
      },
    ],
  });

  const lifecycle = () => ({
    hosts: [
      {
        host: 'compute-01',
        generation: 7,
        status: 'ENABLED',
        nova_status: 'enabled',
        technical_ready: true,
        observed_at: seconds() - FRESH,
        blockers: [],
        readiness: { mode: 'tdx', reason: null },
        resources: { enabled: true },
      },
      {
        host: 'compute-02',
        generation: 3,
        status: 'UNCONFIGURED',
        nova_status: 'disabled',
        technical_ready: false,
        observed_at: seconds() - FRESH,
        blockers: ['NO_ENABLED_STATE_POOL'],
        readiness: { mode: 'untrusted', reason: 'no state pool registered' },
        resources: { enabled: false },
      },
    ],
  });

  const pools = () => ({
    hosts: [
      {
        host: 'compute-01',
        generation: 7,
        blockers: [],
        filesystems: [
          {
            filesystem_id: 'fs-nvme-0',
            mount: '/var/lib/spvm',
            fstype: 'ext4',
            total_gib: 3576,
            available_gib: 3100,
            root_filesystem: false,
            eligible: true,
          },
          {
            filesystem_id: 'fs-root',
            mount: '/',
            fstype: 'ext4',
            total_gib: 440,
            available_gib: 180,
            root_filesystem: true,
            eligible: true,
          },
          {
            filesystem_id: 'fs-nfs-0',
            mount: '/mnt/shared',
            fstype: 'nfs4',
            total_gib: 10240,
            available_gib: 9000,
            root_filesystem: false,
            eligible: false,
            reason: 'network filesystem',
          },
        ],
        pools: [
          {
            id: 'state-nvme',
            filesystem_id: 'fs-nvme-0',
            path: '/var/lib/spvm/state',
            budget_gib: 2400,
            reserve_gib: 200,
            enabled: true,
          },
        ],
      },
      {
        host: 'compute-02',
        generation: 3,
        blockers: ['ACTIVE_INSTANCES_PRESENT'],
        filesystems: [
          {
            filesystem_id: 'fs-ssd-0',
            mount: '/var/lib/spvm',
            fstype: 'xfs',
            total_gib: 1788,
            available_gib: 1500,
            root_filesystem: false,
            eligible: true,
          },
        ],
        pools: [],
      },
    ],
  });

  const gpus = () => ({
    hosts: [
      {
        host: 'compute-01',
        generation: 7,
        blockers: [],
        inventory: {
          experimental_nvswitch: false,
          profiles: {
            'profile-h100-sxm': {
              id: 'profile-h100-sxm',
              kind: 'device',
              display_name: 'H100 80GB SXM',
            },
          },
          groups: [],
          devices: [
            {
              address: '0000:1a:00.0',
              role: 'gpu',
              enabled: true,
              blocker: null,
              effective: { model: 'NVIDIA H100 80GB HBM3', memory_bytes: 80 * GIB },
              detected: {
                model: 'NVIDIA H100 80GB HBM3',
                memory_bytes: 80 * GIB,
                variant: 'sxm',
                architecture: 'hopper',
              },
              overrides: {},
            },
            {
              address: '0000:1b:00.0',
              role: 'bridge',
              enabled: false,
              blocker: 'Not an allocatable device.',
              effective: { model: null, memory_bytes: null },
              detected: { model: null, memory_bytes: null, variant: null, architecture: null },
              overrides: {},
            },
          ],
        },
      },
      {
        host: 'compute-02',
        generation: 3,
        blockers: ['ACTIVE_INSTANCES_PRESENT'],
        inventory: {
          experimental_nvswitch: false,
          profiles: {},
          groups: [],
          devices: [],
        },
      },
    ],
  });

  /* ──────────────────────────────────────────────────────────────────────
   * Long text and a number that does not fit
   * ────────────────────────────────────────────────────────────────────── */

  const LONG_HOST =
    'compute-node-with-an-unreasonably-long-inventory-hostname-07.region-a.example.invalid';

  const longBudgets = () => ({
    hosts: [
      {
        host: LONG_HOST,
        generation: 999999,
        blockers: [
          'ACTIVE_INSTANCES_PRESENT',
          'RESERVATION_OPEN',
          'PREVIOUS_OPERATION_AWAITING_REVIEW',
          'STATE_POOL_BOOKKEEPING_UNVERIFIED',
        ],
        hardware: {
          logical_cpus: 1024,
          memory_mb: 16777216,
          pools: [
            {
              id: 'state-pool-with-a-very-long-identifier-0001',
              total_gib: 987654321,
              available_gib: 987654000,
            },
          ],
        },
        current: {
          vcpus: 1020,
          memory_mb: 16777215,
          pools: [
            {
              id: 'state-pool-with-a-very-long-identifier-0001',
              budget_gib: 987000000,
              reserve_gib: 654000,
            },
          ],
        },
      },
    ],
  });

  const longLifecycle = () => ({
    hosts: [
      {
        host: LONG_HOST,
        generation: 999999,
        status: 'DISABLED',
        nova_status: 'disabled',
        technical_ready: false,
        observed_at: seconds() - EXPIRED,
        blockers: ['LIFECYCLE_OBSERVATION_STALE', 'ACTIVE_INSTANCES_PRESENT'],
        readiness: {
          mode: 'untrusted',
          reason:
            'the worker could not confirm a confidential launch mode for this host from the '
            + 'last observation it recorded',
        },
        resources: { enabled: true },
      },
    ],
  });

  const longPools = () => ({
    hosts: [
      {
        host: LONG_HOST,
        generation: 999999,
        blockers: ['ACTIVE_INSTANCES_PRESENT'],
        filesystems: [
          {
            filesystem_id: 'fs-long-0',
            mount: '/',
            fstype: 'ext4',
            total_gib: 987654321,
            available_gib: 987654000,
            root_filesystem: true,
            eligible: true,
          },
        ],
        pools: [
          {
            id: 'state-pool-with-a-very-long-identifier-0001',
            filesystem_id: 'fs-long-0',
            path: '/var/lib/spvm/state/a-directory-name-nobody-should-have-chosen/0001',
            budget_gib: 987000000,
            reserve_gib: 654000,
            enabled: true,
          },
        ],
      },
    ],
  });

  const longGpus = () => ({
    hosts: [
      {
        host: LONG_HOST,
        generation: 999999,
        blockers: ['ACTIVE_INSTANCES_PRESENT'],
        inventory: {
          experimental_nvswitch: true,
          profiles: {
            'profile-fabric': {
              id: 'profile-fabric',
              kind: 'fabric',
              display_name: 'Eight-way SXM fabric, unverified physical acceptance',
            },
          },
          groups: [
            {
              id: 'group-0',
              members: ['0000:1a:00.0', '0000:1b:00.0'],
              topology: 'nvswitch-8way',
              blockers: ['PPCIE_MODE_UNCONFIRMED'],
              confirmed: false,
              mode: 'unknown',
            },
          ],
          devices: [],
        },
      },
    ],
  });

  /* ──────────────────────────────────────────────────────────────────────
   * Operation history — 23 records, so page 1 is full and page 2 is not
   * ────────────────────────────────────────────────────────────────────── */

  const ACTIONS = ['budget', 'pools', 'gpu-configure', 'lifecycle-enable', 'gpu-discover'];
  const STATES = [
    { status: 'SUCCEEDED', resolution: null, phase: 'applied', error_type: null },
    { status: 'AWAITING_REVIEW', resolution: null, phase: 'verifying evidence', error_type: null },
    { status: 'FAILED', resolution: null, phase: 'rolling back', error_type: 'WorkerTimeout' },
    { status: 'FAILED', resolution: 'CLOSED_AFTER_REVIEW', phase: 'closed', error_type: null },
  ];

  function operation(index) {
    const state = STATES[index % STATES.length];
    return {
      request_id: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
      host: index % 7 === 0 ? null : index % 2 ? 'compute-01' : 'compute-02',
      action: ACTIONS[index % ACTIONS.length],
      status: state.status,
      resolution: state.resolution,
      phase: state.phase,
      error_type: state.error_type,
      message:
        index % 3 === 0
          ? 'The worker recorded no further detail for this operation.'
          : 'Evidence recorded; the journal entry is retained for review.',
      updated_at: OBSERVED - index * 600,
      generation: 7,
    };
  }

  const OPERATIONS = Array.from({ length: 23 }, (_, index) => operation(index + 1));

  function operationsPage(page, total = OPERATIONS.length) {
    const size = 20;
    return {
      schema_version: 2,
      capability: 'paginated-host-operations-v1',
      page,
      page_size: size,
      total,
      total_pages: Math.max(1, Math.ceil(total / size)),
      snapshot: SNAPSHOT,
      observed_at: OBSERVED,
      operations: OPERATIONS.slice(0, total).slice((page - 1) * size, page * size),
    };
  }

  /* ──────────────────────────────────────────────────────────────────────
   * Scenarios
   * ────────────────────────────────────────────────────────────────────── */

  const SCENARIOS = {
    healthy: {
      label: 'Two hosts',
      budgets,
      lifecycle,
      pools,
      gpus,
      operations: operationsPage,
    },
    empty: {
      label: 'Nothing delegated',
      budgets: () => ({ hosts: [] }),
      lifecycle: () => ({ hosts: [] }),
      pools: () => ({ hosts: [] }),
      gpus: () => ({ hosts: [] }),
      operations: (page) => operationsPage(page, 0),
    },
    long: {
      label: 'Long text, big numbers',
      budgets: longBudgets,
      lifecycle: longLifecycle,
      pools: longPools,
      gpus: longGpus,
      operations: operationsPage,
    },
    error: {
      label: 'API unavailable',
      fail: 'The host catalog is unavailable: the SPVM API did not answer.',
      operations: operationsPage,
    },
    loading: {
      label: 'Loading',
      hang: true,
    },
  };

  /* ──────────────────────────────────────────────────────────────────────
   * The fake API
   * ──────────────────────────────────────────────────────────────────────
   * Routes exactly the five resources the page calls, and answers a POST with
   * a request ID the page can then poll to a terminal state. It never
   * resolves a request to anything a real worker would not report.
   * ────────────────────────────────────────────────────────────────────── */

  const RESOURCES = {
    'host-budgets': 'budgets',
    'host-lifecycle': 'lifecycle',
    'host-pools': 'pools',
    'host-gpus': 'gpus',
  };

  function answer(body, ok = true) {
    return Promise.resolve({
      ok,
      status: ok ? 200 : 503,
      json: () => Promise.resolve(body),
    });
  }

  /* `calls` collects every request, so a test can assert that Cancel
   * submitted nothing at all. One stub per page: it remembers what was
   * submitted, because the answer to a review request depends on which review
   * request it was. */
  function fakeFetch(name, calls) {
    const scenario = SCENARIOS[name] || SCENARIOS.healthy;
    const submitted = new Map();
    return function fetchStub(url, options) {
      const settings = options || {};
      if (calls) {
        calls.push({
          url: String(url),
          method: settings.method || 'GET',
          body: settings.body ? JSON.parse(settings.body) : null,
        });
      }
      if (scenario.hang) return new Promise(() => {});
      const target = new URL(String(url), 'https://console.invalid');
      const parts = target.pathname.replace('/spvm-api/v1/', '').split('/');
      const resource = parts[0];
      const id = parts[1];

      if (resource === 'project') {
        return answer({
          id: '00000000-0000-4000-8000-000000000001',
          name: 'SWARM',
          workload_project_id: '00000000-0000-4000-8000-000000000001',
          workload_project_name: 'SWARM',
          is_workload_project: true,
        });
      }

      if (settings.method === 'POST') {
        const body = settings.body ? JSON.parse(settings.body) : {};
        if (body.request_id) submitted.set(body.request_id, body);
        return answer({
          request_id: body.request_id || '00000000-0000-4000-8000-00000000f1f1',
          status: 'ACCEPTED',
        });
      }

      if (id) {
        /* A read-only check answers with a verified outcome, which is the
         * handshake the history needs before it may offer completion. */
        if (submitted.get(id) && submitted.get(id).action === 'check') {
          return answer({
            request_id: id,
            status: 'CHECKED',
            message: 'The fixture worker re-read the evidence for this operation.',
            generation: 8,
            outcome: 'APPLIED',
          });
        }
        return answer({
          request_id: id,
          status: 'SUCCEEDED',
          message: 'The fixture worker recorded this request as applied.',
          generation: 8,
          outcome: 'APPLIED',
        });
      }

      if (resource === 'host-operations') {
        return answer(scenario.operations(Number(target.searchParams.get('page')) || 1));
      }

      const key = RESOURCES[resource];
      if (!key) return answer({ error: `No fixture for ${resource}` }, false);
      if (scenario.fail) return answer({ error: scenario.fail }, false);
      return answer(scenario[key]());
    };
  }

  return {
    GIB,
    SNAPSHOT,
    OBSERVED,
    FRESH,
    EXPIRED,
    seconds,
    LONG_HOST,
    SCENARIOS,
    budgets,
    lifecycle,
    pools,
    gpus,
    operation,
    operationsPage,
    fakeFetch,
  };
});
