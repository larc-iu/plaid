import { test, expect, seedAuth } from './fixtures.js';
import { makeClient, roleOf } from './fixtureProject.js';
import { becomes, chooseFiles, importAll, newElanProject, newPraatProject } from './elanWizard.js';
import { ROLES } from '@larc-iu/plaid-client';

// A tier's speaker is set on the screen, as the code sets it from the file:
// each tier line shows its speaker in a box. Ana's and Ben's turns overlap,
// and a word tier with no "@", no PARTICIPANT and no link has no speaker,
// so its word lands in Ben's shorter turn (the reviewer's M1). Given the
// speaker Ana, the word goes on Ana's sentence. Ana renamed on one tier is
// renamed on every tier line at once (the owner, 2026-12-21), the words
// given Ana with her, and her translation ft@Ana, placed by its times,
// stays on her sentence (the review's MEDIUM-1). After Import the stored
// turns carry the names, Ana's sentence holds the word and the
// translation. The project is deleted afterwards.
//
// ELAN_SPEAKER_SHOTS=<dir> also writes a screenshot of the rename on every
// tier line, the screenshots of the speaker on a two-tier subtitle file
// and a twelve-tier file of two speakers, at 1280 and 1000 wide, and of a
// speaker's box open.

const SHOTS = process.env.ELAN_SPEAKER_SHOTS || null;

const slots = (times) =>
  times.map((ms, i) => `<TIME_SLOT TIME_SLOT_ID="t${i + 1}" TIME_VALUE="${ms}"/>`).join('');
const aligned = (id, from, to, value) =>
  `<ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="${id}" TIME_SLOT_REF1="t${from}" TIME_SLOT_REF2="t${to}"><ANNOTATION_VALUE>${value}</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION>`;
const TURNS = Buffer.from(`<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="t" DATE="2026-01-01T00:00:00Z" VERSION="2.8" FORMAT="2.8">
<HEADER TIME_UNITS="milliseconds"/>
<TIME_ORDER>${slots([0, 4000, 1000, 2000, 1200, 1800])}</TIME_ORDER>
<TIER TIER_ID="tx@Ana" LINGUISTIC_TYPE_REF="utt">${aligned('a1', 1, 2, 'uno dos')}</TIER>
<TIER TIER_ID="tx@Ben" LINGUISTIC_TYPE_REF="utt">${aligned('b1', 3, 4, 'tres')}</TIER>
<TIER TIER_ID="ft@Ana" LINGUISTIC_TYPE_REF="utt">${aligned('f1', 5, 6, 'two')}</TIER>
<TIER TIER_ID="words" LINGUISTIC_TYPE_REF="utt">${aligned('w1', 5, 6, 'dos')}</TIER>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="utt" TIME_ALIGNABLE="true"/>
</ANNOTATION_DOCUMENT>`);

const projects = [];
test.afterAll(async () => {
  for (const id of projects)
    await makeClient()
      .projects.delete(id)
      .catch(() => {});
});

// A tier's speaker as shown, quiet text naming it, and its box, opened by
// pressing that text.
const shown = (page, tier) => page.locator(`button[data-speaker-open][title="Speaker of ${tier}"]`);
const box = (page, tier) => page.getByRole('textbox', { name: `Speaker of ${tier}`, exact: true });
const setSpeaker = async (page, tier, value) => {
  await shown(page, tier).click();
  await box(page, tier).fill(value);
  await box(page, tier).press('Enter');
  await expect(box(page, tier)).toHaveCount(0);
};
const card = (page) => page.locator('section[aria-labelledby="import-card"]');

test('a speaker typed for a tier places its words on that speaker’s sentences, a rename shows on every tier, and both are stored', async ({
  page,
}) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('about:blank');
  await seedAuth(page);
  const pid = await newElanProject(page, `elan speaker ${Date.now()}`);
  projects.push(pid);
  await chooseFiles(page, [{ name: 'turns.eaf', mimeType: 'text/xml', buffer: TURNS }]);
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  await becomes(page, 'tx@').selectOption('sentences');
  await becomes(page, 'words').selectOption('words');
  await becomes(page, 'ft@').selectOption('onSentence');

  // Each tier line its own speaker, the file's, none for words.
  await expect(shown(page, 'tx@Ana')).toHaveAccessibleName('Speaker of tx@Ana: Ana');
  await expect(shown(page, 'tx@Ben')).toHaveAccessibleName('Speaker of tx@Ben: Ben');
  await expect(shown(page, 'words')).toHaveAccessibleName('Speaker of words');
  await expect(shown(page, 'words')).toHaveText('Speaker');
  await expect(card(page)).toContainText('speakers: Ana, Ben');

  // Ben's turn shown: with no speaker the word is his, his text made of it,
  // his typed line kept as a field.
  const preview = page.getByRole('region', { name: 'In Plaid', exact: true });
  await page.getByRole('button', { name: 'Show next sentence', exact: true }).click();
  await expect(page.getByText('Sentence 2 of 2')).toBeVisible();
  await expect(preview).toContainText('dos');

  // Ana's: the word goes on her sentence at once, Ben's is his own line.
  await setSpeaker(page, 'words', 'Ana');
  await expect(preview).not.toContainText('dos');
  await expect(preview).toContainText('tres');
  await expect(preview).not.toContainText('two');
  // Renamed on one tier: on every tier line of Ana's at once, the words
  // given Ana with her, Ben's as he was.
  await setSpeaker(page, 'tx@Ana', 'Ana López');
  await expect(card(page)).toContainText('speakers: Ana López, Ben');
  for (const tier of ['tx@Ana', 'ft@Ana', 'words'])
    await expect(shown(page, tier)).toHaveText('Ana López');
  await expect(shown(page, 'tx@Ben')).toHaveText('Ben');
  // Ben's turn still has neither the word nor Ana's translation.
  await expect(preview).toContainText('tres');
  await expect(preview).not.toContainText('dos');
  await expect(preview).not.toContainText('two');
  await page.getByRole('button', { name: 'Show previous sentence', exact: true }).click();
  await expect(preview).toContainText('two');
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/rename-every-tier-1280.png`, fullPage: true });

  await importAll(page, 1);
  const client = makeClient();
  const [doc] = await client.projects.listDocuments(pid);
  const raw = await client.documents.get(doc.id, true);
  const [layer] = raw.textLayers;
  const chars = [...layer.text.body];
  const turns = layer.tokenLayers
    .find((l) => roleOf(l) === ROLES.TIME_ALIGNMENT)
    .tokens.slice()
    .sort((a, b) => a.metadata.timeBegin - b.metadata.timeBegin)
    .map((t) => [chars.slice(t.begin, t.end).join(''), t.metadata.speaker]);
  expect(turns).toEqual([
    ['uno dos', 'Ana López'],
    ['tres', 'Ben'],
  ]);
  // The word "dos" is a word of Ana's sentence, and Ben's is "tres".
  const words = layer.tokenLayers
    .find((l) => roleOf(l) === ROLES.WORD)
    .tokens.map((t) => chars.slice(t.begin, t.end).join(''));
  expect(words).toContain('tres');
  expect(words.filter((w) => w === 'dos')).toHaveLength(1);
  // Ana's translation is on Ana López's sentence.
  const sentences = layer.tokenLayers.find((l) => roleOf(l) === ROLES.SENTENCE);
  const ft = sentences.spanLayers.find((l) => l.name === 'ft');
  const said = ft.spans.map((sp) => {
    const tok = sentences.tokens.find((t) => t.id === sp.tokens[0]);
    return [chars.slice(tok.begin, tok.end).join('').trim(), sp.value];
  });
  expect(said).toEqual([['uno dos', 'two']]);
});

// A tier pattern of one speaker: tx, wd, mb, ge, ps and ft, each "@" the
// speaker.
const ref = (id, of, v, prev) =>
  `<ANNOTATION><REF_ANNOTATION ANNOTATION_ID="${id}" ANNOTATION_REF="${of}"${prev ? ` PREVIOUS_ANNOTATION="${prev}"` : ''}><ANNOTATION_VALUE>${v}</ANNOTATION_VALUE></REF_ANNOTATION></ANNOTATION>`;
const speakerTiers = (sp, from, to, words) => {
  const s = `s${sp}`;
  const w = words.map((x, i) => ref(`w${sp}${i}`, s, x, i ? `w${sp}${i - 1}` : null)).join('');
  const m = words.map((x, i) => ref(`m${sp}${i}`, `w${sp}${i}`, x)).join('');
  const g = words.map((x, i) => ref(`g${sp}${i}`, `m${sp}${i}`, x.toUpperCase())).join('');
  const p = words.map((x, i) => ref(`p${sp}${i}`, `m${sp}${i}`, 'n')).join('');
  return `<TIER TIER_ID="tx@${sp}" LINGUISTIC_TYPE_REF="utt">${aligned(s, from, to, words.join(' '))}</TIER>
<TIER TIER_ID="wd@${sp}" LINGUISTIC_TYPE_REF="sub" PARENT_REF="tx@${sp}">${w}</TIER>
<TIER TIER_ID="mb@${sp}" LINGUISTIC_TYPE_REF="sub" PARENT_REF="wd@${sp}">${m}</TIER>
<TIER TIER_ID="ge@${sp}" LINGUISTIC_TYPE_REF="assoc" PARENT_REF="mb@${sp}">${g}</TIER>
<TIER TIER_ID="ps@${sp}" LINGUISTIC_TYPE_REF="assoc" PARENT_REF="mb@${sp}">${p}</TIER>
<TIER TIER_ID="ft@${sp}" LINGUISTIC_TYPE_REF="assoc" PARENT_REF="tx@${sp}">${ref(`f${sp}`, s, `${sp} says it`)}</TIER>`;
};
const TWELVE = Buffer.from(`<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="t" DATE="2026-01-01T00:00:00Z" VERSION="2.8" FORMAT="2.8">
<HEADER TIME_UNITS="milliseconds"/>
<TIME_ORDER>${slots([0, 3000, 1500, 4500])}</TIME_ORDER>
${speakerTiers('Ana', 1, 2, ['la', 'casa', 'grande'])}
${speakerTiers('Ben', 3, 4, ['sí', 'claro'])}
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="utt" TIME_ALIGNABLE="true"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="sub" TIME_ALIGNABLE="false" CONSTRAINTS="Symbolic_Subdivision"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="assoc" TIME_ALIGNABLE="false" CONSTRAINTS="Symbolic_Association"/>
</ANNOTATION_DOCUMENT>`);
// Two tiers, one speaker's cues and cues of no speaker, none overlapping.
const VTT = Buffer.from(
  [
    'WEBVTT',
    '1\n00:01.000 --> 00:02.500\n<v Ana>los perros corren',
    '2\n00:03.000 --> 00:04.000\nsí y no',
    '3\n00:05.000 --> 00:06.000\n<v Ana>al final',
    '',
  ].join('\n\n'),
);

test('screenshots of the speaker box', async ({ page }) => {
  test.skip(!SHOTS, 'ELAN_SPEAKER_SHOTS not set');
  test.setTimeout(300_000);
  await page.goto('about:blank');
  await seedAuth(page);
  for (const width of [1280, 1000]) {
    await page.setViewportSize({ width, height: 900 });
    const sub = await newPraatProject(page, `speaker shots vtt ${Date.now()}`);
    projects.push(sub);
    await chooseFiles(page, [{ name: 'talk.vtt', mimeType: 'text/vtt', buffer: VTT }]);
    await page.getByRole('button', { name: 'Next', exact: true }).click();
    await expect(becomes(page, 'Subtitles')).toHaveValue('sentences');
    await page.screenshot({ path: `${SHOTS}/subtitles-${width}.png`, fullPage: true });

    const pid = await newElanProject(page, `speaker shots eaf ${Date.now()}`);
    projects.push(pid);
    await chooseFiles(page, [{ name: 'two.eaf', mimeType: 'text/xml', buffer: TWELVE }]);
    await page.getByRole('button', { name: 'Next', exact: true }).click();
    await becomes(page, 'tx@').selectOption('sentences');
    await becomes(page, 'wd@').selectOption('words');
    await becomes(page, 'mb@').selectOption('morphemes');
    await becomes(page, 'ge@').selectOption('glosses');
    await becomes(page, 'ps@').selectOption('entry');
    await page.screenshot({ path: `${SHOTS}/twelve-${width}.png`, fullPage: true });
    await shown(page, 'wd@Ben').click();
    await box(page, 'wd@Ben').fill('Ben Ortiz');
    await page.screenshot({ path: `${SHOTS}/twelve-open-${width}.png`, fullPage: true });
  }
});
