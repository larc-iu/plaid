import { test, expect, seedAuth } from './fixtures.js';
import { makeClient, roleOf } from './fixtureProject.js';
import {
  newElanProject,
  openWizard,
  chooseFiles,
  toTable,
  importAll,
  becomes,
  treesEaf,
  openTab,
} from './elanWizard.js';

// A batch of .eaf files that differ: the sentence tier is "Phrase" in two
// files and "utterance" in a third, and `w` divides the sentences into words
// in one file and translates them in another. Through the import, into a new
// project and then into the same one again, every file is imported. A file
// that will import with no sentences is named before the import, which goes
// ahead. The projects are deleted afterwards.

const eaf = (sentences, w = null) => {
  const ref = (id, of, v, prev) =>
    `<ANNOTATION><REF_ANNOTATION ANNOTATION_ID="${id}" ANNOTATION_REF="${of}"${prev ? ` PREVIOUS_ANNOTATION="${prev}"` : ''}><ANNOTATION_VALUE>${v}</ANNOTATION_VALUE></REF_ANNOTATION></ANNOTATION>`;
  const wTier =
    w === 'words'
      ? `<TIER TIER_ID="w" LINGUISTIC_TYPE_REF="words" PARENT_REF="${sentences}">${ref('w1', 'a1', 'hola')}${ref('w2', 'a1', 'amigos', 'w1')}</TIER>`
      : w === 'field'
        ? `<TIER TIER_ID="w" LINGUISTIC_TYPE_REF="free" PARENT_REF="${sentences}">${ref('w1', 'a1', 'hello friends')}</TIER>`
        : '';
  return Buffer.from(`<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="t" DATE="2026-01-01T00:00:00Z" VERSION="2.8" FORMAT="2.8">
<HEADER TIME_UNITS="milliseconds"/>
<TIME_ORDER><TIME_SLOT TIME_SLOT_ID="t1" TIME_VALUE="0"/><TIME_SLOT TIME_SLOT_ID="t2" TIME_VALUE="900"/></TIME_ORDER>
<TIER TIER_ID="${sentences}" LINGUISTIC_TYPE_REF="utt"><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="a1" TIME_SLOT_REF1="t1" TIME_SLOT_REF2="t2"><ANNOTATION_VALUE>hola amigos</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION></TIER>
${wTier}
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="utt" TIME_ALIGNABLE="true"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="words" TIME_ALIGNABLE="false" CONSTRAINTS="Symbolic_Subdivision"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="free" TIME_ALIGNABLE="false" CONSTRAINTS="Symbolic_Association"/>
</ANNOTATION_DOCUMENT>`);
};

const file = (name, buffer) => ({ name, mimeType: 'text/xml', buffer });

// Two top tiers, ID and Pause, Pause left blank in one file: one tree shape,
// in which Pause is set to the sentences and ID to a value of each.
const pauses = (values) => {
  const slots = values
    .map(
      (_, i) =>
        `<TIME_SLOT TIME_SLOT_ID="t${i}a" TIME_VALUE="${i * 1000}"/><TIME_SLOT TIME_SLOT_ID="t${i}b" TIME_VALUE="${i * 1000 + 900}"/>`,
    )
    .join('');
  const tier = (id, vs) =>
    `<TIER TIER_ID="${id}" LINGUISTIC_TYPE_REF="utt">${vs
      .map(
        (v, i) =>
          `<ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="${id}${i}" TIME_SLOT_REF1="t${i}a" TIME_SLOT_REF2="t${i}b"><ANNOTATION_VALUE>${v}</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION>`,
      )
      .join('')}</TIER>`;
  return Buffer.from(`<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="t" DATE="2026-01-01T00:00:00Z" VERSION="2.8" FORMAT="2.8">
<HEADER TIME_UNITS="milliseconds"/>
<TIME_ORDER>${slots}</TIME_ORDER>
${tier('ID', ['1', '2'])}
${tier('Pause', values)}
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="utt" TIME_ALIGNABLE="true"/>
</ANNOTATION_DOCUMENT>`);
};

const projectIds = [];

test.afterAll(async () => {
  for (const id of projectIds) {
    await makeClient()
      .projects.delete(id)
      .catch((e) => console.error('cleanup failed:', e.message));
  }
});

test('files whose tiers differ are each shown, and every file is imported', async ({ page }) => {
  test.setTimeout(150_000);
  await page.goto('about:blank');
  await seedAuth(page);
  const client = makeClient();

  const projectId = await newElanProject(page, `elan differing ${Date.now()}`);
  projectIds.push(projectId);
  await chooseFiles(page, [
    file('a.eaf', eaf('Phrase', 'words')),
    file('b.eaf', eaf('Phrase', 'field')),
    file('c.eaf', eaf('utterance')),
  ]);
  await toTable(page, ['Phrase', 'utterance'], { w: 'words' });
  await expect(page.getByText(/^3 documents · 3 sentences/)).toBeVisible();
  await importAll(page, 3);
  const docs = await client.projects.listDocuments(projectId);
  expect(docs.map((d) => d.name).sort()).toEqual(['a', 'b', 'c']);

  // Added to the project: the same differences.
  await openWizard(page, projectId);
  await chooseFiles(page, [file('d.eaf', eaf('Phrase', 'field')), file('e.eaf', eaf('utterance'))]);
  await toTable(page, ['Phrase', 'utterance'], { w: 'words' });
  await expect(page.getByText(/^2 documents · 2 sentences/)).toBeVisible();
  await importAll(page, 2);
  expect((await client.projects.listDocuments(projectId)).map((d) => d.name).sort()).toEqual([
    'a',
    'b',
    'c',
    'd',
    'e',
  ]);
});

test('a file that will import with no sentences is named before the import, which goes ahead', async ({
  page,
}) => {
  test.setTimeout(150_000);
  await page.goto('about:blank');
  await seedAuth(page);
  const projectId = await newElanProject(page, `elan no sentences ${Date.now()}`);
  projectIds.push(projectId);
  await chooseFiles(page, [
    file('x.eaf', pauses(['uh', 'um', 'hm'])),
    file('y.eaf', pauses(['ah', 'oh', 'eh'])),
    file('z.eaf', pauses(['', '', ''])),
  ]);
  await toTable(page, ['Pause']);
  await becomes(page, 'ID').selectOption('onSentence');
  // Said outside the fold: the file imports as an empty document.
  await page.getByRole('button', { name: '1 file without sentences' }).click();
  await expect(page.getByText('z.eaf', { exact: true })).toBeVisible();
  await importAll(page, 3);
  const docs = await makeClient().projects.listDocuments(projectId);
  expect(docs.map((d) => d.name).sort()).toEqual(['x', 'y', 'z']);
});

// Two files shaped as two DoReCo corpora are, made up: sentences `ref` in
// time with `tx` and `ft` on them and words `wd` in time under them. Under the
// words, s.eaf has a tier of single sounds `ph` only, and m.eaf has morphemes
// `mb` in time with `gl` on them and its `ph` under the morphemes.
const timed = (withMorphs) => {
  const words = [
    [
      'los',
      0,
      800,
      [
        ['lo', 'the'],
        ['-s', 'PL'],
      ],
    ],
    [
      'perros',
      1000,
      2000,
      [
        ['perro', 'dog'],
        ['-s', 'PL'],
      ],
    ],
  ];
  const slots = [];
  const tiers = { ref: [], tx: [], ft: [], wd: [], mb: [], gl: [], ph: [] };
  let id = 0;
  const span = (tier, from, to, value) => {
    const a = `a${++id}`;
    slots.push(
      `<TIME_SLOT TIME_SLOT_ID="${a}s" TIME_VALUE="${from}"/><TIME_SLOT TIME_SLOT_ID="${a}e" TIME_VALUE="${to}"/>`,
    );
    tiers[tier].push(
      `<ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="${a}" TIME_SLOT_REF1="${a}s" TIME_SLOT_REF2="${a}e"><ANNOTATION_VALUE>${value}</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION>`,
    );
    return a;
  };
  const on = (tier, of, value) =>
    tiers[tier].push(
      `<ANNOTATION><REF_ANNOTATION ANNOTATION_ID="a${++id}" ANNOTATION_REF="${of}"><ANNOTATION_VALUE>${value}</ANNOTATION_VALUE></REF_ANNOTATION></ANNOTATION>`,
    );
  const sounds = (text, from, to) => {
    const letters = [...text.replace('-', '')];
    const step = Math.floor((to - from) / letters.length);
    letters.forEach((l, i) => span('ph', from + i * step, from + (i + 1) * step, l));
  };
  const ref = span('ref', 0, 2000, '1');
  on('tx', ref, 'los perros');
  on('ft', ref, 'the dogs');
  for (const [form, from, to, morphs] of words) {
    span('wd', from, to, form);
    if (!withMorphs) {
      sounds(form, from, to);
      continue;
    }
    const half = Math.floor((to - from) / 2);
    morphs.forEach(([m, g], i) => {
      const [a, b] = [from + i * half, i ? to : from + half];
      on('gl', span('mb', a, b, m), g);
      sounds(m, a, b);
    });
  }
  const tier = (t, parent) =>
    `<TIER TIER_ID="${t}" LINGUISTIC_TYPE_REF="${t}"${parent ? ` PARENT_REF="${parent}"` : ''}>${tiers[t].join('')}</TIER>`;
  const type = (t, c) =>
    `<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="${t}" TIME_ALIGNABLE="${!c || c === 'Included_In'}"${c ? ` CONSTRAINTS="${c}"` : ''}/>`;
  return Buffer.from(`<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="t" DATE="2026-01-01T00:00:00Z" VERSION="2.8" FORMAT="2.8">
<HEADER TIME_UNITS="milliseconds"/>
<TIME_ORDER>${slots.join('')}</TIME_ORDER>
${tier('ref')}${tier('tx', 'ref')}${tier('ft', 'ref')}${tier('wd', 'ref')}
${withMorphs ? `${tier('mb', 'wd')}${tier('gl', 'mb')}${tier('ph', 'mb')}` : tier('ph', 'wd')}
${type('ref')}${type('tx', 'Symbolic_Association')}${type('ft', 'Symbolic_Association')}${type('wd', 'Included_In')}${type('mb', 'Included_In')}${type('ph', 'Included_In')}${type('gl', 'Symbolic_Association')}
</ANNOTATION_DOCUMENT>`);
};

test('two kinds of file that differ under the words each get their own morphemes, and import together', async ({
  page,
}) => {
  test.setTimeout(150_000);
  await page.goto('about:blank');
  await seedAuth(page);
  const projectId = await newElanProject(page, `elan under the words ${Date.now()}`);
  projectIds.push(projectId);
  await chooseFiles(page, [file('s.eaf', timed(false)), file('m.eaf', timed(true))]);
  await toTable(page, ['ref']);
  // Each pattern in its own tab, its files in the tab's title. A tier in
  // time under another is not chosen: wd set to the words, m.eaf's mb to
  // the morphemes, and the tiers of sounds left out.
  const tab = (name) => page.locator(`[role="tab"][title="${name}"]`);
  await becomes(page, 'wd').selectOption('words');
  await openTab(tab('m.eaf'));
  await becomes(page, 'mb').selectOption('morphemes');
  await expect(becomes(page, 'gl')).toHaveValue('onMorpheme');
  // The rest of both patterns left out in one step on the Overview, said
  // with its count, and undone by one control.
  await openTab(page.getByRole('tab', { name: 'Overview' }));
  await page.getByRole('button', { name: 'Leave out the rest' }).click();
  await expect(page.getByText(/^\d+ tiers? left out in all patterns\.$/)).toBeVisible();
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Leave out the rest' })).toBeVisible();
  await page.getByRole('button', { name: 'Leave out the rest' }).click();
  // A file found by name opens in its pattern's tab.
  await page.getByLabel('Open a file').selectOption('s.eaf');
  await expect(tab('s.eaf')).toHaveAttribute('aria-selected', 'true');
  await expect(becomes(page, 'ph')).toHaveValue('out');
  await importAll(page, 2);
  const client = makeClient();
  const docs = await client.projects.listDocuments(projectId);
  expect(docs.map((d) => d.name).sort()).toEqual(['m', 's']);
  // m.eaf's four morphemes, and none for s.eaf.
  const morphemesOf = async (name) => {
    const doc = await client.documents.get(docs.find((d) => d.name === name).id, true);
    const layer = doc.textLayers
      .flatMap((t) => t.tokenLayers)
      .find((l) => roleOf(l) === 'morpheme');
    return (layer?.tokens ?? []).length;
  };
  expect(await morphemesOf('m')).toBe(4);
  expect(await morphemesOf('s')).toBe(0);
});

test('a tier of one file alone is shown on arrival, with the count of its files', async ({
  page,
}) => {
  test.setTimeout(90_000);
  await page.goto('about:blank');
  await seedAuth(page);
  const projectId = await newElanProject(page, `elan one file's tier ${Date.now()}`);
  projectIds.push(projectId);
  await chooseFiles(page, [
    file('a.eaf', eaf('Phrase')),
    file('b.eaf', eaf('Phrase')),
    file('c.eaf', eaf('Phrase', 'field')),
  ]);
  await toTable(page, ['Phrase']);
  await expect(page.getByRole('tab', { name: 'Overview', selected: true })).toBeVisible();
  await expect(becomes(page, 'w')).toBeVisible();
  const count = page.getByText('1 of 3 files', { exact: true });
  await expect(count).toBeVisible();
  await expect(count).toHaveAttribute('title', 'c.eaf');
  await expect(
    page.getByRole('region', { name: 'In ELAN' }).getByText('hello friends', { exact: true }),
  ).toBeVisible();
});

test('past 25 rows the Overview opens the section of the top tier in the most files, and one the person set a row in stays open till folded', async ({
  page,
}) => {
  await seedAuth(page);
  const projectId = await newElanProject(page, `elan sections ${Date.now()}`);
  projectIds.push(projectId);
  const names = (prefix, n) => Array.from({ length: n }, (_, i) => `${prefix}${i + 1}`);
  const big = treesEaf([{ top: 'Utt', under: names('u', 19) }]);
  await chooseFiles(page, [
    file('a.eaf', big),
    file('b.eaf', big),
    file('c.eaf', treesEaf([{ top: 'ref', under: names('r', 10) }])),
  ]);
  await toTable(page, ['Utt', 'ref']);
  const utt = page.getByRole('button', { name: /^Utt, 20 tiers/ });
  const ref = page.getByRole('button', { name: /^ref, 11 tiers/ });
  await expect(utt).toHaveAttribute('aria-expanded', 'true');
  // ref was set in its open section, which stays open (RP25 M8, RP28 M4).
  await expect(ref).toHaveAttribute('aria-expanded', 'true');
  await expect(ref).toContainText('1 of 3 files');
  await expect(becomes(page, 'r1')).toBeVisible();
  // The triangle is reached by the keyboard.
  await ref.focus();
  await page.keyboard.press('Enter');
  await expect(ref).toHaveAttribute('aria-expanded', 'false');
  await expect(becomes(page, 'r1')).toHaveCount(0);
  await page.keyboard.press('Enter');
  await expect(ref).toHaveAttribute('aria-expanded', 'true');
  await expect(becomes(page, 'r1')).toBeVisible();
});

// Where each header label starts against its column's first cell's content,
// px: the label's text against the cell's left edge past border and padding.
const headerGaps = (page) =>
  page.evaluate(() => {
    const LABELS = ['Tier', 'Example', 'Files', 'Becomes'];
    const contentLeft = (el) => {
      const cs = getComputedStyle(el);
      return (
        el.getBoundingClientRect().left +
        parseFloat(cs.borderLeftWidth) +
        parseFloat(cs.paddingLeft)
      );
    };
    const textLeft = (el) => {
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        if (LABELS.includes(n.textContent.trim())) {
          const range = document.createRange();
          range.selectNodeContents(n);
          return { label: n.textContent.trim(), left: range.getBoundingClientRect().left };
        }
      }
      return null;
    };
    const out = [];
    for (const header of document.querySelectorAll('[data-elan-header]')) {
      if (!header.checkVisibility()) continue;
      const row = header.parentElement.querySelector('[data-elan-row]');
      [...header.children].forEach((cell, i) => {
        const label = textLeft(cell);
        if (label) out.push({ label: label.label, gap: label.left - contentLeft(row.children[i]) });
      });
    }
    return out;
  });

test('the Overview’s and a Pattern tab’s header labels start where their columns do', async ({
  page,
}) => {
  await seedAuth(page);
  const projectId = await newElanProject(page, `elan header ${Date.now()}`);
  projectIds.push(projectId);
  const names = (prefix, n) => Array.from({ length: n }, (_, i) => `${prefix}${i + 1}`);
  const big = treesEaf([{ top: 'Utt', under: names('u', 19) }]);
  await chooseFiles(page, [
    file('a.eaf', big),
    file('b.eaf', big),
    file('c.eaf', treesEaf([{ top: 'ref', under: names('r', 10) }])),
  ]);
  await toTable(page, ['Utt', 'ref']);
  // ref, set in its open section, stays open till folded (RP25 M8).
  await page.getByRole('button', { name: /^ref, 11 tiers/ }).click();
  for (const width of [1280, 1000]) {
    await page.setViewportSize({ width, height: 900 });
    // ref folded, Utt open: the header against the first row shown.
    await expect(page.getByRole('button', { name: /^ref, 11 tiers/ })).toHaveAttribute(
      'aria-expanded',
      'false',
    );
    const overview = await headerGaps(page);
    expect(overview.map((g) => g.label)).toEqual(['Tier', 'Example', 'Files', 'Becomes']);
    for (const g of overview)
      expect(Math.abs(g.gap), `${g.label} at ${width}`).toBeLessThanOrEqual(1);
    await openTab(page.getByRole('tab', { name: /^Pattern 1/ }));
    await expect
      .poll(async () => (await headerGaps(page)).map((g) => g.label))
      .toEqual(['Tier', 'Becomes']);
    const structure = await headerGaps(page);
    for (const g of structure)
      expect(Math.abs(g.gap), `${g.label} at ${width}`).toBeLessThanOrEqual(1);
    await openTab(page.getByRole('tab', { name: 'Overview' }));
  }
  await page.setViewportSize({ width: 1280, height: 900 });
  const shots = process.env.ELAN_HEADER_SHOTS || test.info().outputDir;
  await expect
    .poll(async () => (await headerGaps(page)).map((g) => g.label))
    .toEqual(['Tier', 'Example', 'Files', 'Becomes']);
  await page.screenshot({ path: `${shots}/header-1280-overview.png` });
  await openTab(page.getByRole('tab', { name: /^Pattern 1/ }));
  await expect.poll(async () => (await headerGaps(page)).length).toBe(2);
  await page.screenshot({ path: `${shots}/header-1280-pattern.png` });
});

test('a top tier with no text set to Sentences stays in place with its problem, never in the closed fold', async ({
  page,
}) => {
  await seedAuth(page);
  const projectId = await newElanProject(page, `elan blank top ${Date.now()}`);
  projectIds.push(projectId);
  const blank = Buffer.from(
    eaf('Phrase')
      .toString()
      .replace(
        '<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="utt"',
        '<TIER TIER_ID="code" LINGUISTIC_TYPE_REF="utt"><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="c1" TIME_SLOT_REF1="t1" TIME_SLOT_REF2="t2"><ANNOTATION_VALUE> </ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION></TIER>\n<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="utt"',
      ),
  );
  await chooseFiles(page, [file('a.eaf', blank), file('b.eaf', eaf('Phrase'))]);
  await toTable(page, ['Phrase']);
  await becomes(page, 'code').selectOption('sentences');
  await expect(page.getByText(/.code. holds no text/).first()).toBeVisible();
  await expect(becomes(page, 'code')).toBeVisible();
  await expect(becomes(page, 'code')).toHaveValue('sentences');
});

// Every annotation box with text on the visible time line: its width, its
// text's, and whether its text is cut on purpose (data-clipped), in px.
const boxWidths = (page) =>
  page.evaluate(() =>
    [...document.querySelectorAll('[data-annotation]')]
      .filter((b) => b.checkVisibility() && b.textContent.trim())
      .map((b) => {
        const cs = getComputedStyle(b);
        const range = document.createRange();
        range.selectNodeContents(b);
        const side = (k) => parseFloat(cs[`${k}Left`]) + parseFloat(cs[`${k}Right`]);
        // Its text measured unclipped: a copy of it laid out free.
        const free = b.cloneNode(true);
        free.style.cssText = 'position:absolute;width:auto;visibility:hidden;overflow:visible';
        b.parentElement.append(free);
        const needs = free.getBoundingClientRect().width;
        free.remove();
        return {
          text: b.textContent,
          width: b.getBoundingClientRect().width,
          needs,
          pad: side('padding') + side('border'),
          em: parseFloat(cs.fontSize),
          clipped: b.hasAttribute('data-clipped'),
        };
      }),
  );

const narrowBoxes = (boxes) =>
  boxes.filter((b) => b.width < 1.5 * b.em || (!b.clipped && b.width < b.needs));

test('a Pattern tab gives every annotation its text’s width, a long pause never eating the row', async ({
  page,
}) => {
  await seedAuth(page);
  const projectId = await newElanProject(page, `elan time line ${Date.now()}`);
  projectIds.push(projectId);
  // Sentence 1: two words around a 9.4 s pause, morphemes and glosses under
  // the words. Sentence 2: one word of twenty morphemes.
  const ref = (id, of, v, prev) =>
    `<ANNOTATION><REF_ANNOTATION ANNOTATION_ID="${id}" ANNOTATION_REF="${of}"${prev ? ` PREVIOUS_ANNOTATION="${prev}"` : ''}><ANNOTATION_VALUE>${v}</ANNOTATION_VALUE></REF_ANNOTATION></ANNOTATION>`;
  const timed = (id, s1, s2, v) =>
    `<ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="${id}" TIME_SLOT_REF1="${s1}" TIME_SLOT_REF2="${s2}"><ANNOTATION_VALUE>${v}</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION>`;
  const morphs = Array.from({ length: 20 }, (_, i) => `mo${i}`);
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="t" DATE="2026-01-01T00:00:00Z" VERSION="2.8" FORMAT="2.8">
<HEADER TIME_UNITS="milliseconds"/>
<TIME_ORDER><TIME_SLOT TIME_SLOT_ID="t0" TIME_VALUE="0"/><TIME_SLOT TIME_SLOT_ID="t1" TIME_VALUE="300"/><TIME_SLOT TIME_SLOT_ID="t2" TIME_VALUE="9700"/><TIME_SLOT TIME_SLOT_ID="t3" TIME_VALUE="10000"/><TIME_SLOT TIME_SLOT_ID="t4" TIME_VALUE="10000"/><TIME_SLOT TIME_SLOT_ID="t5" TIME_VALUE="12000"/><TIME_SLOT TIME_SLOT_ID="t6" TIME_VALUE="10000"/><TIME_SLOT TIME_SLOT_ID="t7" TIME_VALUE="12000"/></TIME_ORDER>
<TIER TIER_ID="tx" LINGUISTIC_TYPE_REF="utt">${timed('s1', 't0', 't3', 'perros ladran')}${timed('s2', 't4', 't5', 'palabra')}</TIER>
<TIER TIER_ID="wd" LINGUISTIC_TYPE_REF="inc" PARENT_REF="tx">${timed('w1', 't0', 't1', 'perros')}${timed('p1', 't1', 't2', '&lt;p:&gt;')}${timed('w2', 't2', 't3', 'ladran')}${timed('w3', 't6', 't7', 'palabra')}</TIER>
<TIER TIER_ID="mb" LINGUISTIC_TYPE_REF="sub" PARENT_REF="wd">${ref('m1', 'w1', 'perro')}${ref('m2', 'w1', '-s', 'm1')}${ref('m3', 'w2', 'ladr')}${ref('m4', 'w2', '-an', 'm3')}${morphs.map((m, i) => ref(`x${i}`, 'w3', m, i ? `x${i - 1}` : null)).join('')}</TIER>
<TIER TIER_ID="gl" LINGUISTIC_TYPE_REF="assoc" PARENT_REF="mb">${ref('g1', 'm1', 'dog')}${ref('g2', 'm2', 'PL')}${ref('g3', 'm3', 'bark')}${ref('g4', 'm4', '3PL')}${morphs.map((m, i) => ref(`y${i}`, `x${i}`, `G${i}`)).join('')}</TIER>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="utt" TIME_ALIGNABLE="true"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="inc" TIME_ALIGNABLE="true" CONSTRAINTS="Included_In"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="sub" TIME_ALIGNABLE="false" CONSTRAINTS="Symbolic_Subdivision"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="assoc" TIME_ALIGNABLE="false" CONSTRAINTS="Symbolic_Association"/>
</ANNOTATION_DOCUMENT>`;
  await chooseFiles(page, [file('pause.eaf', Buffer.from(xml))]);
  await toTable(page);
  // A tier in time under the sentences is not chosen.
  await becomes(page, 'wd').selectOption('words');
  await openTab(page.getByRole('tab', { name: /^Pattern 1/ }));
  const shots = process.env.ELAN_HEADER_SHOTS || test.info().outputDir;
  for (const width of [1280, 1000]) {
    await page.setViewportSize({ width, height: 800 });
    for (const sentence of [1, 2]) {
      await expect(page.getByText(`Sentence ${sentence} of 2`)).toBeVisible();
      const boxes = await boxWidths(page);
      expect(boxes.length).toBeGreaterThan(5);
      expect(narrowBoxes(boxes), `sentence ${sentence} at ${width}`).toEqual([]);
      // The pause is no wider than the two words together.
      if (sentence === 1) {
        const w = (t) => boxes.find((b) => b.text === t).width;
        expect(w('<p:>')).toBeLessThanOrEqual(w('perros') + w('ladran'));
      }
      await page.screenshot({ path: `${shots}/timeline-${width}-s${sentence}.png` });
      if (sentence === 1) await page.getByRole('button', { name: 'Next sentence' }).click();
    }
    await page.getByRole('button', { name: 'Previous sentence' }).click();
  }
});

test('a setting that reaches another pattern by the tier’s name is said there, and can be kept to one', async ({
  page,
}) => {
  test.setTimeout(150_000);
  await page.goto('about:blank');
  await seedAuth(page);
  const projectId = await newElanProject(page, `elan followed ${Date.now()}`);
  projectIds.push(projectId);
  // g, on every word, under a words tier named wd in one file and words in
  // the other: two rows of one name, in two patterns.
  const worded = (wd) =>
    Buffer.from(
      eaf('Phrase', 'words')
        .toString()
        .replaceAll('TIER_ID="w"', `TIER_ID="${wd}"`)
        .replace(
          '<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="utt"',
          `<TIER TIER_ID="g" LINGUISTIC_TYPE_REF="free" PARENT_REF="${wd}"><ANNOTATION><REF_ANNOTATION ANNOTATION_ID="g1" ANNOTATION_REF="w1"><ANNOTATION_VALUE>hello</ANNOTATION_VALUE></REF_ANNOTATION></ANNOTATION><ANNOTATION><REF_ANNOTATION ANNOTATION_ID="g2" ANNOTATION_REF="w2"><ANNOTATION_VALUE>friends</ANNOTATION_VALUE></REF_ANNOTATION></ANNOTATION></TIER>\n<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="utt"`,
        ),
    );
  await chooseFiles(page, [file('a.eaf', worded('wd')), file('b.eaf', worded('words'))]);
  await toTable(page, ['Phrase'], { wd: 'words', words: 'words' });
  const tab = (name) => ({
    click: () =>
      expect(async () => {
        const el = page.getByRole('tab', { name: new RegExp(`^${name}`) });
        await el.click();
        await expect(el).toHaveAttribute('aria-selected', 'true', { timeout: 1000 });
      }).toPass(),
  });
  await tab('Pattern 1').click();
  const was = await becomes(page, 'g').inputValue();
  await becomes(page, 'g').selectOption('out');
  await expect(page.getByText('Also set in Pattern 2.')).toBeVisible();
  await tab('Pattern 2').click();
  await expect(becomes(page, 'g')).toHaveValue('out');
  await tab('Pattern 1').click();
  await page.getByRole('button', { name: 'Set in this pattern only' }).click();
  await expect(page.getByText('Also set in Pattern 2.')).toHaveCount(0);
  await expect(becomes(page, 'g')).toHaveValue('out');
  await tab('Pattern 2').click();
  await expect(becomes(page, 'g')).toHaveValue(was);
});

test('In Plaid never covers the table: the table scrolls above it, and it folds to its title line', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.goto('about:blank');
  await seedAuth(page);
  const projectId = await newElanProject(page, `elan layout ${Date.now()}`);
  projectIds.push(projectId);
  // Fifteen rows: the sentences, their words and thirteen translations.
  const fields = Array.from({ length: 13 }, (_, i) => `f${i + 1}`);
  const many = Buffer.from(
    eaf('Phrase', 'words')
      .toString()
      .replace(
        '<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="utt"',
        `${fields
          .map(
            (f) =>
              `<TIER TIER_ID="${f}" LINGUISTIC_TYPE_REF="free" PARENT_REF="Phrase"><ANNOTATION><REF_ANNOTATION ANNOTATION_ID="${f}a" ANNOTATION_REF="a1"><ANNOTATION_VALUE>${f} text</ANNOTATION_VALUE></REF_ANNOTATION></ANNOTATION></TIER>`,
          )
          .join('\n')}\n<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="utt"`,
      ),
  );
  await chooseFiles(page, [file('many.eaf', many)]);
  await toTable(page, ['Phrase']);
  const table = page.getByRole('region', { name: 'In ELAN', exact: true });
  const plaid = page.locator('section', {
    has: page.getByRole('heading', { name: 'In Plaid', exact: true }),
  });
  const shots = process.env.ELAN_HEADER_SHOTS || test.info().outputDir;
  for (const width of [1280, 1000]) {
    await page.setViewportSize({ width, height: 800 });
    await expect(becomes(page, 'f13')).toBeAttached();
    const a = await table.boundingBox();
    const b = await plaid.boundingBox();
    // One under the other, never over it.
    expect(a.y + a.height, `at ${width}`).toBeLessThanOrEqual(b.y + 1);
    if (width === 1280) {
      // Its own area, at most 30% of the window, and the table's above.
      expect(b.height).toBeLessThanOrEqual(800 * 0.3 + 1);
      expect(b.y + b.height).toBeLessThanOrEqual(800);
      // The last row is reached by scrolling the table.
      await becomes(page, 'f13').scrollIntoViewIfNeeded();
      const row = await becomes(page, 'f13').boundingBox();
      expect(row.y + row.height).toBeLessThanOrEqual(b.y);
    }
    await page.screenshot({ path: `${shots}/layout-${width}.png` });
  }
  await page.setViewportSize({ width: 1280, height: 800 });
  const open = await plaid.boundingBox();
  await page.getByRole('button', { name: 'Fold In Plaid' }).click();
  const folded = await plaid.boundingBox();
  expect(folded.height).toBeLessThan(open.height);
  await expect(page.getByRole('button', { name: 'Unfold In Plaid' })).toHaveAttribute(
    'aria-expanded',
    'false',
  );
  await page.screenshot({ path: `${shots}/layout-1280-folded.png` });
});
