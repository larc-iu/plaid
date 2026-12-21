import { test, expect, seedAuth } from './fixtures.js';
import { makeClient, roleOf } from './fixtureProject.js';
import { becomes, chooseFiles, fieldName, importAll, newElanProject } from './elanWizard.js';
import { ROLES } from '@larc-iu/plaid-client';

// Speaker edits after a rename, and boxes with text typed when the screen
// is left or Import pressed (the round 19 review's repros). Ana's turn is 0
// to 4000 ms, Ben's 1000 to 2000, Ana's translation ft@Ana 1200 to 1800 and
// a note of no speaker 1300 to 1700, all placed by their times.
// - A note given the name Ana shows after a rename is Ana's, so it follows
//   her next rename and stays on her sentence (MEDIUM-1).
// - Ben renamed Ana is one speaker with her: a name typed on Ben's tier
//   renames both, an emptied box parts them (LOW-3).
// - Import pressed with a speaker box open imports on that press, with what
//   was typed (LOW-2).
// - The browser's Back with a box open keeps what was typed (LOW-1).
// The projects are deleted afterwards.

const slots = (times) =>
  times.map((ms, i) => `<TIME_SLOT TIME_SLOT_ID="t${i + 1}" TIME_VALUE="${ms}"/>`).join('');
const aligned = (id, from, to, value) =>
  `<ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="${id}" TIME_SLOT_REF1="t${from}" TIME_SLOT_REF2="t${to}"><ANNOTATION_VALUE>${value}</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION>`;
const TURNS = Buffer.from(`<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="t" DATE="2026-01-01T00:00:00Z" VERSION="2.8" FORMAT="2.8">
<HEADER TIME_UNITS="milliseconds"/>
<TIME_ORDER>${slots([0, 4000, 1000, 2000, 1200, 1800, 1300, 1700])}</TIME_ORDER>
<TIER TIER_ID="tx@Ana" LINGUISTIC_TYPE_REF="utt">${aligned('a1', 1, 2, 'uno dos')}</TIER>
<TIER TIER_ID="tx@Ben" LINGUISTIC_TYPE_REF="utt">${aligned('b1', 3, 4, 'tres')}</TIER>
<TIER TIER_ID="ft@Ana" LINGUISTIC_TYPE_REF="utt">${aligned('f1', 5, 6, 'two')}</TIER>
<TIER TIER_ID="note" LINGUISTIC_TYPE_REF="utt">${aligned('n1', 7, 8, 'NOTE')}</TIER>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="utt" TIME_ALIGNABLE="true"/>
</ANNOTATION_DOCUMENT>`);

const projects = [];
test.afterAll(async () => {
  for (const id of projects)
    await makeClient()
      .projects.delete(id)
      .catch(() => {});
});

const shown = (page, tier) => page.locator(`button[data-speaker-open][title="Speaker of ${tier}"]`);
const box = (page, tier) => page.getByRole('textbox', { name: `Speaker of ${tier}`, exact: true });
const setSpeaker = async (page, tier, value) => {
  await shown(page, tier).click();
  await box(page, tier).fill(value);
  await box(page, tier).press('Enter');
  await expect(box(page, tier)).toHaveCount(0);
};
const card = (page) => page.locator('section[aria-labelledby="import-card"]');

// Each stored sentence: its text, its turn's speaker and its fields.
const stored = async (pid) => {
  const client = makeClient();
  const [doc] = await client.projects.listDocuments(pid);
  const raw = await client.documents.get(doc.id, true);
  const [layer] = raw.textLayers;
  const chars = [...layer.text.body];
  const turns = layer.tokenLayers.find((l) => roleOf(l) === ROLES.TIME_ALIGNMENT);
  const sentences = layer.tokenLayers.find((l) => roleOf(l) === ROLES.SENTENCE);
  return sentences.tokens.map((s) => [
    chars.slice(s.begin, s.end).join('').trim(),
    turns.tokens.find((t) => t.begin === s.begin)?.metadata?.speaker ?? null,
    sentences.spanLayers
      .flatMap((sl) =>
        sl.spans.filter((sp) => sp.tokens.includes(s.id)).map((sp) => `${sl.name}=${sp.value}`),
      )
      .sort()
      .join(','),
  ]);
};

const start = async (page, name) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('about:blank');
  await seedAuth(page);
  const pid = await newElanProject(page, `${name} ${Date.now()}`);
  projects.push(pid);
  await chooseFiles(page, [{ name: 'turns.eaf', mimeType: 'text/xml', buffer: TURNS }]);
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  await becomes(page, 'tx@').selectOption('sentences');
  await becomes(page, 'ft@').selectOption('onSentence');
  await becomes(page, 'note').selectOption('onSentence');
  return pid;
};

test('a tier given the name a renamed speaker shows follows the next rename, and a merged speaker is renamed whole', async ({
  page,
}) => {
  test.setTimeout(240_000);
  const pid = await start(page, 'elan speaker edits');
  await setSpeaker(page, 'tx@Ana', 'Ana López');
  await setSpeaker(page, 'note', 'Ana López');
  await setSpeaker(page, 'tx@Ana', 'Ana L.');
  for (const tier of ['tx@Ana', 'ft@Ana', 'note'])
    await expect(shown(page, tier)).toHaveText('Ana L.');
  await expect(card(page)).toContainText('speakers: Ana L., Ben');
  // Ben merged into Ana L., then renamed from his tier: both renamed.
  await setSpeaker(page, 'tx@Ben', 'Ana L.');
  await setSpeaker(page, 'tx@Ben', 'Anabel');
  for (const tier of ['tx@Ana', 'tx@Ben', 'ft@Ana', 'note'])
    await expect(shown(page, tier)).toHaveText('Anabel');
  // Emptied on Ben's tier: each its files' name, the note with Ana.
  await setSpeaker(page, 'tx@Ben', '');
  await expect(shown(page, 'tx@Ana')).toHaveText('Ana');
  await expect(shown(page, 'tx@Ben')).toHaveText('Ben');
  await expect(shown(page, 'note')).toHaveText('Ana');
  await setSpeaker(page, 'tx@Ana', 'Ana L.');
  await expect(card(page)).toContainText('speakers: Ana L., Ben');
  await importAll(page, 1);
  expect(await stored(pid)).toEqual([
    ['uno dos', 'Ana L.', 'ft=two,note=NOTE'],
    ['tres', 'Ben', ''],
  ]);
});

test('Import pressed with a box open imports on that press, with what was typed', async ({
  page,
}) => {
  test.setTimeout(240_000);
  const pid = await start(page, 'elan speaker press');
  await shown(page, 'tx@Ben').click();
  await box(page, 'tx@Ben').fill('Benito');
  await fieldName(page, 'ft@').click();
  await fieldName(page, 'ft@').fill('Trans');
  await page.getByRole('button', { name: 'Import 1 document', exact: true }).click();
  await expect(page.getByRole('main').getByText('Import complete')).toBeVisible({
    timeout: 90_000,
  });
  expect(await stored(pid)).toEqual([
    ['uno dos', 'Ana', 'Trans=two'],
    ['tres', 'Benito', 'note=NOTE'],
  ]);
});

test('the browser’s Back with a box open keeps what was typed', async ({ page }) => {
  test.setTimeout(240_000);
  await start(page, 'elan speaker back');
  await shown(page, 'tx@Ben').click();
  await box(page, 'tx@Ben').fill('Benny');
  await page.goBack();
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  await expect(shown(page, 'tx@Ben')).toHaveText('Benny');
  await fieldName(page, 'ft@').click();
  await fieldName(page, 'ft@').fill('Trans2');
  await page.goBack();
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  await expect(fieldName(page, 'ft@')).toHaveValue('Trans2');
});
