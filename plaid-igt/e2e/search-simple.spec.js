import { readFileSync } from 'node:fs';
import { test, expect, seedAuth } from './fixtures.js';
import { makeClient } from './fixtureProject.js';
import { createSearchCorpus } from './searchCorpus.js';

// The Search tab's simple form, on what the tab's single-field search
// answered before it wrote patterns: search-simple.expected.json was written
// by that search over this same project (searchCorpus.js makes the same one
// each time). Each case is a place to look, a way to match and a text, with
// the hits, the documents they are in, the lines shown and the first of them,
// and the frequency table. That search also counted the fields and links of
// ignored tokens, with no line for them. The counts here leave them out, so
// the sentences counted are the lines.

const CASES = JSON.parse(
  readFileSync(new URL('./search-simple.expected.json', import.meta.url), 'utf8'),
);
const MATCH = {
  contains: 'contains (any case)',
  exact: 'is exactly (same case)',
  regex: 'matches regex (same case)',
};

let client;
let corpus;

test.beforeAll(async () => {
  client = makeClient();
  corpus = await createSearchCorpus(client, { name: `search simple ${Date.now()}`, documents: 12 });
});
test.afterAll(async () => {
  if (corpus) await client.projects.delete(corpus.projectId);
});

const plural = (n, one, many) => `${n.toLocaleString('en')} ${n === 1 ? one : many}`;

// The first hit in the order of documents: "Doc A 1: marked words | notes".
const firstHit = (page) =>
  page.evaluate(() => {
    const groups = [...document.querySelectorAll('[data-hits-of]')]
      .filter((g) => g.querySelector('a'))
      .map((g) => [g.querySelector('span[dir="auto"]').textContent, g])
      .sort(([a], [b]) => (a < b ? -1 : 1));
    if (!groups.length) return null;
    const [name, group] = groups[0];
    const [line, ...rest] = group.querySelectorAll('a')[0].querySelectorAll('p');
    const number = line.querySelector('span').textContent.trim().slice(1);
    const marks = [...line.querySelectorAll('mark')].map((m) => m.textContent).join(' ');
    return `${name} ${number}: ${marks} | ${rest[0]?.textContent ?? ''}`;
  });

for (const place of new Set(CASES.map((c) => c.in))) {
  test(`${place}: the form finds what the single-field search found`, async ({ page }) => {
    test.setTimeout(120_000);
    await seedAuth(page);
    await page.goto(`/#/projects/${corpus.projectId}?tab=search`);
    const text = page.getByPlaceholder('Search this project…');
    await text.waitFor();
    const [match, domain] = [0, 1].map((i) => page.getByRole('combobox').nth(i));
    const choose = async (select, name) => {
      if ((await select.textContent()) === name) return;
      await select.click();
      await page.getByRole('option', { name, exact: true }).click();
    };
    await choose(domain, place);
    const results = page.locator('main');
    // The last search's hits stay up until the next ones arrive.
    const answered = () => expect(page.getByText('Searching…')).toHaveCount(0);
    // Values of one count come in either order.
    const inOrder = (rows) =>
      rows.map((r) => r.map(String)).sort((a, b) => (`${a}` < `${b}` ? -1 : 1));
    for (const c of CASES.filter((x) => x.in === place)) {
      const about = `${c.match} ${c.text}`;
      await page.getByRole('button', { name: 'Hits', exact: true }).click();
      await choose(match, MATCH[c.match]);
      await text.fill(c.text);
      await text.press('Enter');
      await answered();
      const docs = plural(c.documents, 'document', 'documents');
      const hits = plural(c.hits, 'hit', 'hits');
      const inSentences = place.includes('(sentence)')
        ? ''
        : ` in ${plural(c.rows, 'sentence', 'sentences')}`;
      await expect(results, about).toContainText(`${hits}${inSentences} in ${docs}`);
      await expect(page.getByTitle('Open in Analyze'), about).toHaveCount(c.rows);
      if (c.hits) expect(await firstHit(page), about).toBe(c.first);
      else await expect(page.getByText('No hits for'), about).toBeVisible();

      await page.getByRole('button', { name: 'Frequencies', exact: true }).click();
      await answered();
      const total = c.values.reduce((n, [, k]) => n + k, 0);
      const line = `${plural(c.values.length, 'distinct value', 'distinct values')} · ${plural(total, 'total occurrence', 'total occurrences')}`;
      await expect(results, about).toContainText(line);
      const rows = await page.locator('tbody tr').evaluateAll((trs) =>
        trs.map((tr) =>
          [...tr.cells].map((td) => {
            // The number of an entry is a subscript: ka₁ is "ka 1".
            const cell = td.cloneNode(true);
            for (const sub of cell.querySelectorAll('sub')) sub.prepend(' ');
            return cell.textContent;
          }),
        ),
      );
      expect(inOrder(rows), about).toEqual(inOrder(c.values));
    }
  });
}
