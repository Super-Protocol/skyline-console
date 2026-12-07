/* SPDX-License-Identifier: Apache-2.0
 *
 * Fixtures for the Create Swarm cluster page: the payload shapes
 * swarm-create.js actually reads, and a fake /spvm-api/v1/ that serves them.
 *
 * One file, two consumers — the jest tests in SuperProtocol/test and the
 * review page in this directory — so the states a reviewer sees in a browser
 * are the states the tests assert on. It is a test fixture: it is never
 * copied into SuperProtocol/assets/ and never reaches the console image.
 *
 * Every value is invented. No real project, template, host, domain, image or
 * request ID appears here, which is what makes a published review copy safe.
 */
(function register(root, build) {
  const api = build();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.SwarmCreateFixtures = api;
})(typeof self === 'undefined' ? this : self, function build() {
  'use strict';

  const ZONE = 'swarm.example.invalid';

  const templates = () => [
    { id: 'tpl-1', name: 'production', domain_suffix: ZONE },
    { id: 'tpl-2', name: 'staging', domain_suffix: 'staging.' + ZONE },
  ];

  /* One confidential release and one debug release: which hosts are eligible
   * depends on which of the two is chosen, and that is the only placement
   * rule the page applies. */
  const images = () => [
    { id: 'img-1', name: 'spvm-2026.11', release: '0.9.14' },
    { id: 'img-2', name: 'spvm-2026.11-debug', release: '0.9.14-debug' },
  ];

  const profile = (id, name, vcpus, ram, state, gpu) => ({
    id,
    name,
    display_name: name,
    resources: {
      vcpus,
      ram_gib: ram,
      state_gib: state,
      gpu: { count: gpu, profile: gpu ? 'h100-80c' : null },
    },
    gpu_display_name: gpu ? 'H100 80GB' : null,
    specs_digest: 'b'.repeat(64),
  });

  const profiles = () => [
    profile('flv-1', 'spvm.m.8-32-200', 8, 32, 200, 0),
    profile('flv-2', 'spvm.l.16-64-400', 16, 64, 400, 0),
    profile('flv-3', 'spvm.gpu.16-128-400-1', 16, 128, 400, 1),
  ];

  const hosts = () => [
    { id: 'cc-a', name: 'cc-a — TDX', mode: 'tdx', cc_ready: true, debug_ready: true },
    { id: 'cc-b', name: 'cc-b — TDX', mode: 'tdx', cc_ready: true, debug_ready: true },
    {
      id: 'lab-c',
      name: 'lab-c — Non-CC · debug only',
      mode: 'untrusted',
      cc_ready: false,
      debug_ready: true,
    },
  ];

  const publication = (status, blockers) => ({
    status,
    blockers: blockers || [],
    generation: 'c'.repeat(64),
    observed_at: 1780315200,
    features: [],
  });

  const catalog = (over) => Object.assign({
    templates: templates(),
    images: images(),
    profiles: profiles(),
    hosts: hosts(),
    host_error: null,
    can_create_template: true,
    publication: publication('ENABLED'),
    publication_error: null,
  }, over || {});

  /* ──────────────────────────────────────────────────────────────────────
   * The long-text state
   * ──────────────────────────────────────────────────────────────────────
   * The longest strings and the largest numbers the form has to survive: an
   * 84-character template name, a flavor whose own name is longer than the
   * control, and a GiB figure that does not fit its column.
   * ────────────────────────────────────────────────────────────────────── */

  const LONG_NAME = 'production-euw1-confidential-inference-tenant-isolated-gpu-pool-a-' + 'x'.repeat(18);

  const longCatalog = () => catalog({
    templates: [{
      id: 'tpl-long',
      name: LONG_NAME,
      domain_suffix: 'tenant-isolated-inference.' + ZONE,
    }],
    images: [{
      id: 'img-long',
      name: 'spvm-2026.11-confidential-inference-preview-build-with-a-very-long-name',
      release: '0.9.14-rc.4+build.20261107.183000',
    }],
    profiles: [
      profile('flv-long', 'spvm.gpu.xl.confidential-inference-tenant-isolated-h100-80gb-x8',
        512, 999999999, 999999999, 8),
    ],
    hosts: [{
      id: 'long-host',
      name: 'compute-euw1-confidential-inference-tenant-isolated-gpu-pool-a-0007 — TDX',
      mode: 'tdx',
      cc_ready: true,
      debug_ready: true,
    }],
    publication: publication('ENABLED'),
  });

  /* ──────────────────────────────────────────────────────────────────────
   * Scenarios
   * ────────────────────────────────────────────────────────────────────── */

  const SCENARIOS = {
    ready: {
      label: 'Ready to create',
      catalog,
    },
    blocked: {
      label: 'Publication not configured',
      catalog: () => catalog({
        publication: publication('NOT_CONFIGURED', ['INGRESS_NOT_READY', 'DNS_ZONE_UNVERIFIED']),
      }),
    },
    capacity: {
      label: 'Host inventory unavailable',
      catalog: () => catalog({
        hosts: [],
        host_error: 'Compute host inventory is unavailable or stale. Retry shortly.',
      }),
    },
    long: {
      label: 'Long text, big numbers',
      catalog: longCatalog,
    },
    empty: {
      label: 'Nothing enrolled',
      catalog: () => catalog({
        templates: [],
        images: [],
        profiles: [],
        hosts: [],
        can_create_template: false,
        publication: null,
        publication_error:
          'Publication settings unavailable; public creation is blocked. Check General settings.',
      }),
    },
    error: {
      label: 'API unavailable',
      fail: 'operation unavailable; verify session, enrollment and cluster readiness',
    },
    loading: {
      label: 'Loading',
      hang: true,
    },
  };

  /* ──────────────────────────────────────────────────────────────────────
   * The fake API
   * ──────────────────────────────────────────────────────────────────────
   * Routes exactly the five resources the page calls. A creation POST answers
   * with the request ID the page sent — which is what the real endpoint does,
   * and what lets a reload follow the same operation — and the operation then
   * reports one intermediate phase before it settles.
   * ────────────────────────────────────────────────────────────────────── */

  function answer(body, ok = true, status = 200) {
    return Promise.resolve({ ok, status, json: () => Promise.resolve(body) });
  }

  const PHASES = [
    {
      status: 'RUNNING',
      phase: 'LAUNCHING_SEED',
      progress: [{ role: 'seed', status: 'BUILD', readiness: null }],
    },
    {
      status: 'RUNNING',
      phase: 'JOINING',
      progress: [
        { role: 'seed', status: 'ACTIVE', readiness: 'READY' },
        { role: 'join', status: 'ACTIVE', readiness: 'BOOTING' },
        { role: 'join', status: 'BUILD', readiness: null },
      ],
    },
    {
      status: 'SUCCEEDED',
      phase: 'PUBLISHED',
      publication: 'UI_READY',
      url: 'https://fixture-cluster.' + ZONE + '/',
      progress: [
        { role: 'seed', status: 'ACTIVE', readiness: 'READY' },
        { role: 'join', status: 'ACTIVE', readiness: 'READY' },
        { role: 'join', status: 'ACTIVE', readiness: 'READY' },
      ],
    },
  ];

  /* `calls` collects every request, so a test can assert that Cancel
   * submitted nothing at all, and that a reload sent no second POST. */
  function fakeFetch(name, calls, options) {
    const settings = options || {};
    const scenario = SCENARIOS[name] || SCENARIOS.ready;
    const outcome = settings.outcome || null;
    const observed = new Map();
    return function fetchStub(url, request) {
      const call = request || {};
      if (calls) {
        calls.push({
          url: String(url),
          method: call.method || 'GET',
          body: call.body ? JSON.parse(call.body) : null,
        });
      }
      if (scenario.hang) return new Promise(() => {});
      const target = new URL(String(url), 'https://console.invalid');
      const parts = target.pathname.replace('/spvm-api/v1/', '').split('/');
      const resource = parts[0];
      const id = parts.slice(1).join('/');

      if (resource === 'project') {
        return answer({
          id: '00000000-0000-4000-8000-000000000001',
          name: 'SWARM',
          workload_project_id: '00000000-0000-4000-8000-000000000001',
          workload_project_name: 'SWARM',
          is_workload_project: true,
        });
      }

      if (scenario.fail) {
        return answer({ error: scenario.fail, request_accepted: false }, false, 403);
      }

      if (resource === 'cluster-catalog') return answer(scenario.catalog());

      if (resource === 'provider-templates' && call.method === 'POST') {
        return answer({ id: 'tpl-imported' }, true, 201);
      }
      if (resource === 'provider-templates' && id) {
        return answer({
          files: {
            'swarm/config.yaml': 'swarm:\n  name: fixture\n  secrets: "***"\n',
            'swarm/dns.yaml': 'provider: fixture\napi_key: "***"\n',
          },
        });
      }

      if (resource === 'clusters' && call.method === 'POST') {
        const body = call.body ? JSON.parse(call.body) : {};
        /* The configured refusal, for the states a creation can be refused
         * in: `rejected` is refused before acceptance and therefore clears
         * the stored request, `uncertain` is not. */
        if (outcome === 'rejected') {
          return answer({
            error: 'PROJECT_QUOTA_EXCEEDED: the request would exceed the project quota.',
            request_accepted: false,
          }, false, 409);
        }
        if (outcome === 'uncertain') {
          return answer({
            error: 'The SPVM API did not answer in time.',
            request_accepted: true,
          }, false, 503);
        }
        return answer({ id: body.request_id }, true, 202);
      }

      if (resource === 'operations' && id) {
        if (outcome === 'review') {
          return answer({
            node: 'fixture-cluster',
            status: 'REVIEW_REQUIRED',
            phase: 'SEED_ATTESTATION',
            error: 'The seed measurement did not match the registered release.',
          });
        }
        if (outcome === 'rolled-back') {
          return answer({
            node: 'fixture-cluster', status: 'DELETED', phase: 'ROLLED_BACK', progress: [],
          });
        }
        if (outcome === 'settled') {
          return answer(Object.assign({ node: 'fixture-cluster' }, PHASES[PHASES.length - 1]));
        }
        const seen = observed.get(id) || 0;
        observed.set(id, seen + 1);
        const step = PHASES[Math.min(seen, PHASES.length - 1)];
        return answer(Object.assign({ node: 'fixture-cluster' }, step));
      }

      return answer({ error: 'unknown SPVM operation' }, false, 404);
    };
  }

  return {
    ZONE,
    LONG_NAME,
    SCENARIOS,
    PHASES,
    catalog,
    templates,
    images,
    profiles,
    hosts,
    publication,
    fakeFetch,
  };
});
