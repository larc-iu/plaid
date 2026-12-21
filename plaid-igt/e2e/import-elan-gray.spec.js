import { test, expect, seedAuth } from './fixtures.js';
import { makeClient } from './fixtureProject.js';
import { newElanProject, chooseFiles, becomes } from './elanWizard.js';

// A gray value in the drawing says on hover, at once, why it is not
// imported. Here every box of the word tier WORD is blank and the morphemes
// and glosses under them are not: a morpheme names the blank word over it,
// a blank box says it is blank, WORD's marker shows its blanks, and More
// information ends with what gray means. The project is deleted afterwards.

const SHOTS = process.env.ELAN_GRAY_SHOTS || null;
// A screenshot once the tooltip's fade-in is over.
const shoot = async (page, name) => {
  if (!SHOTS) return;
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${SHOTS}/${name}.png` });
};

const ref = (id, of, v, prev) =>
  `<ANNOTATION><REF_ANNOTATION ANNOTATION_ID="${id}" ANNOTATION_REF="${of}"${prev ? ` PREVIOUS_ANNOTATION="${prev}"` : ''}><ANNOTATION_VALUE>${v}</ANNOTATION_VALUE></REF_ANNOTATION></ANNOTATION>`;
// One sentence "ab c", its two words blank, morphemes a-, b and c, glosses.
const eaf = Buffer.from(`<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="t" DATE="2026-01-01T00:00:00Z" VERSION="2.8" FORMAT="2.8">
<HEADER TIME_UNITS="milliseconds"/>
<TIME_ORDER><TIME_SLOT TIME_SLOT_ID="t1" TIME_VALUE="0"/><TIME_SLOT TIME_SLOT_ID="t2" TIME_VALUE="1000"/></TIME_ORDER>
<TIER TIER_ID="tx" LINGUISTIC_TYPE_REF="utt"><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="s1" TIME_SLOT_REF1="t1" TIME_SLOT_REF2="t2"><ANNOTATION_VALUE>ab c</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION></TIER>
<TIER TIER_ID="WORD" LINGUISTIC_TYPE_REF="sub" PARENT_REF="tx">${ref('w1', 's1', '')}${ref('w2', 's1', '', 'w1')}</TIER>
<TIER TIER_ID="mb" LINGUISTIC_TYPE_REF="sub" PARENT_REF="WORD">${ref('m1', 'w1', 'a-')}${ref('m2', 'w1', 'b', 'm1')}${ref('m3', 'w2', 'c')}</TIER>
<TIER TIER_ID="ge" LINGUISTIC_TYPE_REF="assoc" PARENT_REF="mb">${ref('g1', 'm1', 'GA')}${ref('g2', 'm2', 'GB')}${ref('g3', 'm3', 'GC')}</TIER>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="utt" TIME_ALIGNABLE="true"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="sub" TIME_ALIGNABLE="false" CONSTRAINTS="Symbolic_Subdivision"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="assoc" TIME_ALIGNABLE="false" CONSTRAINTS="Symbolic_Association"/>
</ANNOTATION_DOCUMENT>`);

let projectId;
test.afterAll(async () => {
  if (projectId) {
    await makeClient()
      .projects.delete(projectId)
      .catch((e) => console.error('cleanup failed:', e.message));
  }
});

test('a gray value says why on hover: a morpheme names the blank word over it', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await seedAuth(page);
  projectId = await newElanProject(page, `elan gray ${Date.now()}`);
  await chooseFiles(page, [{ name: 'blank-words.eaf', mimeType: 'text/xml', buffer: eaf }]);
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  await becomes(page, 'tx').selectOption('sentences');
  // All blank, WORD is left out by the presets, folded with the tiers under it.
  await page.getByRole('button', { name: /tiers? left out/ }).click();
  await becomes(page, 'WORD').selectOption('words');
  await becomes(page, 'mb').selectOption('morphemes');
  await becomes(page, 'ge').selectOption('glosses');

  const box = (tier, value) =>
    page.locator(`[data-drawn-tier="${tier}"] [data-annotation]`).filter({
      hasText: new RegExp(`^${value}$`),
    });
  // The tooltip open, not one fading out.
  const tip = page.locator('[data-value-tip]:not([data-state="closed"])');
  const morpheme = box('mb', 'a-');
  await expect(morpheme).toHaveAttribute('data-why', 'noUnit');
  await morpheme.hover();
  await expect(tip).toHaveText('a-Not imported: the word here is blank (WORD).');
  await shoot(page, '1-tip-morpheme-under-blank-word');
  await box('ge', 'GB').hover();
  await expect(tip).toHaveText('GBNot imported: the word here is blank (WORD).');

  const blank = page.locator('[data-drawn-tier="WORD"] [data-annotation]').first();
  await expect(blank).toHaveAttribute('data-why', 'empty');
  await blank.hover();
  await expect(tip).toHaveText('Blank. Not imported.');
  await shoot(page, '2-tip-blank-box');
  await page.mouse.move(0, 0);
  await expect(tip).toHaveCount(0);

  // WORD's marker shows its blanks, the line under it says how many.
  const line = page.locator('[data-row-name="WORD"] [data-row-line]');
  await line.locator('[data-row-marker]').click();
  await expect(line.locator('[data-row-marker]')).toHaveText('2 blank');
  await expect(line.getByText('2 values are blank.')).toBeVisible();
  await shoot(page, '3-marker-all-blank-open');

  await page.getByText('More information', { exact: true }).click();
  await expect(page.getByText('Gray values are not imported.')).toBeVisible();
  await shoot(page, '4-more-information');
});
