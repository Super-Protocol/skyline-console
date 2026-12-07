/* SPDX-License-Identifier: Apache-2.0
 *
 * GPU devices and profiles — the editor inside a host card, on the shared
 * console shell.
 *
 * The contract is unchanged: the same /spvm-api/v1/host-gpus calls, the same
 * change bodies ('profile-label', 'configure', 'discover'), the same exact
 * whole-byte VRAM rule, and the same request ID persisted before the POST and
 * never replayed. Only the markup and the confirmation surface are new, and a
 * write now refuses to submit on a document the shell marked stale.
 */
'use strict';
(() => {
  const requests = window.SpvmResourceRequests;
  const { el, fill } = requests;

  const GIB = 2 ** 30;

  /* Every user-facing string of the GPU editor. `plain` is the exact string
   * this editor passed to window.confirm() before the dialog existed. */
  const COPY = {
    heading: 'GPU devices & profiles',
    undelegated: 'GPU management has not been delegated.',
    intro:
      'The GPU profile name is shared across matching cards on all hosts and is shown in '
      + 'flavors. A profile matches PCI identity, not a minimum VRAM capacity.',
    noDevices: 'No NVIDIA GPU devices detected.',

    profile: 'GPU profile',
    fabricProfile: 'GPU fabric profile',
    fieldProfileName: 'GPU profile name',
    saveName: 'Save name',

    groupSummary: (group) =>
      `${group.id}: ${group.members.length} PCI devices · ${group.topology} · experimental. `
      + `${group.blockers.join(', ') || 'Whole-group allocation only.'}`,

    availabilityLead:
      'Availability and hardware corrections require an empty host. No VM will be stopped or '
      + 'restarted.',
    blocked: (blockers) => `Changes blocked: ${blockers.join(', ')}`,
    useForOpenStack: 'Use for OpenStack',
    deviceGpu: 'GPU',
    devicePci: 'PCI device',
    vramUnknown: 'VRAM unknown',
    advanced: 'Advanced hardware settings',
    advancedLead:
      'Detected automatically; no selection is required. Correct these values only if detection '
      + 'is wrong. Unknown characteristics do not block a standalone GPU.',
    detected: (model, vram, variant, architecture) =>
      `Detected: ${model} · ${vram} · ${variant} · ${architecture}`,
    unknownModel: 'Unknown model',
    unknownVariant: 'variant unknown',
    unknownArchitecture: 'architecture unknown',
    fieldModel: 'Model override (blank = detected)',
    fieldVram: 'VRAM override, GiB (blank = detected)',
    fieldVariant: 'Variant override',
    fieldArchitecture: 'Architecture override',
    useDetected: 'Use detected',

    fabricTitle: 'Experimental NVSwitch fabric',
    fabricLead:
      'Whole group only: 8 matching Hopper SXM GPUs + 4 NVSwitch functions. Software does not '
      + 'change CC/PPCIe mode. Physical fabric acceptance is still required.',
    fabricEnable: 'Enable experimental NVSwitch allocation on this host',
    fabricConfirmed: (group) => `I verified ${group} topology and PPCIe mode on the hardware`,

    applyGpu: 'Apply GPU configuration',
    applyFootnote:
      'Applying changes may briefly restart Nova control services. Descriptive corrections do '
      + 'not change the flavor profile.',
    errorVram: 'VRAM must be positive and express an exact whole byte count.',

    discoveryTitle: 'Hardware discovery',
    discoveryLead:
      'Re-query hardware only on an empty host. This does not change CC mode or device binding.',
    discover: 'Discover hardware again',

    refreshFirst: ' Refresh hosts before another change.',
    inspectBeforeRetry: ' Inspect the same request before retrying.',
    noChange: ' No change was accepted.',
    refreshToInspect: ' Refresh to inspect the same request.',
    savedRequest: 'Saved GPU request requires review.',

    confirmConfigure: (host) => ({
      question: `Apply GPU configuration to ${host}?`,
      lines: [
        'Nova control services may restart briefly, affecting API access cluster-wide.',
        'On failure scheduling quarantine requires manual review.',
      ],
      confirm: 'Apply configuration',
      plain:
        `Apply GPU configuration to ${host}? Nova control services may restart briefly, `
        + 'affecting API access cluster-wide. On failure scheduling quarantine requires manual '
        + 'review.',
    }),
    confirmDiscover: () => ({
      question: 'Query idle GPU hardware with gpu-admin-tools?',
      lines: ['This does not change CC/PPCIe mode.'],
      confirm: 'Query hardware',
      plain: 'Query idle GPU hardware with gpu-admin-tools? This does not change CC/PPCIe mode.',
    }),
  };

  async function api(path, body) {
    const response = await fetch(`/spvm-api/v1/host-gpus${path}`, {
      method: body ? 'POST' : 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
      redirect: 'error',
      ...(body
        ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
        : {}),
    });
    const value = await response.json();
    if (!response.ok) {
      const error = new Error(value.error || 'GPU management unavailable');
      error.notAccepted = value.request_accepted === false;
      throw error;
    }
    return value;
  }

  function classed(tag, className, text) {
    const node = el(tag, text);
    if (className) node.className = className;
    return node;
  }

  /* A button on its own line still belongs in a row of actions: a grid child
   * stretches, and a stretched button reads as a banner. */
  function actions(...children) {
    const row = classed('div', 'sp-acts');
    row.append(...children);
    return row;
  }

  function note(text, tone) {
    const box = classed('p', `sp-note sp-note-flush${tone ? ` ${tone}` : ''}`);
    const glyph = classed('span', 'sp-g', '!');
    glyph.setAttribute('aria-hidden', 'true');
    box.append(glyph, classed('span', null, text));
    return box;
  }

  const vram = (bytes) => (bytes ? `${bytes / GIB} GiB` : COPY.vramUnknown);

  /* A disclosure with a padded body, the shape every nested section of a card
   * uses. */
  function disclosure(title) {
    const details = classed('details', 'sp-more');
    details.append(el('summary', title));
    const body = classed('div', 'sp-card-body');
    details.append(body);
    return { details, body };
  }

  /* ──────────────────────────────────────────────────────────────────────
   * VRAM override — the only arithmetic rule in this file
   * ──────────────────────────────────────────────────────────────────────
   * A blank field means "use what was detected". A value must express an
   * exact whole number of bytes, which is what rejects 1.0000001 GiB.
   * Throws the same message the editor used to throw.
   * ────────────────────────────────────────────────────────────────────── */
  function vramOverride(value) {
    if (!String(value).trim()) return undefined;
    const bytes = Number(value) * GIB;
    if (!Number.isSafeInteger(bytes) || bytes <= 0) throw new Error(COPY.errorVram);
    return bytes;
  }

  function editor(host, error) {
    const { details: section, body: panel } = disclosure(COPY.heading);

    if (!host) {
      panel.append(note(error || COPY.undelegated));
      return section;
    }

    panel.append(classed('p', 'sp-hint', COPY.intro));
    const status = classed('p', 'sp-status');
    status.setAttribute('role', 'status');

    const key = `spvm.hostGpu.${host.host}`;
    let busy = Boolean(sessionStorage.getItem(key));
    const controls = [];
    const update = () => {
      for (const control of controls) {
        control.disabled =
          busy || (control.dataset.discovery === 'true' && host.blockers.length > 0);
      }
    };

    async function poll(id) {
      try {
        const value = await api(`/${encodeURIComponent(id)}`);
        if (!section.isConnected) return;
        status.textContent = `${value.status}: ${value.message || ''}`;
        if (requests.missing(value, status, key)) return;
        if (['SUCCEEDED', 'REFUSED', 'REVIEW_REQUIRED'].includes(value.status)) {
          sessionStorage.removeItem(key);
          status.textContent += COPY.refreshFirst;
        } else {
          setTimeout(() => {
            if (section.isConnected) poll(id);
          }, 5000);
        }
      } catch (error_) {
        status.textContent = error_.message + COPY.inspectBeforeRetry;
      }
    }

    async function submit(change) {
      if (busy || sessionStorage.getItem(key)) return;
      if (!requests.writable(status)) return;
      const body = {
        request_id: crypto.randomUUID(),
        host: host.host,
        generation: host.generation,
        change,
      };
      busy = true;
      sessionStorage.setItem(key, JSON.stringify(body));
      update();
      try {
        const value = await api('', body);
        await poll(value.request_id);
      } catch (error_) {
        if (error_.notAccepted) {
          sessionStorage.removeItem(key);
          busy = false;
          update();
        }
        status.textContent =
          error_.message + (error_.notAccepted ? COPY.noChange : COPY.refreshToInspect);
      }
    }

    if (!host.inventory.devices.length) panel.append(classed('p', 'sp-hint', COPY.noDevices));

    /* Profile names. One row per profile, each saved on its own. */
    for (const profile of Object.values(host.inventory.profiles)) {
      const row = classed('fieldset', 'sp-group sp-panel');
      row.append(
        classed('legend', null, profile.kind === 'fabric' ? COPY.fabricProfile : COPY.profile)
      );
      const name = requests.field({ label: COPY.fieldProfileName, parent: row }).control;
      name.maxLength = 128;
      name.value = profile.display_name;
      const save = classed('button', 'sp-btn sp-btn-sm', COPY.saveName);
      save.type = 'button';
      save.addEventListener('click', () =>
        submit({ kind: 'profile-label', profile: profile.id, label: name.value.trim() })
      );
      controls.push(save);
      row.append(actions(save));
      panel.append(row);
    }

    for (const group of host.inventory.groups) {
      panel.append(note(COPY.groupSummary(group)));
    }

    /* Availability and hardware corrections. */
    const form = el('form');
    const fields = classed('div', 'sp-fields');
    form.append(fields);
    fields.append(classed('p', 'sp-hint', COPY.availabilityLead));
    if (host.blockers.length) fields.append(note(COPY.blocked(host.blockers), 'sp-note-bad'));

    const numberControl = (parent, label, value, detected) => {
      const { control } = requests.field({ label, parent, type: 'number' });
      control.min = '0.000000001';
      control.step = 'any';
      control.value = value ?? '';
      if (detected !== null && detected !== undefined) control.placeholder = String(detected);
      control.dataset.discovery = 'true';
      controls.push(control);
      return control;
    };
    const textControl = (parent, label, value, detected) => {
      const { control } = requests.field({ label, parent });
      control.maxLength = 128;
      control.value = value ?? '';
      if (detected !== null && detected !== undefined) control.placeholder = String(detected);
      control.dataset.discovery = 'true';
      controls.push(control);
      return control;
    };
    const selectControl = (parent, label, value, entries) => {
      const { control } = requests.field({ label, parent, control: 'select' });
      for (const [option, caption] of entries) {
        const node = el('option', caption);
        node.value = option;
        control.append(node);
      }
      control.value = value || '';
      control.dataset.discovery = 'true';
      controls.push(control);
      return control;
    };
    const checkControl = (parent, label, checked) => {
      const { control } = requests.check({ label, checked, parent });
      control.dataset.discovery = 'true';
      controls.push(control);
      return control;
    };

    const cards = host.inventory.devices.map((device) => {
      const row = classed('fieldset', 'sp-group sp-panel');
      row.append(
        classed(
          'legend',
          null,
          device.effective.model || (device.role === 'gpu' ? COPY.deviceGpu : COPY.devicePci)
        )
      );
      row.append(
        classed('p', 'sp-hint', `${device.address} · ${vram(device.effective.memory_bytes)}`)
      );
      const enabled = checkControl(row, COPY.useForOpenStack, device.enabled);
      const overrideControls = {};
      if (device.blocker) row.append(note(device.blocker));
      if (device.role === 'gpu') {
        const { details: advanced, body } = disclosure(COPY.advanced);
        body.append(classed('p', 'sp-hint', COPY.advancedLead));
        body.append(
          classed(
            'p',
            'sp-hint',
            COPY.detected(
              device.detected.model || COPY.unknownModel,
              vram(device.detected.memory_bytes),
              device.detected.variant || COPY.unknownVariant,
              device.detected.architecture || COPY.unknownArchitecture
            )
          )
        );
        const grid = classed('div', 'sp-fields sp-fields-2');
        body.append(grid);
        row.append(advanced);
        overrideControls.model = textControl(
          grid,
          COPY.fieldModel,
          device.overrides.model,
          device.detected.model
        );
        overrideControls.memory = numberControl(
          grid,
          COPY.fieldVram,
          device.overrides.memory_bytes === undefined ? '' : device.overrides.memory_bytes / GIB,
          device.detected.memory_bytes ? device.detected.memory_bytes / GIB : null
        );
        overrideControls.variant = selectControl(grid, COPY.fieldVariant, device.overrides.variant, [
          ['', COPY.useDetected],
          ['pcie', 'PCIe'],
          ['sxm', 'SXM'],
        ]);
        overrideControls.architecture = selectControl(
          grid,
          COPY.fieldArchitecture,
          device.overrides.architecture,
          [
            ['', COPY.useDetected],
            ['hopper', 'Hopper'],
            ['blackwell', 'Blackwell'],
          ]
        );
      }
      fields.append(row);
      return { device, enabled, controls: overrideControls };
    });

    let experimental = null;
    const groups = [];
    if (host.inventory.groups.length) {
      const { details: fabric, body } = disclosure(COPY.fabricTitle);
      body.append(classed('p', 'sp-hint', COPY.fabricLead));
      experimental = checkControl(
        body,
        COPY.fabricEnable,
        host.inventory.experimental_nvswitch
      );
      for (const group of host.inventory.groups) {
        groups.push({
          id: group.id,
          confirmed: checkControl(
            body,
            COPY.fabricConfirmed(group.id),
            group.confirmed && group.mode === 'ppcie'
          ),
        });
      }
      fields.append(fabric);
    }

    const apply = classed('button', 'sp-btn sp-btn-primary', COPY.applyGpu);
    apply.type = 'submit';
    apply.dataset.discovery = 'true';
    controls.push(apply);
    fields.append(actions(apply));
    fields.append(classed('p', 'sp-hint', COPY.applyFootnote));

    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (busy || host.blockers.length) return;
      try {
        const settings = {
          devices: cards.map(({ device, enabled, controls: overrideControls }) => {
            const overrides = { ...device.overrides };
            if (device.role === 'gpu') {
              for (const name of ['model', 'variant', 'architecture']) {
                const value = overrideControls[name].value.trim();
                if (value) overrides[name] = value;
                else delete overrides[name];
              }
              const bytes = vramOverride(overrideControls.memory.value);
              if (bytes === undefined) delete overrides.memory_bytes;
              else overrides.memory_bytes = bytes;
            }
            return { address: device.address, enabled: enabled.checked, overrides };
          }),
          groups: groups.map((group) => ({
            id: group.id,
            confirmed: group.confirmed.checked,
            mode: group.confirmed.checked ? 'ppcie' : 'unknown',
          })),
          experimental_nvswitch: experimental ? experimental.checked : false,
        };
        if (!requests.writable(status)) return;
        if (!(await requests.ask(COPY.confirmConfigure(host.host)))) return;
        if (!requests.live(section)) return;
        if (busy || host.blockers.length) return;
        submit({ kind: 'configure', settings });
      } catch (error_) {
        fill(status, []);
        status.className = 'sp-status';
        status.textContent = error_.message;
      }
    });

    if (host.inventory.devices.length) panel.append(form);

    const discover = classed('button', 'sp-btn sp-btn-sm', COPY.discover);
    discover.type = 'button';
    discover.dataset.discovery = 'true';
    controls.push(discover);
    discover.addEventListener('click', async () => {
      if (!requests.writable(status)) return;
      if (!(await requests.ask(COPY.confirmDiscover()))) return;
      if (!requests.live(section)) return;
      submit({ kind: 'discover' });
    });
    const { details: discovery, body: discoveryBody } = disclosure(COPY.discoveryTitle);
    discoveryBody.append(classed('p', 'sp-hint', COPY.discoveryLead), actions(discover));
    panel.append(discovery, status);
    update();

    const saved = sessionStorage.getItem(key);
    if (saved) {
      section.open = true;
      try {
        poll(JSON.parse(saved).request_id);
      } catch (_) {
        status.textContent = COPY.savedRequest;
      }
    }
    return section;
  }

  window.SpvmGpus = {
    COPY,
    editor,
    vram,
    vramOverride,
    async catalog() {
      return (await api('')).hosts;
    },
  };
})();
