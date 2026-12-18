import { describe, it, expect, vi, afterEach } from 'vitest';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { renderComponent } from '@ui/test/renderComponent.jsx';

// The ELAN wizard's steps on made-up files: one question a screen with the
// likeliest answer checked, real radios that Enter goes on from, a preview
// of a real sentence beside each step, Back that loses nothing, the review
// table, and the old screen and the wizard each naming the files it does
// not read. Nothing is imported.

const auth = vi.hoisted(() => ({
  client: {
    server: { limits: async () => null },
    projects: { get: async () => ({ id: 'p1', name: 'Corpus' }) },
  },
  user: { id: 'u', isAdmin: true },
}));
vi.mock('../../../contexts/AuthContext', () => ({ useAuth: () => auth }));
vi.mock('@/hooks/useClientApart', () => ({ useClientApart: (c) => c }));
vi.mock('@/utils/feedback', () => ({
  notifyError: vi.fn(),
  notifySuccess: vi.fn(),
  notifyWarning: vi.fn(),
  notifyInfo: vi.fn(),
  humanizeError: (e) => String(e?.message ?? e),
}));
vi.mock('../useMaintainersOnly.js', () => ({ useMaintainersOnly: () => true }));
// The options each import was planned with. The plan stops the run there.
const plans = vi.hoisted(() => []);
vi.mock('../../../import/elan/plan', async (real) => ({
  ...(await real()),
  planElanAddition: (build, snapshot, options) => {
    plans.push(options);
    throw new Error('planned');
  },
}));

// A file an earlier import made a document of, set by a test.
const prior = vi.hoisted(() => ({ name: null }));
vi.mock('../../../import/stamps', async (real) => ({
  ...(await real()),
  priorImports: async () => ({ find: (name) => (name === prior.name ? { id: 'd0' } : null) }),
  rereadPriorImports: () => {},
}));
// What the project has: a translation field, and the morpheme fields and the
// gloss and part-of-speech fields a test sets.
const own = vi.hoisted(() => ({ morpheme: [], gloss: null, pos: null }));
vi.mock('../../../domain/fieldInventory', () => ({
  existingFields: () => ({
    Sentence: [{ id: 'f1', name: 'Translation' }],
    Word: [],
    Morpheme: own.morpheme.map((name, i) => ({ id: `m${i}`, name })),
  }),
}));
vi.mock('@/import/analysisVocabulary', async (real) => ({
  ...(await real()),
  glossFieldOf: () => own.gloss,
  posFieldOf: () => own.pos,
}));
vi.mock('../../../export/exportLayers', () => ({
  discoverExportLayers: () => ({ fieldLangs: {} }),
}));
vi.mock('@/domain/igtConfig', async (real) => ({ ...(await real()), readImportState: () => null }));
// The server's limits and the conversion of recordings, set by a test.
const media = vi.hoisted(() => ({
  limits: null,
  converting: null,
  convert: () => {},
  stop: () => {},
}));
// A recording is taken as it is, nothing decoded.
vi.mock('@/utils/readyRecordings', () => ({ readyRecordings: async (files) => files }));
vi.mock('@/hooks/useServerLimits', () => ({ useServerLimits: () => media.limits }));
vi.mock('./useRecordingConversion', () => ({
  useRecordingConversion: () => ({
    converting: media.converting,
    convertRecordings: (...a) => media.convert(...a),
    stopConverting: () => media.stop(),
  }),
}));
vi.mock('@/utils/tokenizationUtils', async (real) => ({
  ...(await real()),
  getIgnoredTokensConfig: () => undefined,
}));

const { ImportElanWizard } = await import('../ImportElanWizard.jsx');
const { ImportElanDocuments } = await import('../ImportElanDocuments.jsx');

// Sentences `utt`, words `wd` under them, a translation `ft` of each
// sentence, and a part of speech `ps` of each word. `ft` is `free` when
// `free` is set, which makes a second layout. `note` adds a note `nt` on each
// sentence, `several` a tier `sv` of two values under the translation, and
// `stray` a word that is not in the sentence's text.
const eaf = ({ free = false, note = false, several = false, stray = false } = {}) => {
  const ref = (id, of, v, prev) =>
    `<ANNOTATION><REF_ANNOTATION ANNOTATION_ID="${id}" ANNOTATION_REF="${of}"${prev ? ` PREVIOUS_ANNOTATION="${prev}"` : ''}><ANNOTATION_VALUE>${v}</ANNOTATION_VALUE></REF_ANNOTATION></ANNOTATION>`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="t" DATE="2026-01-01T00:00:00Z" VERSION="2.8" FORMAT="2.8">
<HEADER TIME_UNITS="milliseconds"/>
<TIME_ORDER><TIME_SLOT TIME_SLOT_ID="t1" TIME_VALUE="0"/><TIME_SLOT TIME_SLOT_ID="t2" TIME_VALUE="900"/></TIME_ORDER>
<TIER TIER_ID="utt" LINGUISTIC_TYPE_REF="utt"><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="a1" TIME_SLOT_REF1="t1" TIME_SLOT_REF2="t2"><ANNOTATION_VALUE>hola amigos</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION></TIER>
<TIER TIER_ID="wd" LINGUISTIC_TYPE_REF="sub" PARENT_REF="utt">${ref('w1', 'a1', 'hola')}${ref('w2', 'a1', stray ? 'amigas' : 'amigos', 'w1')}</TIER>
<TIER TIER_ID="ps" LINGUISTIC_TYPE_REF="assoc" PARENT_REF="wd">${ref('p1', 'w1', 'INTJ')}${ref('p2', 'w2', 'NOUN')}</TIER>
<TIER TIER_ID="${free ? 'free' : 'ft'}" LINGUISTIC_TYPE_REF="assoc" PARENT_REF="utt">${ref('f1', 'a1', 'hello friends')}</TIER>
${note ? `<TIER TIER_ID="nt" LINGUISTIC_TYPE_REF="assoc" PARENT_REF="utt">${ref('n1', 'a1', 'a greeting')}</TIER>` : ''}
${several ? `<TIER TIER_ID="sv" LINGUISTIC_TYPE_REF="sub" PARENT_REF="${free ? 'free' : 'ft'}">${ref('s1', 'f1', 'hello')}${ref('s2', 'f1', 'friends', 's1')}</TIER>` : ''}
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="utt" TIME_ALIGNABLE="true"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="sub" TIME_ALIGNABLE="false" CONSTRAINTS="Symbolic_Subdivision"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="assoc" TIME_ALIGNABLE="false" CONSTRAINTS="Symbolic_Association"/>
</ANNOTATION_DOCUMENT>`;
};

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

let view;
afterEach(async () => {
  await view?.unmount();
  view = null;
  media.limits = null;
  media.converting = null;
  prior.name = null;
  plans.length = 0;
  Object.assign(own, { morpheme: [], gloss: null, pos: null });
});

const mount = async (element = <ImportElanWizard />, path = 'import-elan', state = null) => {
  view = await renderComponent(
    <MemoryRouter initialEntries={[{ pathname: `/projects/p1/${path}`, state }]}>
      <Routes>
        <Route path={`/projects/:projectId/${path}`} element={element} />
      </Routes>
    </MemoryRouter>,
  );
  await view.step(settle);
};

const choose = async (files, until) => {
  const input = view.container.querySelector('input[type="file"]');
  Object.defineProperty(input, 'files', { value: files, configurable: true });
  await view.step(async () => {
    input.dispatchEvent(new Event('change', { bubbles: true }));
    for (let i = 0; i < 50 && !until(); i += 1) await settle();
  });
};

const text = () => view.container.textContent;
const card = () => view.container.querySelector('form');
const title = () => card().querySelector('h2').textContent;
const button = (name) =>
  [...view.container.querySelectorAll('button')].find((b) => b.textContent.trim() === name);
const press = (name) =>
  view.step(async () => {
    button(name).click();
    await settle();
  });
const radios = () =>
  [...card().querySelectorAll('input[type="radio"]')].map((r) => ({
    label: r.closest('label').textContent,
    checked: r.checked,
    el: r,
  }));
const checked = () => radios().find((r) => r.checked)?.label;
const preview = () => view.container.querySelector('aside').textContent;

const openWith = async (files = [new File([eaf()], 'a.eaf')]) => {
  await mount();
  await choose(files, () => text().includes('a.eaf'));
};

describe('the ELAN wizard', () => {
  it('starts on the files, and goes on once there are some', async () => {
    await mount();
    expect(title()).toBe('Files');
    expect(button('Next').disabled).toBe(true);
    expect(button('Back').disabled).toBe(true);
    expect(preview()).toContain('Nothing yet.');
    await choose([new File([eaf()], 'a.eaf')], () => text().includes('a.eaf'));
    expect(button('Next').disabled).toBe(false);
  });

  it('says what the preview is behind an info icon by its heading', async () => {
    await openWith();
    await press('Next');
    const info = view.container.querySelector('aside button[aria-label="About the preview"]');
    expect(info.tagName).toBe('BUTTON');
    await view.step(async () => {
      info.click();
      await settle();
    });
    expect(document.body.textContent).toContain(
      'This is how one sentence of your files will look in Plaid with the choices made so far. It changes as you answer, and the arrows show other sentences. Nothing is imported until you press Import.',
    );
  });

  it('names a TextGrid it does not read, with the way to the screen that does', async () => {
    await mount();
    await choose([new File(['x'], 'b.TextGrid'), new File([eaf()], 'a.eaf')], () =>
      text().includes('a.eaf'),
    );
    expect(text()).toContain('Not read: b.TextGrid');
    const link = [...view.container.querySelectorAll('a')].find(
      (a) => a.textContent === 'Add documents from Praat or subtitles',
    );
    expect(link.getAttribute('href')).toBe('/projects/p1/import-praat-subtitles');
  });

  it('asks the sentences, the likeliest checked, with counts and examples, and a preview', async () => {
    await openWith();
    await press('Next');
    expect(title()).toBe('Sentences');
    expect(text()).toContain('Each annotation on the tier you pick becomes one sentence');
    expect(checked()).toBe('utt 1 annotationhola amigos');
    expect(preview()).toContain('hola');
    expect(preview()).toContain('amigos');
  });

  it('goes on with Enter on a choice, and Back loses nothing', async () => {
    await openWith();
    await press('Next');
    await view.step(async () => {
      radios()[0].el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      await settle();
    });
    expect(title()).toBe('Words');
    // None for the words, then back and forth.
    await view.step(async () => {
      radios().at(-1).el.click();
      await settle();
    });
    expect(checked()).toBe('Nonesplit at spaces');
    await press('Next');
    await press('Back');
    expect(title()).toBe('Words');
    expect(checked()).toBe('Nonesplit at spaces');
  });

  it('shows a layout’s other tiers on one page, imported as shown, each row changeable', async () => {
    await openWith();
    await press('Next'); // Sentences
    await press('Next'); // Words
    await press('Next');
    expect(title()).toBe('Other tiers');
    expect(text()).toContain('Imported as shown. Change a row only if it looks wrong.');
    const sections = () =>
      [...card().querySelectorAll('tbody')].map((tb) => ({
        head: tb.querySelector('th')?.textContent,
        rows: [...tb.querySelectorAll('tr')]
          .filter((tr) => tr.querySelector('td'))
          .map((tr) => tr.querySelector('td').textContent),
      }));
    expect(sections()).toEqual([{ head: 'Imported', rows: ['ps', 'ft'] }]);
    expect(becomes('ps').value).toBe('wordField');
    expect(becomes('ft').value).toBe('sentenceField');
    // A row changed moves under Left out, and the preview follows.
    expect(preview()).toContain('INTJ');
    await onSelect(becomes('ps'), 'off');
    expect(sections()).toEqual([
      { head: 'Imported', rows: ['ft'] },
      { head: 'Left out', rows: ['ps'] },
    ]);
    expect(preview()).not.toContain('INTJ');
    expect(preview()).toContain('hello friends');
    // No morphemes: no gloss question.
    expect(text()).not.toContain('Which tier is the gloss?');
    await press('Next');
    expect(title()).toBe('Review');
    expect(becomes('ps').value).toBe('off');
  });

  it('shows the whole mapping on the review, every row changeable, then Import', async () => {
    await openWith();
    for (let i = 0; i < 10 && title() !== 'Review'; i += 1) await press('Next');
    expect(title()).toBe('Review');
    const rows = [...card().querySelectorAll('tbody tr')].map((tr) =>
      [...tr.querySelectorAll('td')].map((td) => td.textContent),
    );
    expect(rows.map((r) => r[0])).toEqual(['utt', 'wd', 'ps', 'ft']);
    expect(becomes('wd').value).toBe('word');
    expect(becomes('ft').value).toBe('sentenceField');
    expect(button('Import 1 document').disabled).toBe(false);
    // The rarer roles are there too.
    await view.step(async () => {
      const select = becomes('ps');
      select.value = 'orthography';
      select.dispatchEvent(new Event('change', { bubbles: true }));
      await settle();
    });
    expect(becomes('ps').value).toBe('orthography');
    expect(card().querySelector('input[aria-label="Orthography name for ps"]').value).toBe('ps');
  });

  it('asks a second layout only about the tier the first did not have, naming its files', async () => {
    await openWith([new File([eaf()], 'a.eaf'), new File([eaf({ free: true })], 'b.eaf')]);
    // Sentences and words both layouts share: asked once, under both files.
    await press('Next');
    expect(title()).toBe('Sentences');
    expect(card().querySelector('h2 + p').textContent).toBe('a.eaf, b.eaf');
    await press('Next');
    expect(card().querySelector('h2 + p').textContent).toBe('a.eaf, b.eaf');
    await press('Next');
    expect(title()).toBe('Other tiers');
    // ps, which b.eaf has too, is answered here for both.
    expect(card().querySelector('h2 + p').textContent).toBe('a.eaf, b.eaf');
    expect(becomes('free')).toBeNull();
    await press('Next');
    expect(title()).toBe('Other tiers');
    expect(card().querySelector('h2 + p').textContent).toBe('b.eaf');
    expect(
      [...card().querySelectorAll('tbody td:first-child')].map((td) => td.textContent),
    ).toEqual(['free']);
    await press('Next');
    expect(title()).toBe('Review');
  });
});

// Two top tiers, ID and Pause, Pause filled or left blank: one layout, whose
// sentences are Pause, the tier of more annotations.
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
  return `<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="t" DATE="2026-01-01T00:00:00Z" VERSION="2.8" FORMAT="2.8">
<HEADER TIME_UNITS="milliseconds"/>
<TIME_ORDER>${slots}</TIME_ORDER>
${tier('ID', ['1', '2'])}
${tier('Pause', values)}
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="utt" TIME_ALIGNABLE="true"/>
</ANNOTATION_DOCUMENT>`;
};

describe('a file with no sentences', () => {
  const toReview = async () => {
    for (let i = 0; i < 10 && title() !== 'Review'; i += 1) await press('Next');
  };

  it('is named on the review, and does not stop the import', async () => {
    await mount();
    await choose(
      [
        new File([pauses(['uh', 'um', 'hm'])], 'a.eaf'),
        new File([pauses(['ah', 'oh', 'eh'])], 'y.eaf'),
        new File([pauses(['', '', ''])], 'z.eaf'),
      ],
      () => text().includes('z.eaf'),
    );
    await toReview();
    expect(text()).toContain('1 of 3 files has no sentences: z.eaf.');
    expect(button('Import 3 documents').disabled).toBe(false);
  });

  it('with nothing to be the sentences, is named and holds the import', async () => {
    // A file whose only tier holds blank annotations: a layout of its own,
    // with no tier to offer for the sentences.
    const blank = eaf()
      .replace('hola amigos', ' ')
      .replace(/<TIER TIER_ID="(wd|ps|ft)"[^]*?<\/TIER>/g, '');
    await openWith([new File([eaf()], 'a.eaf'), new File([blank], 'c.eaf')]);
    await toReview();
    expect(text()).toContain('1 of 2 files has no tier mapped to Sentences: c.eaf.');
    expect(button('Import 2 documents').disabled).toBe(true);
  });
});

const onSelect = (select, value) =>
  view.step(async () => {
    select.value = value;
    select.dispatchEvent(new Event('change', { bubbles: true }));
    await settle();
  });
const becomes = (name) => card().querySelector(`select[aria-label="What ${name} becomes"]`);
const pressLabelled = (label) =>
  view.step(async () => {
    view.container.querySelector(`button[aria-label="${label}"]`).click();
    await settle();
  });

describe('the fix round of the review', () => {
  it('stays on Files when Add files, Remove, Convert or Stop is pressed', async () => {
    media.limits = { mediaFileBytes: 10 };
    const converted = vi.fn();
    const stopped = vi.fn();
    media.convert = converted;
    media.stop = stopped;
    await openWith([
      new File([eaf()], 'a.eaf'),
      new File([eaf({ free: true })], 'b.eaf'),
      new File(['x'.repeat(100)], 'a.mp3', { type: 'audio/mpeg' }),
    ]);
    const input = view.container.querySelector('input[type="file"]');
    const picked = vi.fn();
    input.addEventListener('click', (e) => {
      e.preventDefault();
      picked();
    });
    await press('Add files');
    expect(picked).toHaveBeenCalled();
    expect(title()).toBe('Files');
    await press('Convert to MP3');
    expect(converted).toHaveBeenCalled();
    expect(title()).toBe('Files');
    await pressLabelled('Remove b.eaf');
    expect(text()).not.toContain('b.eaf');
    expect(title()).toBe('Files');
    // While a conversion runs, its Stop.
    await view.unmount();
    media.converting = { fraction: 0.5, name: 'a.mp3', index: 0, total: 1 };
    await openWith([
      new File([eaf()], 'a.eaf'),
      new File(['x'.repeat(100)], 'a.mp3', { type: 'audio/mpeg' }),
    ]);
    await press('Stop');
    expect(stopped).toHaveBeenCalled();
    expect(title()).toBe('Files');
  });

  it('keeps a change made on the review through Back and Next', async () => {
    await openWith();
    for (let i = 0; i < 10 && title() !== 'Review'; i += 1) await press('Next');
    expect(title()).toBe('Review');
    await onSelect(becomes('ps'), 'orthography');
    await press('Back');
    await press('Back');
    await press('Next');
    await press('Next');
    expect(title()).toBe('Review');
    expect(becomes('ps').value).toBe('orthography');
  });

  it('keeps a look-alike merge when a file is added', async () => {
    const upper = () => new File([eaf().replaceAll('"ft"', '"FT"')], 'b.eaf');
    await openWith([new File([eaf()], 'a.eaf'), upper()]);
    await press('Next');
    expect(title()).toBe('Same tier?');
    await view.step(async () => {
      radios()
        .find((r) => r.label === 'Merge as “ft”')
        .el.click();
      await settle();
    });
    await press('Next');
    await press('Back');
    await press('Back');
    expect(title()).toBe('Files');
    await choose([new File([eaf()], 'c.eaf')], () => text().includes('c.eaf'));
    await press('Next');
    expect(title()).toBe('Same tier?');
    expect(checked()).toBe('Merge as “ft”');
  });

  it('names a new field that reads like one the project has', async () => {
    await openWith([new File([eaf().replaceAll('"ft"', '"translation"')], 'a.eaf')]);
    for (let i = 0; i < 10 && title() !== 'Other tiers'; i += 1) await press('Next');
    const field = card().querySelector('select[aria-label="Field for translation"]');
    await onSelect(field, '__new__');
    expect(text()).toContain('new field, and this project already has “Translation”');
  });

  it('asks about another top tier with text: Sentences or Skip', async () => {
    const two = eaf().replace(
      '<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="utt"',
      '<TIER TIER_ID="other" LINGUISTIC_TYPE_REF="utt"><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="o1" TIME_SLOT_REF1="t1" TIME_SLOT_REF2="t2"><ANNOTATION_VALUE>buenas</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION></TIER>\n<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="utt"',
    );
    await openWith([new File([two], 'a.eaf')]);
    for (let i = 0; i < 10 && title() !== 'Other tiers'; i += 1) await press('Next');
    // Left out, with Sentences among what it may become.
    expect(becomes('other').value).toBe('off');
    expect([...becomes('other').options].map((o) => o.textContent)).toContain('Sentences');
    for (let i = 0; i < 10 && title() !== 'Review'; i += 1) await press('Next');
    // What is not imported is its own row of the review, said once.
    expect(becomes('other').value).toBe('off');
    expect(text()).not.toContain('Not imported');
  });

  it('counts on Import only the files it will make a document of', async () => {
    prior.name = 'a.eaf';
    await openWith([new File([eaf()], 'a.eaf'), new File([eaf()], 'b.eaf')]);
    for (let i = 0; i < 10 && title() !== 'Review'; i += 1) await press('Next');
    expect(button('Import 1 document')).toBeDefined();
    expect(button('Import 2 documents')).toBeUndefined();
  });

  it('says on Review, before Import, what the build loses, one line a kind with its count and documents', async () => {
    await openWith([
      new File([eaf({ stray: true })], 'a.eaf'),
      new File([eaf({ stray: true })], 'b.eaf'),
    ]);
    for (let i = 0; i < 10 && title() !== 'Review'; i += 1) await press('Next');
    const line =
      '2 sentences take their text from the words, since the words are not all in the text of “utt” there. That text is kept as the field “utt”. (a, b)';
    const panel = [...card().querySelectorAll('li')].find((li) => li.textContent === line);
    expect(panel).toBeDefined();
    // Plain, not a warm or red banner, and above Import.
    expect(panel.closest('[class*="destructive"],[class*="warning"],[class*="amber"]')).toBeNull();
    const importButton = button('Import 2 documents');
    expect(
      panel.compareDocumentPosition(importButton) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it('holds Next on Other tiers while two tiers are read into one field, naming both', async () => {
    await openWith([new File([eaf({ note: true })], 'a.eaf')]);
    for (let i = 0; i < 10 && title() !== 'Other tiers'; i += 1) await press('Next');
    const field = (name) => card().querySelector(`select[aria-label="Field for ${name}"]`);
    const into = (name, value) =>
      view.step(async () => {
        field(name).value = value;
        field(name).dispatchEvent(new Event('change', { bubbles: true }));
        await settle();
      });
    await into('ft', 'Translation');
    expect(button('Next').disabled).toBe(false);
    await into('nt', 'Translation');
    expect(card().textContent).toContain(
      'These tiers are read into one field, “Translation”: “ft”, “nt”. The values of one would replace the others’. Choose another field for all but one.',
    );
    expect(button('Next').disabled).toBe(true);
    await into('nt', '__new__');
    expect(button('Next').disabled).toBe(false);
    expect(card().textContent).not.toContain('These tiers are read into one field');
  });

  it('says why a tier with several values per unit is left out', async () => {
    await openWith([new File([eaf({ several: true })], 'a.eaf')]);
    for (let i = 0; i < 10 && title() !== 'Other tiers'; i += 1) await press('Next');
    const rows = [...card().querySelectorAll('tbody')];
    const left = rows.find((b) => b.textContent.startsWith('Left out'));
    expect(left.textContent).toContain('sv');
    expect(left.textContent).toContain('several values per unit');
    const imported = rows.find((b) => b.textContent.startsWith('Imported'));
    expect(imported.textContent).not.toContain('several values per unit');
  });

  it('says on Review that nothing will be added when every file is kept as imported', async () => {
    prior.name = 'a.eaf';
    await openWith([new File([eaf()], 'a.eaf')]);
    for (let i = 0; i < 10 && title() !== 'Review'; i += 1) await press('Next');
    expect(card().textContent).toContain(
      'Nothing will be added: every file was imported before and is kept.',
    );
  });

  it('puts the focus on each new step’s chosen answer, or its title, and none on the first', async () => {
    await openWith();
    expect(document.activeElement.tagName).not.toBe('H2');
    await press('Next');
    expect(title()).toBe('Sentences');
    expect(document.activeElement).toBe(radios().find((r) => r.checked).el);
    for (let i = 0; i < 10 && title() !== 'Review'; i += 1) await press('Next');
    expect(document.activeElement).toBe(card().querySelector('h2'));
  });

  it('goes on with Enter after Next was clicked, and from a title', async () => {
    await openWith();
    const enter = () =>
      view.step(async () => {
        document.activeElement.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
        );
        await settle();
      });
    await press('Next');
    expect(title()).toBe('Sentences');
    await enter();
    expect(title()).toBe('Words');
    // Back on the files, which have no choice: the title has the focus.
    await press('Back');
    await press('Back');
    expect(title()).toBe('Files');
    expect(document.activeElement).toBe(card().querySelector('h2'));
    await enter();
    expect(title()).toBe('Sentences');
  });
});

describe('the second fix round', () => {
  // A second speaker, Bea, divided into words of her own.
  const twoSpeakers = () =>
    eaf().replace(
      '<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="utt"',
      `<TIER TIER_ID="Bea" LINGUISTIC_TYPE_REF="utt"><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="b1" TIME_SLOT_REF1="t1" TIME_SLOT_REF2="t2"><ANNOTATION_VALUE>buenas tardes</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION></TIER>
<TIER TIER_ID="Bea wd" LINGUISTIC_TYPE_REF="sub" PARENT_REF="Bea"><ANNOTATION><REF_ANNOTATION ANNOTATION_ID="bw1" ANNOTATION_REF="b1"><ANNOTATION_VALUE>buenas</ANNOTATION_VALUE></REF_ANNOTATION></ANNOTATION><ANNOTATION><REF_ANNOTATION ANNOTATION_ID="bw2" ANNOTATION_REF="b1" PREVIOUS_ANNOTATION="bw1"><ANNOTATION_VALUE>tardes</ANNOTATION_VALUE></REF_ANNOTATION></ANNOTATION></TIER>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="utt"`,
    );
  const strip = () =>
    [...view.container.querySelectorAll('ol li')].map((li) => ({
      text: li.textContent,
      done: !!li.querySelector('button'),
      current: !!li.querySelector('[aria-current="step"]'),
    }));

  it('shows Other tiers as the current step on a second speaker’s words, never Words again', async () => {
    await openWith([new File([twoSpeakers()], 'a.eaf')]);
    for (let i = 0; i < 10 && title() !== 'Other tiers'; i += 1) await press('Next');
    expect(becomes('Bea').value).toBe('off');
    await onSelect(becomes('Bea'), 'utterance');
    await press('Next');
    // Bea's words, asked after the page that made Bea sentences.
    expect(title()).toBe('Words');
    expect(text()).toContain('Bea wd');
    const chips = strip();
    expect(chips.find((c) => c.current).text).toMatch(/Other tiers$/);
    expect(chips.find((c) => c.text.endsWith('Words')).done).toBe(true);
  });

  it('proposes service defaults only on a project New project from ELAN just made', async () => {
    const importOnce = async () => {
      for (let i = 0; i < 10 && title() !== 'Review'; i += 1) await press('Next');
      await press('Import 1 document');
    };
    await mount(<ImportElanWizard />, 'import-elan', { newProject: true });
    await choose([new File([eaf()], 'a.eaf')], () => text().includes('a.eaf'));
    await importOnce();
    await view.unmount();
    await openWith();
    await importOnce();
    expect(plans.map((o) => o.proposeServiceDefaults)).toEqual([true, false]);
  });
});

describe('the screen for Praat and subtitles', () => {
  it('names an .eaf it does not read, with the way to the wizard', async () => {
    await mount(<ImportElanDocuments />, 'import-praat-subtitles');
    await choose([new File([eaf()], 'a.eaf')], () => text().includes('Not read'));
    expect(text()).toContain('Not read: a.eaf');
    const link = [...view.container.querySelectorAll('a')].find(
      (a) => a.textContent === 'Add documents from ELAN',
    );
    expect(link.getAttribute('href')).toBe('/projects/p1/import-elan');
  });
});

describe('the polish round', () => {
  // A file that names its recording, `<name>.wav`.
  const naming = (name) =>
    new File(
      [
        eaf().replace(
          '<HEADER TIME_UNITS="milliseconds"/>',
          `<HEADER TIME_UNITS="milliseconds"><MEDIA_DESCRIPTOR MEDIA_URL="file:///x/${name}.wav" MIME_TYPE="audio/x-wav" RELATIVE_MEDIA_URL="./${name}.wav"/></HEADER>`,
        ),
      ],
      `${name}.eaf`,
    );
  const recordingBox = () =>
    [...card().querySelectorAll('label')].find((l) => l.textContent.includes('Media file field'));

  it('lists each file with its sentences, and says nothing of recordings when none were chosen', async () => {
    await openWith([naming('a')]);
    const row = card().querySelector('li li');
    expect(row.textContent).toContain('a.eaf');
    expect(row.textContent).toContain('1 sentence');
    expect(row.textContent).not.toContain('→');
    expect(row.textContent).not.toMatch(/\bnew\b/);
    expect(text()).not.toContain('recording not chosen');
    expect(recordingBox()).toBeUndefined();
  });

  it('with a recording, offers the Media file field and names a missing one plainly', async () => {
    await openWith([naming('a'), naming('b')]);
    await choose([new File(['RIFF'], 'a.wav', { type: 'audio/wav' })], () =>
      text().includes('a.wav'),
    );
    expect(recordingBox()).toBeDefined();
    const missing = [...card().querySelectorAll('span')].find(
      (s) => s.textContent === 'recording not chosen',
    );
    expect(missing.className).toContain('text-muted-foreground');
    expect(missing.className).not.toContain('warning');
  });

  it('sets the preview as interlinear text: each word with its values under it', async () => {
    await openWith();
    for (let i = 0; i < 10 && title() !== 'Review'; i += 1) await press('Next');
    const words = [...view.container.querySelectorAll('section[aria-label="Preview"] ol > li')];
    expect(words.map((li) => [...li.children].map((c) => c.textContent))).toEqual([
      ['hola', 'INTJ'],
      ['amigos', 'NOUN'],
    ]);
    // Language data in the text face, and the translation under the words.
    expect(words[0].closest('ol').className).toContain('font-text');
    expect(view.container.querySelector('section[aria-label="Preview"] dl').textContent).toBe(
      'fthello friends',
    );
  });

  it('shows the sentence’s own text where it is more than its words', async () => {
    await openWith([new File([eaf().replace('>hola amigos<', '>¡hola, amigos!<')], 'a.eaf')]);
    for (let i = 0; i < 10 && title() !== 'Review'; i += 1) await press('Next');
    expect(card().querySelector('select[aria-label="Text of utt"]').value).toBe('tier');
    const section = view.container.querySelector('section[aria-label="Preview"]');
    expect(section.querySelector('p.font-text').textContent).toBe('¡hola, amigos!');
  });

  it('shows no text line where the text is the words', async () => {
    await openWith();
    for (let i = 0; i < 10 && title() !== 'Review'; i += 1) await press('Next');
    const section = view.container.querySelector('section[aria-label="Preview"]');
    expect(section.querySelector('p.font-text')).toBeNull();
  });

  it('groups the review’s rows by layout under the files of each', async () => {
    await openWith([new File([eaf()], 'a.eaf'), new File([eaf({ free: true })], 'b.eaf')]);
    for (let i = 0; i < 10 && title() !== 'Review'; i += 1) await press('Next');
    const groups = [...card().querySelectorAll('tbody')].map((tb) => ({
      head: tb.querySelector('th')?.textContent,
      rows: [...tb.querySelectorAll('tr')]
        .filter((tr) => tr.querySelector('td'))
        .map((tr) => tr.querySelector('td').textContent),
    }));
    // A tier both layouts have sits under both their files.
    expect(groups).toEqual([
      { head: 'a.eaf, b.eaf', rows: ['utt', 'wd', 'ps'] },
      { head: 'a.eaf', rows: ['ft'] },
      { head: 'b.eaf', rows: ['free'] },
    ]);
  });
});

// `utt` sentences, `wd` words, `mb` morphemes with glosses `gl`, and a part
// of speech `ps` of each word.
const glossed = () => {
  const ref = (id, of, v, prev) =>
    `<ANNOTATION><REF_ANNOTATION ANNOTATION_ID="${id}" ANNOTATION_REF="${of}"${prev ? ` PREVIOUS_ANNOTATION="${prev}"` : ''}><ANNOTATION_VALUE>${v}</ANNOTATION_VALUE></REF_ANNOTATION></ANNOTATION>`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="t" DATE="2026-01-01T00:00:00Z" VERSION="2.8" FORMAT="2.8">
<HEADER TIME_UNITS="milliseconds"/>
<TIME_ORDER><TIME_SLOT TIME_SLOT_ID="t1" TIME_VALUE="0"/><TIME_SLOT TIME_SLOT_ID="t2" TIME_VALUE="900"/></TIME_ORDER>
<TIER TIER_ID="utt" LINGUISTIC_TYPE_REF="utt"><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="a1" TIME_SLOT_REF1="t1" TIME_SLOT_REF2="t2"><ANNOTATION_VALUE>los perros</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION></TIER>
<TIER TIER_ID="wd" LINGUISTIC_TYPE_REF="sub" PARENT_REF="utt">${ref('w1', 'a1', 'los')}${ref('w2', 'a1', 'perros', 'w1')}</TIER>
<TIER TIER_ID="mb" LINGUISTIC_TYPE_REF="sub" PARENT_REF="wd">${ref('m1', 'w1', 'lo')}${ref('m2', 'w1', '-s', 'm1')}${ref('m3', 'w2', 'perro')}${ref('m4', 'w2', '-s', 'm3')}</TIER>
<TIER TIER_ID="gl" LINGUISTIC_TYPE_REF="assoc" PARENT_REF="mb">${ref('g1', 'm1', 'the')}${ref('g2', 'm2', 'PL')}${ref('g3', 'm3', 'dog')}${ref('g4', 'm4', 'PL')}</TIER>
<TIER TIER_ID="ps" LINGUISTIC_TYPE_REF="assoc" PARENT_REF="wd">${ref('p1', 'w1', 'DET')}${ref('p2', 'w2', 'N')}</TIER>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="utt" TIME_ALIGNABLE="true"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="sub" TIME_ALIGNABLE="false" CONSTRAINTS="Symbolic_Subdivision"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="assoc" TIME_ALIGNABLE="false" CONSTRAINTS="Symbolic_Association"/>
</ANNOTATION_DOCUMENT>`;
};

describe('the gloss and the vocabulary', () => {
  const realGet = auth.client.projects.get;
  afterEach(() => {
    auth.client.projects.get = realGet;
    delete auth.client.vocabLayers;
  });
  const nextTo = async (name) => {
    for (let i = 0; i < 10 && title() !== name; i += 1) await press('Next');
    expect(title()).toBe(name);
  };
  const box = () =>
    [...card().querySelectorAll('label')].find((l) => l.querySelector('input[type="checkbox"]'));

  // The radios of the question whose legend is `legend`.
  const asked = (legend) => {
    const set = [...card().querySelectorAll('fieldset')].find(
      (f) => f.querySelector(':scope > legend')?.textContent === legend,
    );
    return set
      ? [...set.querySelectorAll('input[type="radio"]')].map((r) => ({
          label: r.closest('label').textContent,
          checked: r.checked,
          el: r,
        }))
      : null;
  };
  const GLOSS_Q = 'Which tier is the gloss?';
  const POS_Q = 'Which tier is the part of speech?';
  const answerQ = (legend, label) =>
    view.step(async () => {
      asked(legend)
        .find((r) => r.label === label)
        .el.click();
      await settle();
    });
  const pickGloss = () => answerQ(GLOSS_Q, 'gl');

  it('asks which tier is the gloss where the project has its own gloss field, the answer filling it', async () => {
    Object.assign(own, { morpheme: ['Gloss', 'Cat', 'Note'], gloss: 'Gloss', pos: 'Cat' });
    await openWith([new File([glossed()], 'a.eaf')]);
    await nextTo('Other tiers');
    const field = () => card().querySelector('select[aria-label="Field for gl"]');
    expect([...field().options].map((o) => o.textContent)).toEqual([
      'Gloss, the gloss',
      'Cat, the part of speech',
      'Note',
      'New field',
    ]);
    // Asked, nothing checked.
    expect(asked(GLOSS_Q).map((r) => [r.label, r.checked])).toEqual([
      ['gl', false],
      ['None', false],
    ]);
    await pickGloss();
    expect(becomes('gl').value).toBe('morphField');
    expect(field().value).toBe('Gloss');
    expect(field().selectedOptions[0].textContent).toBe('Gloss, the gloss');
    // The row put in another field: the question is open again.
    await onSelect(field(), 'Note');
    expect(asked(GLOSS_Q).some((r) => r.checked)).toBe(false);
    await answerQ(GLOSS_Q, 'None');
    expect(asked(GLOSS_Q).find((r) => r.checked).label).toBe('None');
    await answerQ(POS_Q, 'gl');
    expect(field().value).toBe('Cat');
  });

  it('asks which tier is the gloss and the part of speech, none checked, one state with the rows', async () => {
    await openWith([new File([glossed()], 'a.eaf')]);
    await nextTo('Other tiers');
    // Only gl is under the morphemes: ps, a word’s, is no choice.
    expect(asked(GLOSS_Q).map((r) => [r.label, r.checked])).toEqual([
      ['gl', false],
      ['None', false],
    ]);
    expect(asked(POS_Q).map((r) => r.label)).toEqual(['gl', 'None']);
    expect(becomes('gl').value).toBe('morphField');
    // Next is allowed with nothing chosen.
    expect(button('Next').disabled).toBe(false);
    // The radio sets the row, and the row sets the radio back.
    await pickGloss();
    expect(becomes('gl').value).toBe('__gloss__');
    expect(asked(GLOSS_Q).find((r) => r.checked).label).toBe('gl');
    await onSelect(becomes('gl'), 'morphField');
    expect(asked(GLOSS_Q).some((r) => r.checked)).toBe(false);
    await answerQ(GLOSS_Q, 'None');
    expect(asked(GLOSS_Q).find((r) => r.checked).label).toBe('None');
    await answerQ(POS_Q, 'gl');
    expect(becomes('gl').value).toBe('__pos__');
  });

  it('offers Gloss and Part of speech on the review only on the rows under the morphemes', async () => {
    await openWith([new File([glossed()], 'a.eaf')]);
    await nextTo('Review');
    const options = (tier) =>
      [...card().querySelector(`select[aria-label="What ${tier} becomes"]`).options].map(
        (o) => o.textContent,
      );
    expect(options('gl')).toContain('Gloss');
    expect(options('gl')).toContain('Part of speech');
    expect(options('ps')).not.toContain('Gloss');
    expect(options('ps')).not.toContain('Part of speech');
  });

  it('with a gloss, has Create vocabulary ticked on the review with its entries, and one click opts out', async () => {
    await openWith([new File([glossed()], 'a.eaf')]);
    await nextTo('Other tiers');
    await pickGloss();
    await nextTo('Review');
    const select = card().querySelector('select[aria-label="What gl becomes"]');
    expect(select.selectedOptions[0].textContent).toBe('Gloss');
    // lo "the", perro "dog", and one s "PL" for both.
    expect(box().textContent).toBe('Create vocabulary3 entries');
    expect(box().querySelector('input').checked).toBe(true);
    await view.step(async () => {
      box().querySelector('input').click();
      await settle();
    });
    expect(box().querySelector('input').checked).toBe(false);
    await press('Import 1 document');
    expect(plans.at(-1).vocabulary).toBeNull();
  });

  it('imports with the vocabulary made from the gloss while the box is ticked', async () => {
    await openWith([new File([glossed()], 'a.eaf')]);
    await nextTo('Other tiers');
    await pickGloss();
    await nextTo('Review');
    await press('Import 1 document');
    expect(plans.at(-1).vocabulary).toEqual({ glossFields: ['gl'], posFields: [] });
  });

  it('has no box without a gloss, and a gloss set on the review brings it', async () => {
    await openWith([new File([glossed()], 'a.eaf')]);
    await nextTo('Review');
    expect(box()).toBeUndefined();
    await view.step(async () => {
      const select = card().querySelector('select[aria-label="What gl becomes"]');
      select.value = '__gloss__';
      select.dispatchEvent(new Event('change', { bubbles: true }));
      await settle();
    });
    expect(box().textContent).toBe('Create vocabulary3 entries');
  });

  it('in a project with a vocabulary, adds to it and counts the morphemes linked to its entries', async () => {
    auth.client.projects.get = async () => ({
      id: 'p1',
      name: 'Corpus',
      vocabs: [{ id: 'v1', name: 'Lexicon', project: 'p1', config: {} }],
    });
    auth.client.vocabLayers = {
      get: async () => ({
        id: 'v1',
        name: 'Lexicon',
        project: 'p1',
        config: { igt: { fields: { gloss: { inline: true, role: 'gloss' } } } },
        items: [{ id: 'e1', form: 'Perro', metadata: { gloss: 'dog' } }],
      }),
    };
    await openWith([new File([glossed()], 'a.eaf')]);
    await nextTo('Other tiers');
    await pickGloss();
    await nextTo('Review');
    expect(box().textContent).toBe(
      'Add to “Lexicon”2 new entries, 1 morpheme linked to an entry already there',
    );
  });

  const withVocabulary = (get) => {
    auth.client.projects.get = async () => ({
      id: 'p1',
      name: 'Corpus',
      vocabs: [{ id: 'v1', name: 'Lexicon', project: 'p1', config: {} }],
    });
    auth.client.vocabLayers = { get };
  };
  const importButton = () =>
    [...card().querySelectorAll('button')].find((b) => b.textContent.startsWith('Import'));

  it('waits for the vocabulary before it imports', async () => {
    withVocabulary(() => new Promise(() => {}));
    await openWith([new File([glossed()], 'a.eaf')]);
    await nextTo('Other tiers');
    await pickGloss();
    await nextTo('Review');
    expect(importButton().disabled).toBe(true);
  });

  it('says so when the vocabulary cannot be read, and imports without it', async () => {
    withVocabulary(async () => {
      throw new Error('gone');
    });
    await openWith([new File([glossed()], 'a.eaf')]);
    await nextTo('Other tiers');
    await pickGloss();
    await nextTo('Review');
    expect(text()).toContain('Could not read “Lexicon”. The import makes no entries.');
    expect(box()).toBeUndefined();
    expect(importButton().disabled).toBe(false);
  });
});
