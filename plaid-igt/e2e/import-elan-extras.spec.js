import { readFile } from 'node:fs/promises';
import { test, expect, seedAuth } from './fixtures.js';
import { makeClient } from './fixtureProject.js';
import { newElanProject, chooseFiles, becomes, menus, toStructure } from './elanWizard.js';

// What the import says beyond its settings: the Import card's stepper through
// the values not imported and its list of every value, and the drawing and
// In Plaid marking each other's parts. The projects are deleted afterwards.

const SHOTS = process.env.ELAN_EXTRAS_SHOTS || null;
const shoot = async (page, name) => {
  if (!SHOTS) return;
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${SHOTS}/${name}.png` });
};

const WORDS =
  'pues mi amigo dice que los perros grandes duermen siempre debajo del árbol viejo'.split(' ');
const MORPHS = { amigo: ['amig-', 'o'], perros: ['perro', '-s'], duermen: ['duerm', '-en'] };
const GLOSSES = {
  pues: 'well',
  mi: 'my',
  'amig-': 'friend',
  o: 'M',
  dice: 'say.3SG',
  que: 'COMP',
  los: 'DET.PL',
  perro: 'dog',
  '-s': 'PL',
  grandes: 'big',
  duerm: 'sleep',
  '-en': '3PL',
  siempre: 'always',
  debajo: 'under',
  del: 'of.DET',
  árbol: 'tree',
  viejo: 'old',
};

// An .eaf of three sentences of WORDS with morphemes, glosses and a
// translation, and a tier of notes, some of them in the pauses between.
// `extra` adds a tier under tx, so the file has another pattern.
const eaf = ({ extra = false } = {}) => {
  const ref = (id, of, v, prev) =>
    `<ANNOTATION><REF_ANNOTATION ANNOTATION_ID="${id}" ANNOTATION_REF="${of}"${prev ? ` PREVIOUS_ANNOTATION="${prev}"` : ''}><ANNOTATION_VALUE>${v}</ANNOTATION_VALUE></REF_ANNOTATION></ANNOTATION>`;
  const out = { tx: '', wd: '', mb: '', ge: '', ft: '', nt: '', ph: '' };
  const times = [];
  const timed = (id, b, e, v) => {
    times.push(b, e);
    return `<ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="${id}" TIME_SLOT_REF1="t${b}" TIME_SLOT_REF2="t${e}"><ANNOTATION_VALUE>${v}</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION>`;
  };
  for (const s of [0, 1, 2]) {
    const [b, e] = [s * 5000, s * 5000 + 4000];
    out.tx += timed(`s${s}`, b, e, WORDS.join(' '));
    out.ft += ref(
      `f${s}`,
      `s${s}`,
      'Well, my friend says big dogs always sleep under the old tree.',
    );
    out.ph += ref(`p${s}`, `s${s}`, 'checked');
    WORDS.forEach((w, i) => {
      out.wd += ref(`w${s}_${i}`, `s${s}`, w, i ? `w${s}_${i - 1}` : null);
      (MORPHS[w] ?? [w]).forEach((m, k) => {
        out.mb += ref(`m${s}_${i}_${k}`, `w${s}_${i}`, m, k ? `m${s}_${i}_${k - 1}` : null);
        out.ge += ref(`g${s}_${i}_${k}`, `m${s}_${i}_${k}`, GLOSSES[m]);
      });
    });
  }
  out.nt += timed('n0', 1000, 1400, 'nods') + timed('n1', 4300, 4700, 'door slams');
  out.nt += timed('n2', 9200, 9600, 'laughs');
  const slots = [...new Set(times)].sort((a, b) => a - b);
  const tier = (id, type, parent) =>
    `<TIER TIER_ID="${id}" LINGUISTIC_TYPE_REF="${type}"${parent ? ` PARENT_REF="${parent}"` : ''}>${out[id]}</TIER>`;
  return Buffer.from(`<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="t" DATE="2026-01-01T00:00:00Z" VERSION="2.8" FORMAT="2.8">
<HEADER TIME_UNITS="milliseconds"/>
<TIME_ORDER>${slots.map((ms) => `<TIME_SLOT TIME_SLOT_ID="t${ms}" TIME_VALUE="${ms}"/>`).join('')}</TIME_ORDER>
${tier('tx', 'utt')}
${tier('wd', 'sub', 'tx')}
${tier('mb', 'sub', 'wd')}
${tier('ge', 'assoc', 'mb')}
${tier('ft', 'assoc', 'tx')}
${extra ? tier('ph', 'assoc', 'tx') : ''}
${tier('nt', 'utt')}
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="utt" TIME_ALIGNABLE="true"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="sub" TIME_ALIGNABLE="false" CONSTRAINTS="Symbolic_Subdivision"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="assoc" TIME_ALIGNABLE="false" CONSTRAINTS="Symbolic_Association"/>
</ANNOTATION_DOCUMENT>`);
};

const ids = [];
test.afterAll(async () => {
  for (const id of ids)
    await makeClient()
      .projects.delete(id)
      .catch((e) => console.error('cleanup failed:', e.message));
});

// A new project with a.eaf, c.eaf (one pattern) and b.eaf (another) read
// and every tier assigned, the notes to a sentence field.
const open = async (page) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await seedAuth(page);
  ids.push(await newElanProject(page, `elan extras ${Date.now()}`));
  const file = (name, buffer) => ({ name, mimeType: 'text/xml', buffer });
  await chooseFiles(page, [
    file('a.eaf', eaf()),
    file('b.eaf', eaf({ extra: true })),
    file('c.eaf', eaf()),
  ]);
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  await becomes(page, 'tx').selectOption('sentences');
  await becomes(page, 'wd').selectOption('words');
  await becomes(page, 'mb').selectOption('morphemes');
  await becomes(page, 'ge').selectOption('glosses');
  await expect(menus(page, 'nt')).toHaveCount(1);
  await becomes(page, 'nt').selectOption('onSentence');
};

// Whether a box of a tier's line lies between the names and the settings,
// under neither.
const seen = async (page, tier, locator) => {
  const line = page.locator(`[data-drawn-tier="${tier}"] > div`);
  const [at, names, settings] = [
    await locator.boundingBox(),
    await line.first().boundingBox(),
    await line.last().boundingBox(),
  ];
  return at.x >= names.x + names.width - 1 && at.x + at.width <= settings.x + 1;
};

test('the Import card steps through the values not imported, by keyboard too', async ({ page }) => {
  test.setTimeout(120_000);
  await open(page);
  const line = page.locator('[data-lost]');
  const next = page.getByRole('button', { name: 'Show next value not imported' });
  const marked = page.locator('[data-annotation][data-marked]');
  const tip = page.locator('[data-value-tip]:not([data-state="closed"])');
  // Two notes of each of the three files are in the pauses.
  await expect(line).toHaveText('6 not imported');
  await shoot(page, '1-stepper-count');

  await next.focus();
  await page.keyboard.press('Enter');
  await expect(line).toHaveText('Value 1 of 6 not imported');
  await expect(marked).toHaveText('door slams');
  await expect(tip).toHaveText('door slamsNot imported: not inside any sentence.');
  await expect(next).toBeFocused();
  expect(await seen(page, 'nt', marked)).toBe(true);
  await shoot(page, '2-stepper-value-marked');

  await page.keyboard.press('Enter');
  await expect(marked).toHaveText('laughs');
  expect(await seen(page, 'nt', marked)).toBe(true);
  // The other file of the pattern, then the other pattern.
  await page.keyboard.press('Enter');
  await expect(page.getByLabel('File', { exact: true })).toHaveValue('c.eaf');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await expect(line).toHaveText('Value 5 of 6 not imported');
  await expect(page.getByRole('tab', { name: /^Pattern 2/ })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(page.getByLabel('File', { exact: true })).toHaveValue('b.eaf');
  await expect(marked).toHaveText('door slams');
  expect(await seen(page, 'nt', marked)).toBe(true);
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await expect(line).toHaveText('Value 1 of 6 not imported');
  await page.getByRole('button', { name: 'Show previous value not imported' }).click();
  await expect(line).toHaveText('Value 6 of 6 not imported');

  // Pointing at another value shows that one's reason only, and with the
  // focus elsewhere none shows.
  await expect(tip).toHaveCount(1);
  await page.getByLabel('File', { exact: true }).focus();
  await expect(tip).toHaveCount(0);
  await expect(marked).toHaveText('laughs');

  // None left, no stepper.
  await toStructure(page, 1);
  await becomes(page, 'nt').selectOption('out');
  await expect(line).toHaveCount(0);
});

test('the Import card downloads a list of every value', async ({ page }) => {
  test.setTimeout(120_000);
  await open(page);
  const button = page.getByRole('button', { name: 'Download list of values' });
  await button.hover();
  await shoot(page, '3-list-button');
  const [download] = await Promise.all([page.waitForEvent('download'), button.click()]);
  expect(download.suggestedFilename()).toBe('values.csv');
  const bytes = await readFile(await download.path());
  // A byte order mark first, so Excel reads it as UTF-8.
  expect([...bytes.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
  const rows = bytes.toString('utf8').slice(1).trim().split('\r\n');
  expect(rows[0]).toBe('File,Tier,Value,Start,End,Destination,Note');
  // Each file: 3 sentences, 42 words, 51 morphemes, 51 glosses, 3
  // translations and 3 notes, and b.eaf 3 values of ph.
  expect(rows).toHaveLength(1 + 3 * 153 + 3);
  expect(rows).toContain(
    'a.eaf,nt,door slams,00:00:04.300,00:00:04.700,,Not imported: not inside any sentence.',
  );
  expect(rows).toContain('b.eaf,ph,checked,,,Sentence Field: ph,');
  expect(rows.filter((r) => r.endsWith('Not imported: not inside any sentence.'))).toHaveLength(6);
});

test('pointing at In Plaid marks the drawing, and the other way round', async ({ page }) => {
  test.setTimeout(120_000);
  await open(page);
  const plaid = page.getByRole('region', { name: 'In Plaid', exact: true });
  const part = (text) => plaid.locator('[data-part]').getByText(text, { exact: true }).first();
  const drawn = page.locator('[data-annotation][data-lit]');
  const made = plaid.locator('[data-part][data-lit]');
  const box = (tier, value) =>
    page
      .locator(`[data-drawn-tier="${tier}"] [data-annotation]`)
      .filter({ hasText: new RegExp(`^${value}$`) });
  await expect(drawn).toHaveCount(0);

  await plaid
    .locator('[data-part]', { hasText: /^perros$/ })
    .first()
    .hover();
  await expect(drawn).toHaveText('perros');
  await shoot(page, '4-word-pointed-in-plaid');
  await plaid.locator('[data-part]', { hasText: /^-PL$/ }).hover();
  await expect(drawn).toHaveText('PL');
  await expect(drawn.locator('xpath=ancestor::*[@data-drawn-tier]')).toHaveAttribute(
    'data-drawn-tier',
    'ge',
  );
  await part('Well, my friend says big dogs always sleep under the old tree.').hover();
  await expect(drawn).toHaveCount(1);
  // A word at the end of the sentence, out of the drawing's view, is brought
  // into it.
  expect(await seen(page, 'wd', box('wd', 'viejo'))).toBe(false);
  await plaid
    .locator('[data-part]', { hasText: /^viejo$/ })
    .first()
    .hover();
  await expect(drawn).toHaveText('viejo');
  expect(await seen(page, 'wd', drawn)).toBe(true);
  await shoot(page, '7-word-brought-into-view');

  await box('mb', 'amig-').hover();
  await expect(made).toHaveText('amig');
  await shoot(page, '5-morpheme-pointed-in-drawing');
  await box('ft', 'Well, my friend says .*').hover();
  await expect(made).toHaveText('Well, my friend says big dogs always sleep under the old tree.');
  await page.mouse.move(2, 2);
  await expect(drawn).toHaveCount(0);
  await expect(made).toHaveCount(0);

  // By keyboard: one stop, then the arrows.
  await plaid.locator('[data-part][tabindex="0"]').focus();
  await expect(drawn).toHaveText('pues');
  for (let i = 0; i < 4; i += 1) await page.keyboard.press('ArrowRight');
  await expect(drawn).toHaveText('mi');
  await shoot(page, '6-by-keyboard');
});
