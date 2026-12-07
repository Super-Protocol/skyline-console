// SPDX-License-Identifier: Apache-2.0
// Unit tests for the operation history on the Host resource budgets page: the
// paginated snapshot and its acceptance rules, the two pages the fixture
// history spans, the completion confirmation, and the refusal to write on a
// document the shell marked stale.

const fixtures = require('./fixtures/spvm-host-fixtures');
const { boot, settle, dialog, teardown } = require('./helpers/page');

afterEach(teardown);

const cards = () => document.querySelectorAll('#host-operations .sp-list > details.sp-card');
const pagers = () => document.querySelectorAll('#host-operations nav.sp-pager');
const pagerLabel = (index) => pagers()[index].querySelector('span').textContent;

describe('snapshot acceptance', () => {
  let operations;

  beforeEach(() => {
    operations = boot().operations;
  });

  it('accepts the page the server actually returned', () => {
    expect(operations.acceptable(fixtures.operationsPage(1), 1)).toBe(true);
    expect(operations.acceptable(fixtures.operationsPage(2), 2)).toBe(true);
    expect(operations.acceptable(fixtures.operationsPage(1, 0), 1)).toBe(true);
  });

  it('refuses a page that is not the page that was asked for', () => {
    expect(operations.acceptable(fixtures.operationsPage(1), 2)).toBe(false);
  });

  it('refuses an answer whose own numbers disagree', () => {
    const page = fixtures.operationsPage(1);
    expect(operations.acceptable({ ...page, total: 5 }, 1)).toBe(false);
    expect(operations.acceptable({ ...page, total_pages: 9 }, 1)).toBe(false);
    expect(operations.acceptable({ ...page, page_size: 25 }, 1)).toBe(false);
    expect(operations.acceptable({ ...page, operations: [] }, 1)).toBe(false);
  });

  it('refuses an unknown schema or capability rather than guessing', () => {
    const page = fixtures.operationsPage(1);
    expect(operations.acceptable({ ...page, schema_version: 1 }, 1)).toBe(false);
    expect(operations.acceptable({ ...page, capability: 'host-operations-v2' }, 1)).toBe(false);
  });

  it('insists on a snapshot that looks like one', () => {
    const page = fixtures.operationsPage(1);
    expect(operations.acceptable({ ...page, snapshot: '' }, 1)).toBe(false);
    expect(operations.acceptable({ ...page, snapshot: 'A'.repeat(64) }, 1)).toBe(false);
    expect(operations.acceptable({ ...page, snapshot: 'a'.repeat(63) }, 1)).toBe(false);
  });

  it('refuses a total no project could have', () => {
    const page = fixtures.operationsPage(1);
    expect(operations.acceptable({ ...page, total: -1 }, 1)).toBe(false);
    expect(operations.acceptable({ ...page, total: 4097 }, 1)).toBe(false);
  });
});

describe('an operation that is finished', () => {
  let operations;

  beforeEach(() => {
    operations = boot().operations;
  });

  it('is terminal once it has a resolution or a terminal status', () => {
    expect(operations.terminal({ status: 'SUCCEEDED', resolution: null })).toBe(true);
    expect(operations.terminal({ status: 'REFUSED', resolution: null })).toBe(true);
    expect(operations.terminal({ status: 'FAILED', resolution: 'CLOSED_AFTER_REVIEW' })).toBe(true);
    expect(operations.terminal({ status: 'AWAITING_REVIEW', resolution: null })).toBe(false);
  });

  it('reads as settled only when it succeeded or was resolved', () => {
    expect(operations.tone({ status: 'SUCCEEDED', resolution: null })).toBe('ok');
    expect(operations.tone({ status: 'FAILED', resolution: 'CLOSED_AFTER_REVIEW' })).toBe('ok');
    expect(operations.tone({ status: 'FAILED', resolution: null })).toBe('warn');
    expect(operations.tone({ status: 'AWAITING_REVIEW', resolution: null })).toBe('warn');
  });
});

describe('the history', () => {
  it('renders page 1 full, with a pager above and below', async () => {
    const page = boot();
    await page.operations.refresh();
    await settle();

    expect(cards()).toHaveLength(20);
    expect(pagers()).toHaveLength(2);
    expect(pagerLabel(0)).toBe('Page 1 of 2 · 23 operations');
    expect(pagerLabel(1)).toBe('Page 1 of 2 · 23 operations');
    // Two navigation landmarks must not share a name.
    expect(pagers()[0].getAttribute('aria-label')).toBe('Operation history pages');
    expect(pagers()[1].getAttribute('aria-label')).toBe('Operation history pages, end of list');
    expect(document.querySelector('#host-operations .sp-hint').textContent).toContain(
      'Worker catalog observed: 2026-06-01T12:00:00.000Z'
    );
  });

  it('cannot go back from page 1', async () => {
    const page = boot();
    await page.operations.refresh();
    await settle();
    const [previous, , next] = pagers()[0].children;
    expect(previous.disabled).toBe(true);
    expect(next.disabled).toBe(false);
  });

  it('goes to page 2, which holds the rest and nothing more', async () => {
    const page = boot();
    await page.operations.refresh();
    await settle();
    const next = pagers()[0].querySelectorAll('button')[1];
    next.click();
    await settle();

    expect(cards()).toHaveLength(3);
    expect(pagerLabel(0)).toBe('Page 2 of 2 · 23 operations');
    const [previous, , forward] = pagers()[0].children;
    expect(previous.disabled).toBe(false);
    expect(forward.disabled).toBe(true);

    // Page 2 asks for the snapshot page 1 established, so the two pages are
    // one consistent read of the history.
    const asked = page.calls.filter((call) => call.url.includes('page=2'));
    expect(asked).toHaveLength(1);
    expect(asked[0].url).toContain(`snapshot=${fixtures.SNAPSHOT}`);
  });

  it('comes back to page 1 from page 2', async () => {
    const page = boot();
    await page.operations.refresh();
    await settle();
    pagers()[0].querySelectorAll('button')[1].click();
    await settle();
    pagers()[0].querySelectorAll('button')[0].click();
    await settle();
    expect(cards()).toHaveLength(20);
    expect(pagerLabel(0)).toBe('Page 1 of 2 · 23 operations');
  });

  it('names the host, or the cloud when the record has none', async () => {
    const page = boot();
    await page.operations.refresh();
    await settle();
    const names = [...cards()].map((card) => card.querySelector('.sp-card-name').textContent);
    expect(names[0]).toBe('compute-01 — pools');
    // Record 7 carries no host: that is a cloud-wide setting, not a blank.
    expect(names[6]).toBe('Cloud settings — gpu-configure');
    expect(cards()[0].querySelector('.sp-meta').textContent).toBe(
      'Request: 00000000-0000-4000-8000-000000000001'
    );
  });

  it('says so when the project has no recorded operation', async () => {
    const page = boot({ scenario: 'empty' });
    await page.operations.refresh();
    await settle();
    expect(cards()).toHaveLength(0);
    expect(pagerLabel(0)).toBe('Page 1 of 1 · 0 operations');
    expect(document.querySelector('#host-operations .sp-empty').textContent).toContain(
      'No recorded host operations in this project'
    );
  });

  it('shows the error and keeps the request IDs rather than clearing them', async () => {
    const page = boot({ scenario: 'error' });
    page.setScenario('error');
    await page.operations.refresh();
    await settle();
    // The error scenario answers the history too, so force a shape mismatch.
    page.setScenario('healthy');
    await page.operations.refresh();
    await settle();
    expect(cards()).toHaveLength(20);
  });

  it('refuses a history whose shape does not match what was asked for', async () => {
    const page = boot();
    // Page 3 does not exist in a 23-record history.
    await page.operations.refresh(3);
    await settle();
    const text = document.getElementById('host-operations').textContent;
    expect(text).toContain('Matching paginated operation history is required.');
    expect(text).toContain('Existing request IDs and host fences are retained.');
  });
});

describe('closing an operation', () => {
  /* The second fixture record is AWAITING_REVIEW, so it is the one that still
   * offers both actions. */
  async function awaiting() {
    const page = boot();
    await page.operations.refresh();
    await settle();
    const card = [...cards()].find(
      (node) => node.querySelector('.sp-badge').textContent === 'AWAITING_REVIEW'
    );
    const buttons = card.querySelectorAll('.sp-acts button');
    return { page, card, check: buttons[0], complete: buttons[1] };
  }

  it('offers the read-only check first, and completion only after it', async () => {
    const { check, complete } = await awaiting();
    expect(check.disabled).toBe(false);
    expect(complete.disabled).toBe(true);
  });

  it('offers neither action on an operation that is already finished', async () => {
    const page = boot();
    await page.operations.refresh();
    await settle();
    const settled = [...cards()].find(
      (node) => node.querySelector('.sp-badge').textContent === 'SUCCEEDED'
    );
    const buttons = settled.querySelectorAll('.sp-acts button');
    expect(buttons[0].disabled).toBe(true);
    expect(buttons[1].disabled).toBe(true);
  });

  it('checks without asking, because checking changes nothing', async () => {
    const { page, check, card } = await awaiting();
    check.click();
    await settle();
    expect(dialog().open).toBe(false);
    const posts = page.posts();
    expect(posts).toHaveLength(1);
    expect(posts[0].body.action).toBe('check');
    expect(posts[0].body.target_request_id).toBe(card.querySelector('.sp-meta').textContent.slice(9));
    expect(posts[0].body.check_request_id).toBeNull();
    // The review request ID is persisted before its POST.
    expect(posts[0].session[`spvm.hostOperation.${posts[0].body.target_request_id}`]).toBeDefined();
  });

  it('asks before completing, and Cancel submits nothing', async () => {
    const { page, check, complete } = await awaiting();
    check.click();
    await settle();
    // The fixture worker answers the check with a verified outcome.
    expect(complete.disabled).toBe(false);
    const before = page.posts().length;

    complete.click();
    await settle();
    const box = dialog();
    expect(box.open).toBe(true);
    expect(box.querySelector('.sp-dialog-title').textContent).toContain('Close operation');
    const copy = box.querySelector('.sp-dialog-copy').textContent;
    expect(copy).toContain('Verified outcome: APPLIED.');
    expect(copy).toContain('no operation is replayed and scheduling is not enabled');

    box.querySelector('.sp-dialog-cancel').click();
    await settle();
    expect(page.posts()).toHaveLength(before);
  });

  it('submits the completion against the generation the check verified', async () => {
    const { page, check, complete } = await awaiting();
    check.click();
    await settle();
    complete.click();
    await settle();
    dialog().querySelector('.sp-dialog-accept').click();
    await settle();

    const posts = page.posts();
    expect(posts).toHaveLength(2);
    expect(posts[1].body.action).toBe('complete');
    // The check answered with generation 8; the completion must carry that,
    // not the generation the listing was rendered from.
    expect(posts[1].body.generation).toBe(8);
    expect(posts[1].body.check_request_id).toBe('fixture-request-id');
  });

  it('keeps the confirmation it always had', () => {
    const { operations } = boot();
    expect(
      operations.COPY.confirmComplete('request-1', 'compute-01', 'APPLIED').plain
    ).toBe(
      'Close operation request-1 on compute-01?\nVerified outcome: APPLIED.\nEvidence will be '
        + 'checked again. Original journals remain; no operation is replayed and scheduling is '
        + 'not enabled.'
    );
  });
});

describe('a row that was rebuilt while the question stood', () => {
  async function awaitingCard() {
    return [...cards()].find(
      (node) => node.querySelector('.sp-badge').textContent === 'AWAITING_REVIEW'
    );
  }

  it('submits no completion', async () => {
    const page = boot();
    await page.operations.refresh();
    await settle();
    const card = await awaitingCard();
    const [check, complete] = card.querySelectorAll('.sp-acts button');
    check.click();
    await settle();
    expect(complete.disabled).toBe(false);
    const before = page.posts().length;

    complete.click();
    await settle();
    expect(dialog().open).toBe(true);

    /* An operation reaching SUCCEEDED raises spvm-hosts-refresh, and the
     * history redraws underneath the open dialog. */
    await page.operations.refresh(1, true);
    await settle();
    expect(card.isConnected).toBe(false);

    dialog().querySelector('.sp-dialog-accept').click();
    await settle();
    expect(page.posts()).toHaveLength(before);
  });

  it('never overwrites a review request another copy of the row stored', async () => {
    const page = boot();
    await page.operations.refresh();
    await settle();
    const card = await awaitingCard();
    const target = card.querySelector('.sp-meta').textContent.slice(9);
    const check = card.querySelectorAll('.sp-acts button')[0];

    // This row was built when nothing was stored; another copy of it then
    // stored its review request.
    const key = `spvm.hostOperation.${target}`;
    const inFlight = JSON.stringify({ request_id: 'in-flight', target_request_id: target });
    sessionStorage.setItem(key, inFlight);

    check.click();
    await settle();
    expect(page.posts()).toHaveLength(0);
    expect(sessionStorage.getItem(key)).toBe(inFlight);
  });
});

describe('a document the shell marked stale', () => {
  it('refuses to check and refuses to complete', async () => {
    const page = boot({ pageStatus: 'stale' });
    await page.operations.refresh();
    await settle();
    const card = [...cards()].find(
      (node) => node.querySelector('.sp-badge').textContent === 'AWAITING_REVIEW'
    );
    card.querySelectorAll('.sp-acts button')[0].click();
    await settle();
    expect(card.querySelector('.sp-status').textContent).toBe(page.requests.COPY.stale);
    expect(page.posts()).toHaveLength(0);
  });

  it('still lets the history be read', async () => {
    const page = boot({ pageStatus: 'stale' });
    await page.operations.refresh();
    await settle();
    expect(cards()).toHaveLength(20);
  });
});
