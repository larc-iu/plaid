import PlaidClient from '@larc-iu/plaid-client';
import { test, expect, seedAuth, readToken, CORE } from './fixtures.js';
import { SENTENCE_ROLES } from '../src/domain/igtConfig.js';
import { executeProjectSetup } from '../src/components/projects/setup/executeSetup.js';

// Every control of the Annotation fields table can be reached with a mouse, in
// the setup wizard and in Settings, from a 1000 px window up: the move and
// remove buttons were cut off at the table's edge, which did not scroll. In
// English and in French, whose words are longer.

const SHOTS = process.env.FIELDS_TABLE_SHOTS;
const WIDTHS = [1000, 1280, 1600];

let client;
let projectId;
test.beforeAll(async () => {
  client = new PlaidClient(CORE, readToken().token);
  const scoped = (scope, names) => names.map((name) => ({ name, scope, isCustom: true }));
  const setup = await executeProjectSetup({
    client,
    isNewProject: true,
    resumeProjectId: null,
    setupData: {
      basicInfo: { projectName: `fields width ${Date.now()}` },
      orthographies: { orthographies: [{ name: 'Baseline', isBaseline: true }] },
      fields: {
        fields: [
          ...scoped('Word', ['Gloss', 'Part of Speech']),
          ...scoped('Morpheme', ['Gloss', 'POS']),
          { name: 'Translation', scope: 'Sentence', sentenceRole: SENTENCE_ROLES.TRANSLATION },
          {
            name: 'Literal Translation',
            scope: 'Sentence',
            sentenceRole: SENTENCE_ROLES.LITERAL_TRANSLATION,
          },
        ],
        ignoredTokens: { mode: 'unicode-punctuation' },
      },
      vocabulary: { vocabularies: [] },
      documentMetadata: { enabledFields: [] },
    },
    onProjectCreated: (id) => {
      projectId = id;
    },
  });
  projectId = setup.projectId ?? projectId;
  if (setup.failures.length) throw new Error(setup.failures.join('; '));
});
test.afterAll(async () => {
  if (projectId) await client.projects.delete(projectId).catch(() => {});
});

// The controls whose box is not wholly inside the table's visible part, or
// that something else covers.
const unreachable = (page) =>
  page.evaluate(() => {
    const table = document.querySelector('table');
    const box = table.parentElement.getBoundingClientRect();
    return [...table.querySelectorAll('tbody button, tbody input')]
      .filter((el) => {
        const b = el.getBoundingClientRect();
        if (b.left < box.left || b.right > box.right) return true;
        if (el.disabled) return false;
        window.scrollBy(0, b.top - 300);
        const now = el.getBoundingClientRect();
        const hit = document.elementFromPoint(now.left + now.width / 2, now.top + now.height / 2);
        return !(hit === el || el.contains(hit));
      })
      .map((el) => el.getAttribute('aria-label') ?? el.textContent);
  });

for (const lang of ['en', 'fr']) {
  test(`every control of the fields table is reachable from 1000 px up (${lang})`, async ({
    page,
  }) => {
    await seedAuth(page);
    await page.addInitScript((l) => localStorage.setItem('plaid.language', l), lang);
    const check = async (where) => {
      await page.locator('table tbody tr').first().waitFor();
      for (const width of WIDTHS) {
        await page.setViewportSize({ width, height: 900 });
        const missed = await unreachable(page);
        if (SHOTS) {
          await page.screenshot({ path: `${SHOTS}-${where}-${lang}-${width}.png` });
        }
        expect.soft(missed, `${where} at ${width}`).toEqual([]);
        // The language box and the menus keep the room their labels had before
        // the document list's checkboxes became a column of the table.
        if (lang === 'en') {
          const cut = page.locator('table button span', { hasText: 'No tagset' });
          for (const label of await cut.all()) {
            const fits = await label.evaluate((el) => el.scrollWidth <= el.clientWidth);
            expect.soft(fits, `"No tagset" whole, ${where} at ${width}`).toBe(true);
          }
        }
        if (where !== 'setup') {
          await expect(page.getByRole('checkbox', { name: /Gloss/ })).toHaveCount(2);
        }
      }
    };
    const settings = async (where, tagsets) => {
      await client.projects.setConfig(projectId, 'igt', 'tagsets', tagsets);
      await page.goto(`/#/projects/${projectId}/annotation`);
      await page.reload();
      await check(where);
    };
    await settings('settings', {});
    // With a tagset the table has one more column.
    await settings('settings with a tagset', {
      'Parts of speech': { mode: 'suggest', delimiters: '', values: [{ value: 'N' }] },
    });
    await page.goto('/#/projects/new/blank');
    await page.locator('input').first().fill('Fields width');
    const next = page.getByRole('button', { name: lang === 'fr' ? 'Suivant' : 'Next' });
    for (let i = 0; i < 3; i += 1) await next.click();
    await check('setup');
  });
}
