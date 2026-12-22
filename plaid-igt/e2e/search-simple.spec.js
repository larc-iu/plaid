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

// The hits of the page shown, each its document and "1: marked words | the
// rest". The rest is what else is marked, each once: a morpheme's form, with
// the value of the field searched after it, or a word's or a sentence's value.
const hitsOnPage = (page) =>
  page.evaluate(() => {
    const fieldOf = (el) => el?.closest('span[title], p[title]')?.title;
    const read = (hit) => {
      const number = hit.querySelector('bdi').textContent.trim().slice(1);
      const marks = [...hit.querySelectorAll('mark')].map((m) => m.textContent).join(' ');
      const inner = [...hit.querySelectorAll('.bg-highlight:not(mark, [data-entry])')];
      const rest = inner.flatMap((el, i) => {
        const field = fieldOf(el);
        if (!field) return fieldOf(inner[i + 1]) ? [] : [`morpheme: ${el.textContent}`];
        const form = i > 0 && !fieldOf(inner[i - 1]) ? `${inner[i - 1].textContent} · ` : '';
        return [`${form}${field}: ${el.textContent.replace(/^‘|’$/g, '')}`];
      });
      // The spellings of the entries marked, their numbers left out.
      const entries = [...hit.querySelectorAll('[data-entry].bg-highlight')].map((el) => {
        const label = el.cloneNode(true);
        for (const sub of label.querySelectorAll('sub')) sub.remove();
        return label.textContent;
      });
      return {
        line: `${number}: ${marks} | ${[...new Set(rest)].join(' · ')}`,
        entries: [...new Set(entries)].sort(),
      };
    };
    return [...document.querySelectorAll('[data-hits-of]')].flatMap((group) => {
      const name = group.querySelector('span[dir="auto"]').textContent;
      return [...group.querySelectorAll('a')].map((hit) => ({ name, ...read(hit) }));
    });
  });

// Every hit, page by page, and the first in the order of documents.
const allHits = async (page) => {
  const hits = await hitsOnPage(page);
  const next = page.getByRole('button', { name: 'Next page' }).first();
  while ((await next.count()) && (await next.isEnabled())) {
    const url = page.url();
    await next.click();
    await expect.poll(() => page.url()).not.toBe(url);
    hits.push(...(await hitsOnPage(page)));
  }
  return hits;
};
const firstOf = (hits) => {
  const name = hits.map((h) => h.name).sort()[0];
  const { line, entries } = hits.find((h) => h.name === name);
  return { line: `${name} ${line}`, entries };
};

// A case's `first`. The single-field search did not say which morphemes and
// entries a lexicon search found, so they are read from the project it was
// made with.
const LINKED = {
  contains: (form, text) => form.toLowerCase().includes(text.toLowerCase()),
  exact: (form, text) => form === text,
  regex: (form, text) => new RegExp(text).test(form),
};
const expectedFirst = (c) => {
  if (!c.in.startsWith('Lexicon')) return { line: c.first, entries: [] };
  const [, name, n] = c.first.match(/^(.+) (\d+): /);
  const { words } = corpus.documents.find((d) => d.name === name).sentences[n - 1];
  const met = ({ links }) =>
    links.map((l) => l.entry.form).filter((form) => LINKED[c.match](form, c.text));
  const found = words.flatMap((word) =>
    word.morphemes.filter((m) => met(m).length).map((m) => `morpheme: ${m.form ?? word.surface}`),
  );
  const entries = words.flatMap((word) => [word, ...word.morphemes].flatMap(met));
  return {
    line: `${c.first}${[...new Set(found)].join(' · ')}`,
    entries: [...new Set(entries)].sort(),
  };
};

for (const place of new Set(CASES.map((c) => c.in))) {
  test(`${place}: the form finds what the single-field search found`, async ({ page }) => {
    test.setTimeout(240_000);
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
      const found = await allHits(page);
      expect(found.length, about).toBe(c.rows);
      if (c.hits) expect(firstOf(found), about).toEqual(expectedFirst(c));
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
