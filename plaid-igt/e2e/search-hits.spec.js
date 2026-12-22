import { test, expect, seedAuth } from './fixtures.js';
import { makeClient } from './fixtureProject.js';
import { createSearchCorpus } from './searchCorpus.js';

// The Search tab's hits as interlinear text: each sentence says what Analyze
// says of it, in Analyze's rows, level with their names.

let client;
let corpus;

test.beforeAll(async () => {
  client = makeClient();
  corpus = await createSearchCorpus(client, { name: `search hits ${Date.now()}`, seed: 5 });
});
test.afterAll(async () => {
  if (corpus) await client.projects.delete(corpus.projectId);
});

// Sentences as { labels, words: [{ [row]: value }], morphemes: [[form, gloss]],
// translation }, of Analyze and of the hits. Two rows of a project here never
// share a name.
const inAnalyze = (page) =>
  page.locator('.igt-sentence').evaluateAll((sentences) => {
    const value = (cell) => cell.querySelector('input, textarea').value;
    return sentences.map((s) => ({
      labels: [...s.querySelectorAll('.igt-row-label, .igt-sentence-anno__label')].map((l) =>
        l.textContent.trim(),
      ),
      words: [...s.querySelectorAll('.igt-token-col')].map((w) =>
        [...w.querySelectorAll(':scope > .igt-cell')].map(value),
      ),
      morphemes: [...s.querySelectorAll('.igt-token-col')].map((w) =>
        [...w.querySelectorAll('.igt-morph-col')].map((m) =>
          [...m.querySelectorAll('.igt-morph-form, .igt-morph-cell')].map(value),
        ),
      ),
      translation: value(s.querySelector('.igt-sentence-anno')),
    }));
  });
const inHits = (hits) =>
  hits.evaluateAll((links) =>
    links.map((a) => {
      const labels = [...a.querySelector('[data-labels]').children];
      const words = [...a.querySelectorAll('[data-word]')].filter((w) => w.children.length > 1);
      const text = (cell) => cell.querySelector('bdi')?.textContent ?? '';
      const down = (el, from) =>
        Math.round(el.getBoundingClientRect().top - from.getBoundingClientRect().top);
      const linesOf = (w) =>
        [...w.children].flatMap((line) => {
          const morpheme = line.querySelector('[data-morpheme]');
          return morpheme ? [...morpheme.children] : [line];
        });
      return {
        labels: labels.map((l) => l.textContent),
        level: words.every((w) =>
          linesOf(w).every((el, i) => down(el, w) === down(labels[i], labels[0])),
        ),
        words: words.map((w) =>
          Object.fromEntries([...w.children].filter((l) => l.title).map((l) => [l.title, text(l)])),
        ),
        morphemes: words.map((w) =>
          [...w.querySelectorAll('[data-morpheme]')].map((m) =>
            [m.children[0], m.querySelector('[title="Gloss"]')].map((c) => (c ? text(c) : '')),
          ),
        ),
        translation: a.querySelector('[data-field="Translation"]')?.textContent ?? '',
      };
    }),
  );

test('each sentence found has what Analyze has, in its rows', async ({ page }) => {
  await seedAuth(page);
  await page.goto(`/#/projects/${corpus.projectId}?tab=search&q=${encodeURIComponent('s[]')}`);
  const links = page.getByTitle('Open in Analyze');
  await expect(links).toHaveCount(24);
  const found = {};
  for (const { id } of corpus.documents)
    found[id] = await inHits(page.locator(`[data-hits-of="${id}"] a`));
  for (const { id, sentences } of corpus.documents) {
    await page.goto(`/#/projects/${corpus.projectId}/documents/${id}?tab=analyze`);
    await expect(page.locator(`[data-sentence-id="${sentences[0].id}"]`)).toBeVisible();
    const analyze = await inAnalyze(page);
    expect(analyze).toHaveLength(sentences.length);
    analyze.forEach((s, i) => {
      const hit = found[id][i];
      const about = `${id} ${i + 1}`;
      expect(hit.level, about).toBe(true);
      expect(s.labels, about).toEqual([
        'Baseline',
        'IPA',
        'Part of Speech',
        'Morphemes',
        'Gloss',
        'Translation',
      ]);
      // Rows with no value are left out, the others in Analyze's order.
      expect(hit.labels, about).toEqual(s.labels.filter((l) => hit.labels.includes(l)));
      expect(
        hit.words.map((w) => ['IPA', 'Part of Speech'].map((name) => w[name] ?? '')),
        about,
      ).toEqual(s.words);
      if (hit.labels.includes('Morphemes')) expect(hit.morphemes, about).toEqual(s.morphemes);
      else
        expect(
          s.morphemes.flat().every(([, gloss]) => !gloss),
          about,
        ).toBe(true);
      expect(hit.translation, about).toBe(s.translation);
    });
  }
});
