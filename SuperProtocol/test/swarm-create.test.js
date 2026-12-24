// SPDX-License-Identifier: Apache-2.0
// Unit tests for SuperProtocol/assets/swarm-create.js.
//
// What is pinned here is what an operator is harmed by if it breaks: the
// request body and the request-ID semantics of a creation (one ID, stored
// before the POST, resumed by a reload, never replayed), the refusal to
// submit a public creation before publication is configured, the eligibility
// filter that decides which hosts a release may be placed on, and the
// provider-config import checks. The grouping and the wording are covered
// where a wrong string would mislead: the confirmation the dialog replaced
// and the publication sentences are compared character for character.

const page = require('./helpers/create-page');

const {
  boot, settle, dialog, answer, field, setValue, press, submitForm, teardown, fixtures,
} = page;

const PATH = '../assets/swarm-create.js';

/* The pure model, without a page: the script publishes it on window.SPCreate
 * and reads nothing of the document to build it. */
function model() {
  jest.resetModules();
  window.SP_CONSOLE_MANUAL_INIT = true;
  delete window.SPCreate;
  delete window.SPRequestLog;
  // eslint-disable-next-line global-require
  require('../assets/sp-request-log.js');
  // eslint-disable-next-line global-require
  require(PATH);
  return window.SPCreate;
}

/* A File-like object: the import check reads only these three members. */
function file(relative, text, size) {
  return {
    webkitRelativePath: relative,
    size: size === undefined ? text.length : size,
    text: () => Promise.resolve(text),
  };
}

afterEach(teardown);

describe('host eligibility', () => {
  const hosts = fixtures.hosts();

  it('offers a confidential release only the CC-ready hosts', () => {
    const create = model();
    const eligible = create.eligibleHosts(hosts, { release: '0.9.14' });
    expect(eligible.map((host) => host.id)).toEqual(['cc-a', 'cc-b']);
  });

  it('offers a debug release every host that reports the debug trait', () => {
    const create = model();
    const eligible = create.eligibleHosts(hosts, { release: '0.9.14-debug' });
    expect(eligible.map((host) => host.id)).toEqual(['cc-a', 'cc-b', 'lab-c']);
  });

  it('treats a missing or malformed image as not a debug release', () => {
    const create = model();
    expect(create.isDebugRelease(null)).toBe(false);
    expect(create.isDebugRelease({})).toBe(false);
    expect(create.isDebugRelease({ release: 42 })).toBe(false);
  });

  it('reports which nodes lose an explicit host, and never reports Auto', () => {
    const create = model();
    const eligible = create.eligibleHosts(hosts, { release: '0.9.14' });
    expect(create.droppedHosts(['cc-a', '', 'lab-c'], eligible)).toEqual([2]);
    expect(create.droppedHosts(['', '', ''], eligible)).toEqual([]);
  });
});

describe('publication', () => {
  it('is ready only when the publisher is ENABLED with no blocker', () => {
    const create = model();
    const enabled = create.publicationState(
      { publication: fixtures.publication('ENABLED') }, 'public'
    );
    expect(enabled.ready).toBe(true);
    expect(enabled.note).toBe(
      'Publication configured; Swarm DNS and public HTTPS will be checked after VM readiness.'
    );

    const blocked = create.publicationState(
      { publication: fixtures.publication('ENABLED', ['INGRESS_NOT_READY']) }, 'public'
    );
    expect(blocked.ready).toBe(false);
    expect(blocked.blockers).toEqual(['INGRESS_NOT_READY']);
  });

  it('keeps the sentences of the page it replaces', () => {
    const create = model();
    expect(create.publicationState({ publication: null }, 'none').note)
      .toBe('Public UI will not be published.');
    expect(create.publicationState({ publication: null }, 'public').note)
      .toBe('Public UI publication is not configured. Open General settings or explicitly '
        + 'choose no publication.');
    expect(create.publicationState(
      { publication: null, publication_error: 'Publication settings unavailable.' }, 'public'
    ).note).toBe('Publication settings unavailable.');
  });

  it('answers ready for a configured publisher even when none was chosen', () => {
    const create = model();
    const state = create.publicationState(
      { publication: fixtures.publication('ENABLED') }, 'none'
    );
    expect(state.ready).toBe(true);
    expect(state.note).toBe('Public UI will not be published.');
  });
});

describe('the submit gate', () => {
  const ok = {
    busy: false,
    editorOpen: false,
    pageStatus: 'current',
    templates: 2,
    images: 2,
    profiles: 3,
    mode: 'public',
    publicationReady: true,
  };

  it('allows a complete form', () => {
    expect(model().submitGate(ok)).toBe(true);
  });

  it('refuses every state the page this replaces refused', () => {
    const create = model();
    expect(create.submitGate({ ...ok, busy: true })).toBe(false);
    expect(create.submitGate({ ...ok, editorOpen: true })).toBe(false);
    expect(create.submitGate({ ...ok, templates: 0 })).toBe(false);
    expect(create.submitGate({ ...ok, images: 0 })).toBe(false);
    expect(create.submitGate({ ...ok, profiles: 0 })).toBe(false);
    expect(create.submitGate({ ...ok, publicationReady: false })).toBe(false);
  });

  it('refuses a document the shell found stale', () => {
    expect(model().submitGate({ ...ok, pageStatus: 'stale' })).toBe(false);
  });

  it('allows an unpublished creation while publication is unconfigured', () => {
    expect(model().submitGate({ ...ok, mode: 'none', publicationReady: false })).toBe(true);
  });
});

describe('suggested DNS names', () => {
  it('follows the cluster name while both fields are automatic', () => {
    const create = model();
    expect(create.suggestDomains({
      name: 'alpha',
      suffix: 'swarm.example.invalid',
      swarm_domain: '',
      pki_domain: '',
      automatic: { swarm_domain: true, pki_domain: true },
    })).toEqual({
      swarm_domain: 'alpha.swarm.example.invalid',
      pki_domain: 'ca.alpha.swarm.example.invalid',
    });
  });

  it('preserves an edited Swarm name and derives the PKI name from it', () => {
    const create = model();
    expect(create.suggestDomains({
      name: 'alpha',
      suffix: 'swarm.example.invalid',
      swarm_domain: 'edited.swarm.example.invalid',
      pki_domain: '',
      automatic: { swarm_domain: false, pki_domain: true },
    })).toEqual({
      swarm_domain: 'edited.swarm.example.invalid',
      pki_domain: 'ca.edited.swarm.example.invalid',
    });
  });

  it('preserves an edited PKI name', () => {
    const create = model();
    expect(create.suggestDomains({
      name: 'alpha',
      suffix: 'swarm.example.invalid',
      swarm_domain: '',
      pki_domain: 'pki.swarm.example.invalid',
      automatic: { swarm_domain: true, pki_domain: false },
    }).pki_domain).toBe('pki.swarm.example.invalid');
  });

  it('suggests nothing without a name or a template', () => {
    const create = model();
    const automatic = { swarm_domain: true, pki_domain: true };
    expect(create.suggestDomains({
      name: '', suffix: 'swarm.example.invalid', swarm_domain: '', pki_domain: '', automatic,
    })).toEqual({ swarm_domain: '', pki_domain: '' });
    expect(create.suggestDomains({
      name: 'alpha', suffix: '', swarm_domain: '', pki_domain: '', automatic,
    })).toEqual({ swarm_domain: '', pki_domain: '' });
  });
});

describe('the creation body', () => {
  it('carries exactly the keys the endpoint takes', () => {
    const body = model().creationBody({
      template: 'tpl-1',
      name: 'alpha',
      image: 'img-1',
      profiles: ['flv-1', 'flv-1', 'flv-2'],
      hosts: ['cc-a'],
      requestId: 'request-1',
      publication_mode: 'public',
      swarm_domain: '  Alpha.Swarm.Example.Invalid  ',
      pki_domain: '',
    });
    expect(Object.keys(body).sort()).toEqual([
      'hosts', 'image', 'name', 'pki_domain', 'profiles', 'publication_mode', 'request_id',
      'swarm_domain', 'template',
    ]);
    /* One entry per node, blank for Auto, and the domains lower-cased and
     * trimmed exactly as the page this replaces sent them. */
    expect(body.hosts).toEqual(['cc-a', '', '']);
    expect(body.swarm_domain).toBe('alpha.swarm.example.invalid');
    expect(body.pki_domain).toBe('');
  });

  it('leaves the marketplace callbacks out when the operator named none', () => {
    const create = model();
    expect(create.marketplaceRedirects('')).toEqual([]);
    expect(create.marketplaceRedirects(undefined)).toEqual([]);
    expect(create.marketplaceRedirects('  \n \n')).toEqual([]);
    const body = create.creationBody({
      template: 'tpl-1', name: 'alpha', image: 'img-1', profiles: ['flv-1'], hosts: [],
      requestId: 'request-1', publication_mode: 'none', swarm_domain: '', pki_domain: '',
      marketplace_redirects: '\n  \n',
    });
    expect(Object.keys(body)).not.toContain('marketplace_redirects');
  });

  it('carries the marketplace callbacks as one trimmed line each', () => {
    const create = model();
    expect(create.marketplaceRedirects(
      ' https://a.example.invalid/oauth/callback \n\nhttps://b.example.invalid/oauth/callback\n'
      + 'https://a.example.invalid/oauth/callback\n',
    )).toEqual([
      'https://a.example.invalid/oauth/callback',
      'https://b.example.invalid/oauth/callback',
    ]);
    const body = create.creationBody({
      template: 'tpl-1', name: 'alpha', image: 'img-1', profiles: ['flv-1'], hosts: [],
      requestId: 'request-1', publication_mode: 'none', swarm_domain: '', pki_domain: '',
      marketplace_redirects: 'https://a.example.invalid/oauth/callback\n',
    });
    expect(body.marketplace_redirects).toEqual(['https://a.example.invalid/oauth/callback']);
  });

  it('copies the profile list rather than aliasing it', () => {
    const profiles = ['flv-1', 'flv-1', 'flv-1'];
    const body = model().creationBody({
      template: 'tpl-1', name: 'alpha', image: 'img-1', profiles, hosts: [],
      requestId: 'request-1', publication_mode: 'none', swarm_domain: '', pki_domain: '',
    });
    profiles.push('flv-2');
    expect(body.profiles).toHaveLength(3);
  });
});

describe('the progress row', () => {
  it('keeps the server status and phase verbatim in the lead', () => {
    const create = model();
    const entry = create.progressEvent(
      { node: 'alpha', status: 'RUNNING', phase: 'JOINING', progress: [] }, 'request-1'
    );
    expect(entry.lead).toBe('RUNNING · JOINING');
    expect(entry.tone).toBe('wait');
    expect(entry.requestId).toBe('request-1');
  });

  it('calls a phase the server did not name Starting, as the old page did', () => {
    expect(model().progressEvent({ status: 'ACCEPTED' }, 'request-1').lead)
      .toBe('ACCEPTED · Starting');
  });

  it('collapses a poll that reports no change and keeps one that does', () => {
    const create = model();
    const first = create.progressEvent(
      { status: 'RUNNING', phase: 'JOINING', progress: [{ role: 'seed', status: 'ACTIVE' }] },
      'request-1'
    );
    const same = create.progressEvent(
      { status: 'RUNNING', phase: 'JOINING', progress: [{ role: 'seed', status: 'ACTIVE' }] },
      'request-1'
    );
    const moved = create.progressEvent(
      { status: 'RUNNING', phase: 'JOINING', progress: [{ role: 'seed', status: 'ACTIVE', readiness: 'READY' }] },
      'request-1'
    );
    expect(first.dedupe).toBe(same.dedupe);
    expect(first.dedupe).not.toBe(moved.dedupe);
    expect(window.SPRequestLog.append([first], same)).toHaveLength(1);
    expect(window.SPRequestLog.append([first], moved)).toHaveLength(2);
  });

  it('reports the published URL, the review reason and the rollback', () => {
    const create = model();
    const published = create.progressEvent(
      { status: 'SUCCEEDED', phase: 'PUBLISHED', publication: 'UI_READY', url: 'https://x.invalid/' },
      'request-1'
    );
    expect(published.tone).toBe('ok');
    expect(published.body).toContain('Public Swarm UI is ready: https://x.invalid/');

    const unpublished = create.progressEvent({ status: 'SUCCEEDED', phase: 'READY' }, 'request-1');
    expect(unpublished.body)
      .toContain('Instances are ready. No public UI publication was requested.');

    const review = create.progressEvent(
      { status: 'REVIEW_REQUIRED', phase: 'SEED_ATTESTATION', error: 'measurement mismatch' },
      'request-1'
    );
    expect(review.tone).toBe('bad');
    expect(review.body).toContain('measurement mismatch');

    const rolled = create.progressEvent({ status: 'DELETED', phase: 'ROLLED_BACK' }, 'request-1');
    expect(rolled.tone).toBe('bad');
    expect(rolled.body).toContain('No resources have been created.');
  });
});

describe('the provider-config import', () => {
  it('accepts a directory that carries the required file', async () => {
    const create = model();
    const files = await create.collectFiles([
      file('bundle/swarm/config.yaml', 'swarm: {}\n'),
      file('bundle/authorized_keys', 'ssh-ed25519 AAAA\n'),
    ]);
    expect(Object.keys(files).sort()).toEqual(['authorized_keys', 'swarm/config.yaml']);
  });

  it('refuses a directory without swarm/config.yaml', async () => {
    const create = model();
    await expect(create.collectFiles([file('bundle/swarm/other.yaml', 'a: 1\n')]))
      .rejects.toThrow('The directory must contain swarm/config.yaml.');
  });

  it('refuses a second root, a path escape, an unsupported type and a duplicate',
    async () => {
      const create = model();
      const cases = [
        [file('a/swarm/config.yaml', 'x\n'), file('b/swarm/extra.yaml', 'x\n')],
        [file('a/../swarm/config.yaml', 'x\n')],
        [file('a/swarm/config.yaml', 'x\n'), file('a/swarm/binary.tar', 'x\n')],
        [file('a/swarm/config.yaml', 'x\n'), file('a/swarm/config.yaml', 'x\n')],
        [file('a/swarm/config.yaml', 'x\n', 65537)],
      ];
      for (const chosen of cases) {
        // eslint-disable-next-line no-await-in-loop
        await expect(create.collectFiles(chosen)).rejects.toThrow(
          'Unsupported provider file path/type or directory size.'
        );
      }
    });

  it('refuses a directory over the total size, counting as it reads', async () => {
    const create = model();
    await expect(create.collectFiles([
      file('a/swarm/config.yaml', 'x\n', 60000),
      file('a/swarm/b.yaml', 'x\n', 60000),
      file('a/swarm/c.yaml', 'x\n', 60000),
      file('a/swarm/d.yaml', 'x\n', 60000),
      file('a/swarm/e.yaml', 'x\n', 60000),
      file('a/swarm/f.yaml', 'x\n', 60000),
      file('a/swarm/g.yaml', 'x\n', 60000),
      file('a/swarm/h.yaml', 'x\n', 60000),
      file('a/swarm/i.yaml', 'x\n', 60000),
    ])).rejects.toThrow('Unsupported provider file path/type or directory size.');
  });

  it('marks every refusal as never accepted, so no review is implied', async () => {
    const create = model();
    const error = await create.collectFiles([file('a/swarm/other.yaml', 'x\n')]).catch((e) => e);
    expect(error.requestAccepted).toBe(false);
  });

  it('keeps the template-name and file-count rule of the page it replaces', () => {
    const create = model();
    expect(create.templateDraftValid('production', 1)).toBe(true);
    expect(create.templateDraftValid('Production', 1)).toBe(false);
    expect(create.templateDraftValid('-production', 1)).toBe(false);
    expect(create.templateDraftValid('production', 0)).toBe(false);
    expect(create.templateDraftValid('production', 33)).toBe(false);
  });
});

describe('the confirmation', () => {
  it('asks the question the confirm() it replaced asked, character for character', () => {
    const create = model();
    expect(create.COPY.confirmQuestion('alpha', 3)).toBe('Create alpha with 3 new VMs?');
  });
});

describe('the page', () => {
  it('keeps provider actions and their panels next to the provider selection', async () => {
    await boot();
    const selection = field('template').closest('.sp-field');
    expect(selection.contains(field('view-template'))).toBe(true);
    expect(selection.contains(field('new-template'))).toBe(true);
    expect(selection.nextElementSibling).toBe(field('template-editor'));
    expect(field('template-editor').nextElementSibling).toBe(field('template-preview'));
  });

  it('starts with three nodes, a ready status and an armed submit', async () => {
    const view = await boot();
    expect(view.nodes()).toHaveLength(3);
    expect(view.status()).toBe('Ready. No resources have been created.');
    expect(field('submit').disabled).toBe(false);
    expect(view.log()).toEqual([]);
    expect(document.querySelectorAll('#rules > div')).toHaveLength(4);
  });

  it('shows the resources of the chosen flavor next to the field', async () => {
    await boot();
    expect(field('node-0-hint').textContent)
      .toBe('8 vCPU · 32 GiB RAM · 200 GiB state · 0 GPU');
    setValue('node-0', 'flv-3');
    expect(field('node-0-hint').textContent)
      .toBe('16 vCPU · 128 GiB RAM · 400 GiB state · 1 H100 80GB');
  });

  it('reports how many reported hosts the chosen release is eligible for', async () => {
    const view = await boot();
    expect(view.placement())
      .toContain('Eligible compute hosts for the chosen release: 2 of 3 reported.');
    setValue('image', 'img-2');
    expect(view.placement())
      .toContain('Eligible compute hosts for the chosen release: 3 of 3 reported.');
  });

  it('says so when the host catalog is unavailable, and offers Auto only', async () => {
    const view = await boot({ scenario: 'capacity' });
    expect(view.placement())
      .toContain('Compute host inventory is unavailable or stale. Retry shortly.');
    expect([...field('host-0').options].map((option) => option.value)).toEqual(['']);
  });

  it('tells the operator which explicit host a release change cleared', async () => {
    const view = await boot();
    setValue('image', 'img-2');
    setValue('host-0', 'lab-c');
    expect(field('host-0-hint').textContent)
      .toBe('An explicit host must fit the entire VM; no fallback to another host is used.');
    setValue('image', 'img-1');
    expect(view.placement()).toContain('the explicit host was cleared for Seed');
    expect(field('host-0').value).toBe('');
  });

  it('refuses a public creation before publication is configured, and lists the blockers',
    async () => {
      const view = await boot({ scenario: 'blocked' });
      expect(field('submit').disabled).toBe(true);
      expect(view.publication()).toContain('Public UI publication is not configured.');
      expect(view.publication()).toContain('INGRESS_NOT_READY');
      expect(view.publication()).toContain('Publisher status: NOT_CONFIGURED');
      /* The default is public; choosing none explicitly is what unblocks it,
       * which is the rule the page this replaces had. */
      setValue('publication-mode', 'none');
      expect(field('submit').disabled).toBe(false);
      expect(view.publication()).toContain('Public UI will not be published.');
    });

  it('says what is missing when nothing is enrolled', async () => {
    const view = await boot({ scenario: 'empty' });
    expect(view.status()).toContain('No approved creation configuration, SPVM image or measured '
      + 'flavor is available to this user.');
    expect(field('submit').disabled).toBe(true);
  });

  it('asks for a sign-in when the catalog cannot be read', async () => {
    const view = await boot({ scenario: 'error' });
    expect(view.status()).toContain('Sign in to Skyline and retry.');
  });

  it('adds and removes nodes within the limits the endpoint enforces', async () => {
    const view = await boot();
    expect(view.nodes()[0].querySelector('legend').textContent).toBe('Seed');
    expect(view.nodes()[1].querySelector('legend').textContent).toBe('Join 1');
    /* The first three nodes have no Remove: three is the minimum. */
    expect(view.nodes().map((node) => Boolean(node.querySelector('button'))))
      .toEqual([false, false, false]);
    press('add-node');
    expect(view.nodes()).toHaveLength(4);
    for (let node = 4; node < 16; node += 1) press('add-node');
    expect(view.nodes()).toHaveLength(16);
    expect(field('add-node').disabled).toBe(true);
    view.nodes()[15].querySelector('button').dispatchEvent(new window.Event('click', { bubbles: true }));
    expect(view.nodes()).toHaveLength(15);
    expect(field('add-node').disabled).toBe(false);
  });

  it('cannot be submitted while a provider template is being imported', async () => {
    await boot();
    press('new-template');
    expect(field('submit').disabled).toBe(true);
    press('cancel-template');
    expect(field('submit').disabled).toBe(false);
  });
});

describe('creating a cluster', () => {
  async function ready(options) {
    const view = await boot(options);
    setValue('name', 'alpha');
    return view;
  }

  it('sends nothing at all when the confirmation is cancelled', async () => {
    const view = await ready();
    submitForm();
    await settle();
    expect(dialog().open).toBe(true);
    answer('cancel');
    await settle();
    expect(view.creations()).toHaveLength(0);
    expect(view.stored()).toBeNull();
    expect(view.log()[0]).toContain('Creation cancelled');
  });

  it('sends one request, with the ID stored before the POST', async () => {
    const view = await ready({ outcome: 'settled' });
    submitForm();
    await settle();
    answer('confirm');
    await settle();

    const posts = view.creations();
    expect(posts).toHaveLength(1);
    expect(posts[0].body).toEqual({
      template: 'tpl-1',
      name: 'alpha',
      image: 'img-1',
      profiles: ['flv-1', 'flv-1', 'flv-1'],
      request_id: page.REQUEST_ID,
      publication_mode: 'public',
      hosts: ['', '', ''],
      swarm_domain: 'alpha.swarm.example.invalid',
      pki_domain: 'ca.alpha.swarm.example.invalid',
    });
    /* The stored request is what a reload resumes, so it has to be there
     * before the request leaves, not after it is answered. */
    expect(JSON.parse(posts[0].session['spvm.pendingClusterCreation.v1']).request_id)
      .toBe(page.REQUEST_ID);
  });

  it('sends and confirms the marketplace callbacks the operator typed', async () => {
    const view = await ready({ outcome: 'settled' });
    setValue('marketplace-redirects',
      'https://marketplace.demo.example.invalid/oauth/callback\n\n'
      + ' https://marketplace.other.example.invalid/oauth/callback ');
    submitForm();
    await settle();
    /* The cloud's callbacks cannot be changed after birth, so the question
       has to name them before the operator answers it. */
    expect(dialog().textContent).toContain(
      'Marketplace callbacks: https://marketplace.demo.example.invalid/oauth/callback, '
      + 'https://marketplace.other.example.invalid/oauth/callback',
    );
    answer('confirm');
    await settle();
    expect(view.creations()[0].body.marketplace_redirects).toEqual([
      'https://marketplace.demo.example.invalid/oauth/callback',
      'https://marketplace.other.example.invalid/oauth/callback',
    ]);
  });

  it('asks and sends nothing about marketplaces when none is named', async () => {
    const view = await ready({ outcome: 'settled' });
    submitForm();
    await settle();
    expect(dialog().textContent).not.toContain('Marketplace callbacks');
    answer('confirm');
    await settle();
    expect(Object.keys(view.creations()[0].body)).not.toContain('marketplace_redirects');
  });

  it('reports progress in the request log and clears the request when it settles', async () => {
    const view = await ready({ outcome: 'settled' });
    submitForm();
    await settle();
    answer('confirm');
    await settle();
    expect(view.log()[1]).toContain('Creation requested');
    expect(view.log()[0]).toContain('SUCCEEDED · PUBLISHED');
    expect(view.log()[0]).toContain('Public Swarm UI is ready');
    expect(view.log()[0]).toContain(page.REQUEST_ID);
    expect(view.stored()).toBeNull();
    /* A completed form is not re-armed: a second click must not launch a
     * second cluster, which is what the page this replaces guaranteed. */
    expect(field('submit').disabled).toBe(true);
  });

  it('keeps polling the same operation while it is running', async () => {
    jest.useFakeTimers();
    const view = await ready();
    submitForm();
    await settle();
    answer('confirm');
    await settle();
    expect(view.log()[0]).toContain('RUNNING · LAUNCHING_SEED');
    jest.advanceTimersByTime(5000);
    await settle();
    expect(view.log()[0]).toContain('RUNNING · JOINING');
    expect(view.creations()).toHaveLength(1);
  });

  it('forgets a request the server refused before acceptance', async () => {
    const view = await ready({ outcome: 'rejected' });
    submitForm();
    await settle();
    answer('confirm');
    await settle();
    expect(view.stored()).toBeNull();
    expect(field('submit').disabled).toBe(false);
    expect(view.log()[0]).toContain('Request rejected before acceptance.');
  });

  it('keeps a request whose outcome is uncertain, and keeps the form shut', async () => {
    const view = await ready({ outcome: 'uncertain' });
    submitForm();
    await settle();
    answer('confirm');
    await settle();
    expect(view.stored().request_id).toBe(page.REQUEST_ID);
    expect(field('submit').disabled).toBe(true);
    expect(view.log()[0]).toContain('Outcome may be uncertain. Reload to check the same request.');
  });

  it('never mints a second ID while this browser holds one', async () => {
    const view = await ready();
    /* Another view of the same tab stored a request between the question and
     * the answer. sessionStorage is read fresh at that point, so the in-memory
     * copy cannot be trusted into a second POST. */
    submitForm();
    await settle();
    sessionStorage.setItem('spvm.pendingClusterCreation.v1', JSON.stringify({
      request_id: '00000000-0000-4000-8000-0000000000ff',
    }));
    answer('confirm');
    await settle();
    expect(view.creations()).toHaveLength(0);
    expect(view.status()).toContain('This browser already has a creation request.');
    expect(view.stored().request_id).toBe('00000000-0000-4000-8000-0000000000ff');
  });
});

describe('a reload while a creation is in flight', () => {
  const stored = {
    template: 'tpl-1',
    name: 'alpha',
    image: 'img-1',
    profiles: ['flv-1', 'flv-1', 'flv-2'],
    request_id: '00000000-0000-4000-8000-0000000000aa',
    publication_mode: 'none',
    hosts: ['cc-a', '', ''],
    swarm_domain: 'alpha.swarm.example.invalid',
    pki_domain: 'ca.alpha.swarm.example.invalid',
    marketplace_redirects: ['https://marketplace.demo.example.invalid/oauth/callback'],
  };

  it('follows the same request without submitting anything', async () => {
    const view = await boot({ stored, outcome: 'settled' });
    expect(view.posts()).toHaveLength(0);
    expect(view.calls().length).toBeGreaterThan(0);
    expect(view.calls().some((call) => call.url.includes('/operations/' + stored.request_id)))
      .toBe(true);
    expect(view.log().join(' ')).toContain('Following the request this browser already made');
  });

  it('restores the form the request was made from', async () => {
    const view = await boot({ stored, outcome: 'settled' });
    expect(field('name').value).toBe('alpha');
    expect(field('publication-mode').value).toBe('none');
    expect(view.nodes()).toHaveLength(3);
    expect(field('node-2').value).toBe('flv-2');
    expect(field('host-0').value).toBe('cc-a');
    expect(field('swarm_domain').value).toBe('alpha.swarm.example.invalid');
    expect(field('marketplace-redirects').value)
      .toBe('https://marketplace.demo.example.invalid/oauth/callback');
  });
});

describe('a page the shell found stale', () => {
  it('offers no submit and sends nothing if one is forced', async () => {
    const view = await boot({ pageStatus: 'stale' });
    setValue('name', 'alpha');
    expect(field('submit').disabled).toBe(true);
    submitForm();
    await settle();
    expect(dialog().open).toBe(false);
    expect(view.creations()).toHaveLength(0);
    expect(view.stored()).toBeNull();
    expect(view.status()).toContain('This page is out of date');
  });

  it('refuses a provider-template import as well', async () => {
    const view = await boot({ pageStatus: 'stale' });
    press('new-template');
    press('save-template');
    await settle();
    expect(view.posts()).toHaveLength(0);
    expect(field('save-template').disabled).toBe(true);
  });

  it('spends no request on a document that is being replaced', async () => {
    const view = await boot({ pageStatus: 'reloading', start: false });
    await view.create.start();
    await settle();
    expect(view.calls()).toHaveLength(0);
  });
});

describe('the review copy', () => {
  const fs = require('fs');
  const path = require('path');

  const read = (file) => fs.readFileSync(path.join(__dirname, file), 'utf8');
  /* Everything from <main> to the dialog: the page itself, without the <head>
   * and without the review chrome above it. */
  const shipped = (html) => html.slice(html.indexOf('  <main>'), html.indexOf('</dialog>'));

  it('is the shipped markup, so a reviewer judges the page and not a copy of it', () => {
    expect(shipped(read('./fixtures/swarm-create-review.html')))
      .toBe(shipped(read('../assets/swarm-create.html')));
  });

  it('declares the page version the shell expects, so the guard stays quiet', () => {
    const declared = /<meta name="sp-page" content="([^"]+)">/
      .exec(read('../assets/swarm-create.html'))[1];
    expect(declared).toBe('swarm-create/2');

    /* The fresh script is the side that holds the expected version; the two
     * have to be bumped together, or every load of this page reads as stale. */
    jest.resetModules();
    window.SP_CONSOLE_MANUAL_INIT = true;
    delete window.SPConsole;
    // eslint-disable-next-line global-require
    require('../assets/sp-shell.js');
    expect(window.SPConsole.expectedVersion('swarm-create')).toBe(2);
  });
});
