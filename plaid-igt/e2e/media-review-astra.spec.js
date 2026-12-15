import { metadataOps, ROLES, TASKS } from '@larc-iu/plaid-client';
import { test, expect, seedAuth } from './fixtures.js';
import { roleOf } from './fixtureProject.js';
import { mediaProject, storedSegments, timelineAt, openMedia } from './mediaFixture.js';

// The outside review of the Media tab (round 2026-12-12), its S findings and
// the cheap others, with real pointer and key events against the core.

const ready = (page) =>
  expect
    .poll(() => page.evaluate(() => document.querySelector('audio, video')?.readyState ?? 0), {
      timeout: 20000,
    })
    .toBeGreaterThan(1);
// A click on the timeline moves the playhead, and the player takes it a
// moment later: a key pressed before then acts where the playhead was.
const seekedTo = (page, t) =>
  expect
    .poll(() => page.evaluate(() => document.querySelector('audio, video')?.currentTime ?? -1))
    .toBeCloseTo(t, 0);
const keptRegions = async (client, documentId) =>
  ((await client.documents.get(documentId)).metadata || {}).speechDetection?.regions ?? null;
// What each task's service here makes: a transcriber that finds its own
// segments, and a speech detector.
const WRITES = {
  [TASKS.TRANSCRIBE]: ['segments', 'transcript'],
  [TASKS.DETECT_SPEECH]: ['segments'],
};
// A service on the project, online before the page asks for it.
const serve = async (client, projectId, service, handler, task) => {
  const reg = client.messages.serve(projectId, service, handler, {
    tasks: [task],
    writes: WRITES[task],
  });
  await expect
    .poll(async () =>
      (await client.messages.discoverServices(projectId)).some(
        (x) => x.serviceId === service.serviceId && x.online,
      ),
    )
    .toBe(true);
  return reg;
};

// F1: a click on Bo's block selected Ana's row, which has the same times,
// and Alt+Delete deleted Ana's words.
test('a click selects the block clicked among two at the same times, and Alt+Delete deletes it', async ({
  page,
}) => {
  const { client, projectId, documentId } = await mediaProject({
    name: 'astra-same-times',
    body: 'ana words bo words',
    segments: [
      { text: 'ana words', b: 10, e: 12, speaker: 'Ana' },
      { text: 'bo words', b: 10, e: 12, speaker: 'Bo' },
    ],
  });
  await seedAuth(page);
  await openMedia(page, projectId, documentId);
  const bo = page.locator('[data-segment-block]').filter({ hasText: 'bo words' });
  await bo.scrollIntoViewIfNeeded();
  const bb = await bo.boundingBox();
  await page.mouse.click(bb.x + bb.width / 2, bb.y + bb.height / 2);
  await expect(page.locator('[data-segment-id][data-selected] textarea')).toHaveValue('bo words');
  await expect(page.locator('[data-selection-ribbon]')).toHaveAttribute(
    'data-selection-ribbon',
    'segment',
  );
  await page.keyboard.press('Alt+Delete');
  await expect
    .poll(() => storedSegments(client, documentId))
    .toEqual([['ana words', 10, 12, 'Ana']]);
  await client.projects.delete(projectId);
});

// F2: the ribbon's Split cut the stored text, and the blur then saved the
// draft onto the left half.
test("the ribbon's Split saves the draft first and cuts it at the caret", async ({ page }) => {
  const { client, projectId, documentId } = await mediaProject({
    name: 'astra-ribbon-split',
    body: 'red fox',
    segments: [{ text: 'red fox', b: 5, e: 9 }],
  });
  await seedAuth(page);
  await openMedia(page, projectId, documentId);
  await ready(page);
  const tl = await timelineAt(page);
  await page.mouse.click(tl.xAt(7), tl.yIn());
  await seekedTo(page, 7);
  const text = page.getByLabel('Segment 1 text');
  await text.click();
  await page.keyboard.press('Control+Home');
  for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowRight');
  await page.keyboard.type(' swift');
  await page
    .locator('[data-selection-ribbon]')
    .getByRole('button', { name: 'Split', exact: true })
    .click();
  const split = [
    ['red swift', 5, 7, null],
    ['fox', 7, 9, null],
  ];
  await expect.poll(() => storedSegments(client, documentId)).toEqual(split);
  await page.locator('body').click({ position: { x: 2, y: 2 } });
  await page.waitForTimeout(1000);
  expect(await storedSegments(client, documentId)).toEqual(split);
  await client.projects.delete(projectId);
});

// F3: the segment changed while its grip was held (a refused save read the
// document again), and a release without a move wrote the old times back.
test('a still release of a grip writes nothing over a change made meanwhile', async ({ page }) => {
  const { client, projectId, documentId } = await mediaProject({
    name: 'astra-still-grip',
    body: 'xx',
    segments: [{ text: 'xx', b: 4, e: 8 }],
  });
  await seedAuth(page);
  await openMedia(page, projectId, documentId);
  const tl = await timelineAt(page);
  // A speaker typed and not saved: the press on the grip blurs it, and its
  // save, on a version the change below has passed, reads the document again.
  await page.getByLabel('Segment 1 speaker').fill('Kim');
  const raw = await client.documents.get(documentId, true);
  const tlr = raw.textLayers.find((l) => roleOf(l) === ROLES.BASELINE);
  const tok = tlr.tokenLayers.find((l) => roleOf(l) === ROLES.TIME_ALIGNMENT).tokens[0];
  await client.tokens.patchMetadata(tok.id, metadataOps({ timeEnd: 9 }));
  await page.mouse.move(tl.xAt(4) + 1, tl.yIn());
  await page.mouse.down();
  await expect(
    page.getByRole('button', { name: /^Segment 1 end,/ }).filter({ hasText: '0:09.000' }),
  ).toBeVisible({ timeout: 15000 });
  await page.mouse.up();
  await page.waitForTimeout(1500);
  const [[, b, e]] = await storedSegments(client, documentId);
  expect([b, e]).toEqual([4, 9]);
  await client.projects.delete(projectId);
});

// F4: the server took the request, the answer was lost and so was every
// rejoin. The run record went, so a reload could not find the run.
test('a Transcribe request whose answer is lost keeps its run for a reload', async ({ page }) => {
  const { client, projectId, documentId } = await mediaProject({
    name: 'astra-lost-answer',
    body: 'uno',
    seconds: 6,
  });
  const seen = [];
  const reg = await serve(
    client,
    projectId,
    {
      serviceId: `astra-asr-${Date.now().toString(36)}`,
      serviceName: 'Astra ASR',
      description: 'Takes its time.',
    },
    async (data, helper) => {
      seen.push(Date.now());
      await new Promise((r) => setTimeout(r, 15000));
      helper.complete({ documentId, status: 'success', segmentsAdded: 0 });
    },
    TASKS.TRANSCRIBE,
  );
  await seedAuth(page);
  await openMedia(page, projectId, documentId);
  // The request reaches the server from outside the page, and the page sees
  // its connection reset. Every rejoin is reset too.
  await page.route(/\/services\/[^/]+\/requests/, async (route) => {
    const req = route.request();
    fetch(req.url(), { method: req.method(), headers: req.headers(), body: req.postData() }).catch(
      () => {},
    );
    await new Promise((r) => setTimeout(r, 500));
    await route.abort('connectionreset');
  });
  await page.route(/\/service-requests\//, (route) => route.abort('connectionreset'));
  await page.getByRole('button', { name: 'Speech-to-text' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Transcribe', exact: true }).click();
  await expect(dialog.getByRole('alert')).toBeVisible({ timeout: 20000 });
  expect(seen).toHaveLength(1);
  await expect
    .poll(() =>
      page.evaluate((id) => Object.keys(localStorage).some((k) => k.includes(id)), documentId),
    )
    .toBe(true);
  reg.stop();
  await client.projects.delete(projectId).catch(() => {});
});

// F5: a proposal relabelled and typed into made a segment, the row stayed
// (Bo's segment may overlap Ana's proposal), and it took no more typing.
test('a proposal row that stays after its text made a segment takes more typing', async ({
  page,
}) => {
  const { client, projectId, documentId } = await mediaProject({
    name: 'astra-proposal-stays',
    proposals: [{ b: 2, e: 4, speaker: 'Ana' }],
  });
  await seedAuth(page);
  await openMedia(page, projectId, documentId);
  const speaker = page.getByLabel('Proposed segment at 0:02.000, speaker');
  await expect(speaker).toBeVisible({ timeout: 20000 });
  await speaker.fill('Bo');
  await page.keyboard.press('Tab');
  await page.keyboard.type('bo talk');
  await page.keyboard.press('Enter');
  await expect.poll(() => storedSegments(client, documentId)).toEqual([['bo talk', 2, 4, 'Bo']]);
  await expect(page.locator('[data-vad-proposal-row]')).toHaveCount(1);
  await expect(speaker).toHaveValue('Ana');
  const text = page.getByLabel('Proposed segment at 0:02.000, text');
  await expect(text).toHaveValue('');
  await text.click();
  await page.keyboard.type('ana talk');
  await page.keyboard.press('Enter');
  await expect
    .poll(() => storedSegments(client, documentId))
    .toEqual([
      ['ana talk', 2, 4, 'Ana'],
      ['bo talk', 2, 4, 'Bo'],
    ]);
  await client.projects.delete(projectId);
});

// F6: on a WAV too small to print by range, a service's proposals were
// shown and never kept, so a reload had none.
test("a detection service's proposals on a small recording are kept", async ({ page }) => {
  const { client, projectId, documentId } = await mediaProject({
    name: 'astra-small-detect',
    seconds: 20,
  });
  const service = {
    serviceId: `astra-detect-${Date.now().toString(36)}`,
    serviceName: 'Astra detect',
    description: 'Returns two regions.',
  };
  const reg = await serve(
    client,
    projectId,
    service,
    async (data, helper) => {
      helper.complete({
        segments: [
          { timeBegin: 1, timeEnd: 3 },
          { timeBegin: 5, timeEnd: 8 },
        ],
      });
    },
    TASKS.DETECT_SPEECH,
  );
  await seedAuth(page);
  await openMedia(page, projectId, documentId);
  await ready(page);
  // No transcription service here: Transcribe cannot be ticked, and the one
  // list is detection's.
  await page.getByRole('button', { name: 'Speech-to-text' }).click();
  const dialog = page.getByRole('dialog', { name: 'Speech-to-text' });
  await expect(dialog).toContainText('No speech-to-text service is online.');
  await dialog.getByRole('combobox').click();
  await page.getByRole('option', { name: service.serviceName }).click();
  await dialog.getByRole('button', { name: 'Detect', exact: true }).click();
  await expect(page.locator('[data-vad-proposal-row]')).toHaveCount(2, { timeout: 15000 });
  await expect
    .poll(() => keptRegions(client, documentId), { timeout: 15000 })
    .toEqual([1, 3, 5, 8]);
  await page.reload();
  await expect(page.locator('[data-vad-proposal-row]')).toHaveCount(2, { timeout: 20000 });
  reg.stop();
  await client.projects.delete(projectId).catch(() => {});
});

// Manual gap 2: a one-word segment split with S, with nothing kept and no
// print by range, proposed nothing for the half it gave up.
test('S on a one-word segment proposes the half it gives up, and keeps it', async ({ page }) => {
  const { client, projectId, documentId } = await mediaProject({
    name: 'astra-one-word-split',
    body: 'solo',
    segments: [{ text: 'solo', b: 1, e: 5 }],
  });
  await seedAuth(page);
  await openMedia(page, projectId, documentId);
  await ready(page);
  const tl = await timelineAt(page);
  await page.mouse.click(tl.xAt(3), tl.yIn());
  await seekedTo(page, 3);
  await page.keyboard.press('s');
  await expect.poll(() => storedSegments(client, documentId)).toEqual([['solo', 1, 3, null]]);
  await expect(page.locator('[data-vad-proposal-row]')).toHaveCount(1);
  await expect.poll(() => keptRegions(client, documentId), { timeout: 15000 }).toEqual([3, 5]);
  await client.projects.delete(projectId);
});

// F7: All segments, with every proposal typed into, brought them all back.
test('All segments takes the proposals typed into with them', async ({ page }) => {
  const { client, projectId, documentId } = await mediaProject({
    name: 'astra-all-segments',
    proposals: [
      { b: 1, e: 3 },
      { b: 5, e: 7 },
    ],
  });
  await seedAuth(page);
  await openMedia(page, projectId, documentId);
  for (const [time, text, n] of [
    ['0:01.000', 'one', 1],
    ['0:05.000', 'two', 2],
  ]) {
    const box = page.getByLabel(`Proposed segment at ${time}, text`);
    await expect(box).toBeVisible({ timeout: 20000 });
    await box.fill(text);
    await box.press('Enter');
    await expect(page.getByLabel(`Segment ${n} text`)).toHaveValue(text, { timeout: 10000 });
  }
  await expect(page.locator('[data-vad-proposal-row]')).toHaveCount(0);
  await page.getByRole('button', { name: 'Delete segments' }).click();
  const dlg = page.getByRole('alertdialog');
  await dlg.getByLabel('All segments').check();
  await dlg.getByRole('button', { name: /^Delete 2 segments/ }).click();
  await expect.poll(() => storedSegments(client, documentId)).toEqual([]);
  await expect.poll(() => keptRegions(client, documentId)).toEqual(null);
  await page.waitForTimeout(1000);
  await expect(page.locator('[data-vad-proposal-row]')).toHaveCount(0);
  await client.projects.delete(projectId);
});

// F8: Enter in Ana's row went past Bo's, which starts at the same time.
test('Enter steps through rows that start together, each in turn', async ({ page }) => {
  const { client, projectId, documentId } = await mediaProject({
    name: 'astra-enter-crosstalk',
    body: 'aaa bbb ccc',
    segments: [
      { text: 'aaa', b: 10, e: 12, speaker: 'Ana' },
      { text: 'bbb', b: 10, e: 13, speaker: 'Bo' },
      { text: 'ccc', b: 14, e: 15, speaker: 'Ana' },
    ],
  });
  await seedAuth(page);
  await openMedia(page, projectId, documentId);
  const focused = () => page.evaluate(() => document.activeElement.value);
  await page.getByLabel('Segment 1 text').click();
  expect(await focused()).toBe('aaa');
  await page.keyboard.press('Enter');
  await expect.poll(focused).toBe('bbb');
  await page.keyboard.press('Enter');
  await expect.poll(focused).toBe('ccc');
  await client.projects.delete(projectId);
});

const focusedLabel = (page) =>
  page.evaluate(() => document.activeElement?.getAttribute('aria-label') ?? null);

// REV-ASTRAFIX S1: Enter in a proposal left the focus on the page once the
// accept had drawn the proposal as a segment, so what was typed next was lost.
test('Enter, the arrows and Alt+Delete move the focus to the next row, from proposals and segments', async ({
  page,
}) => {
  const { client, projectId, documentId } = await mediaProject({
    name: 'astra-enter-focus',
    body: 'zz',
    segments: [{ text: 'zz', b: 9, e: 10 }],
    proposals: [
      { b: 1, e: 3 },
      { b: 5, e: 7 },
    ],
  });
  await seedAuth(page);
  await openMedia(page, projectId, documentId);
  const first = page.getByLabel('Proposed segment at 0:01.000, text');
  await expect(first).toBeVisible({ timeout: 20000 });
  await first.click();
  await page.keyboard.type('one');
  await page.keyboard.press('Enter');
  // The next row is a proposal.
  await expect.poll(() => focusedLabel(page)).toBe('Proposed segment at 0:05.000, text');
  await page.keyboard.type('two');
  await page.keyboard.press('Enter');
  // The next row is a segment.
  await expect.poll(() => focusedLabel(page)).toBe('Segment 3 text');
  await expect(page.getByLabel('Segment 2 text')).toHaveValue('two');
  // Enter in a segment, the last row: the New segment row.
  await page.keyboard.press('Enter');
  await expect.poll(() => focusedLabel(page)).toBe('New segment text');
  // The arrows, back up through the segments.
  await page.keyboard.press('ArrowUp');
  await expect.poll(() => focusedLabel(page)).toBe('Segment 3 text');
  await page.keyboard.press('Home');
  await page.keyboard.press('ArrowUp');
  await expect.poll(() => focusedLabel(page)).toBe('Segment 2 text');
  // Alt+Delete deletes the row and goes on to the next.
  await page.keyboard.press('Alt+Delete');
  await expect
    .poll(() => storedSegments(client, documentId))
    .toEqual([
      ['one', 1, 3, null],
      ['zz', 9, 10, null],
    ]);
  await expect.poll(() => page.evaluate(() => document.activeElement?.value)).toBe('zz');
  await client.projects.delete(projectId);
});

test('Enter in the last row, a proposal, goes to the New segment row', async ({ page }) => {
  const { client, projectId, documentId } = await mediaProject({
    name: 'astra-enter-last',
    proposals: [{ b: 1, e: 3 }],
  });
  await seedAuth(page);
  await openMedia(page, projectId, documentId);
  const box = page.getByLabel('Proposed segment at 0:01.000, text');
  await expect(box).toBeVisible({ timeout: 20000 });
  await box.click();
  await page.keyboard.type('only');
  await page.keyboard.press('Enter');
  await expect.poll(() => focusedLabel(page)).toBe('New segment text');
  await page.keyboard.type('next');
  await expect(page.getByLabel('New segment text')).toHaveValue('next');
  expect(await storedSegments(client, documentId)).toEqual([['only', 1, 3, null]]);
  await client.projects.delete(projectId);
});

// REV-ASTRAFIX M1 and L1: with Play segment on entry, a row's play button
// entered the row, which played it, and the click then paused it. The trash
// played the row before deleting it.
test("with Play segment on entry, a row's play button plays and its trash plays nothing", async ({
  page,
}) => {
  const { client, projectId, documentId } = await mediaProject({
    name: 'astra-row-buttons',
    body: 'aa bb',
    segments: [
      { text: 'aa', b: 1, e: 4 },
      { text: 'bb', b: 6, e: 9 },
    ],
  });
  await seedAuth(page);
  await openMedia(page, projectId, documentId);
  await ready(page);
  await page.getByLabel('Play segment on entry').check();
  const paused = () => page.evaluate(() => document.querySelector('audio, video').paused);
  await page
    .locator('[data-segment-id]')
    .filter({ has: page.getByLabel('Segment 2 text') })
    .getByRole('button', { name: /^Play/ })
    .click();
  await page.waitForTimeout(500);
  expect(await paused()).toBe(false);
  await page.keyboard.press('Space');
  await expect.poll(paused).toBe(true);
  await page
    .locator('[data-segment-id]')
    .filter({ has: page.getByLabel('Segment 1 text') })
    .getByRole('button', { name: 'Delete segment' })
    .click();
  await expect.poll(() => storedSegments(client, documentId)).toEqual([['bb', 6, 9, null]]);
  await page.waitForTimeout(500);
  expect(await paused()).toBe(true);
  await client.projects.delete(projectId);
});
