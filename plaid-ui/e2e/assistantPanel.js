// Every app's assistant-panel spec: the panel beside an open document.
//
// `assistantChrome.js` holds what the panel is as APP chrome (it survives a
// navigation, it keeps one thread per project, it is reachable everywhere).
// This holds what it is beside a document: whether it is offered at all, how
// tall it is, that it never covers the annotation, and what the app's own "Ask"
// hands it.
//
// All of that is one component in this package
// (src/components/assistant/AssistantChrome.jsx and AssistantDock.jsx), so the
// two specs were the same spec twice: the same stub service, the same route
// interception, the same two locators, and six tests whose bodies differed only
// in which selector names the annotation and how the app spells "Ask". Neither
// copy could be right about something the other was wrong about.
//
// It imports only its sibling in this directory. This file sits outside both
// apps and can resolve neither Playwright nor `@larc-iu/plaid-client` from
// here, so `test`, `expect` and `seedAuth` come in as arguments.

import { assistantStub, noSavedConversations } from './assistantChrome.js';
import { fileRow } from './files.js';

// Whose assistant stands in for "somebody else's" in the test below. Any app
// but this one will do: the apps share projects, so an assistant belonging to
// another one is the ordinary state of a shared project.
const OTHER = { igt: 'ud', ud: 'igt', umr: 'igt' };

// Short enough that a document of a few sentences really scrolls, and wide
// enough that a side panel is still offered.
const SHORT_VIEWPORT = { width: 1400, height: 400 };

export const assistantPanelHarness = ({
  app,
  expect,
  // () => the hash route that opens a document for annotating.
  documentPath,
  // What says that document has finished loading, and what the panel must
  // never be drawn on top of.
  contentSelector,
}) => {
  const stub = assistantStub(app);
  // The OTHER app's assistant, online on this very project. UD and IGT share
  // projects, so that is the ordinary state of a shared one, not a contrivance.
  const foreign = assistantStub(OTHER[app], { serviceName: 'Assistant from the other app' });
  // Two of this app's own, which is what turns the assistant's name into a picker.
  const two = [
    ...stub,
    ...assistantStub(app, {
      serviceId: `${app}:assist:other`,
      serviceName: `${app.toUpperCase()} Assistant (other)`,
      extras: { model: 'other/model', app, record: 4, tasks: ['assist'] },
    }),
  ];

  // The one call that decides whether an assistant exists. An empty list is how
  // "none running" looks to the app.
  const withAssistant = (page, services = stub) =>
    page.route('**/api/v1/projects/*/services', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(services),
      }),
    );

  const panelOf = (page) => page.locator('aside.border-l');
  // The header's chip. Scoped to the banner: plaid-igt's Documents and Jobs
  // tabs carry an Assistant button of their own with the same name.
  const toggle = (page) =>
    page.getByRole('banner').getByRole('button', { name: 'Assistant', exact: true });

  const openDocument = async (page) => {
    await page.goto(documentPath());
    await expect(page.locator(contentSelector).first()).toBeVisible({ timeout: 15000 });
  };

  return {
    app,
    stub,
    foreign,
    two,
    withAssistant,
    panelOf,
    toggle,
    openDocument,
    contentSelector,
  };
};

// The tests themselves, for the app-agnostic half.
//
// What each app supplies is where its document is, what names the annotation on
// it, and how a reader asks about a sentence.
export const assistantPanelTests = ({
  test,
  expect,
  seedAuth,
  panel: harness,
  // The document's name, which the panel's header must not repeat.
  documentName,
  // How this app offers to ask about a sentence, or NOTHING where it offers no
  // such gesture (plaid-umr does not: the panel is opened from the header).
  // The two tests about the gesture are then not registered at all, rather than
  // skipped, so the count of what ran is the count of what this app has.
  //   absent: assert the app's own affordance is not offered.
  //   first:  ask about the first sentence, which opens the panel by itself.
  //   last:   scroll the last sentence into view and answer with
  //           `{watch, click}`: the element whose place on screen must not
  //           move, and how to ask about it.
  ask = null,
  // Anything else this app hides when no assistant is online. Runs last, so it
  // may navigate.
  alsoHidden = async () => {},
  // One of the prompts this app's full Assistant tab offers to start with. The
  // dock must not build it.
  starterPrompt,
  // () => a PlaidClient signed in as the e2e admin, () => that user's id, and
  // () => the project the document is in: a pick is kept on the account, and
  // is taken away again after each test.
  client,
  userId,
  projectId,
}) => {
  const { app, stub, foreign, two, withAssistant, panelOf, toggle, openDocument, contentSelector } =
    harness;

  // Until the dock has finished sliding: two reads of its place agree.
  const settled = async (dock) => {
    let last = null;
    await expect
      .poll(async () => {
        const x = (await dock.boundingBox())?.x;
        const still = x !== undefined && x === last;
        last = x;
        return still;
      })
      .toBe(true);
  };

  // Every test here is about a new thread, which a conversation stored on the
  // project would replace.
  const open = async (page, services = stub) => {
    await seedAuth(page);
    await withAssistant(page, services);
    await noSavedConversations(page);
    await openDocument(page);
  };

  test.describe('the assistant panel beside a document', () => {
    test.afterEach(() =>
      client()
        .userData.delete(userId(), `${app}:assistant-choice:${projectId()}`)
        .catch(() => {}),
    );

    test('nothing offers an assistant when none is online', async ({ page }) => {
      // A control that opens an empty panel is worse than no control.
      await open(page, []);
      await expect(toggle(page)).toHaveCount(0);
      await ask?.absent(page);
      await alsoHidden(page);
    });

    test("the OTHER app's assistant does not count as one", async ({ page }) => {
      // It happened: the filter asked only whether a service does `assist`, so
      // one app offered the other's `assist` service on a shared project. A
      // conversation's record is namespaced by the app it was started in, so
      // every turn came back "No such conversation" and the thread could never
      // be answered.
      await open(page, foreign);
      await expect(toggle(page)).toHaveCount(0);
      await ask?.absent(page);
      await alsoHidden(page);
    });

    test('the panel is exactly as tall as the screen, composer and all', async ({ page }) => {
      await open(page);
      await toggle(page).click();

      const panel = panelOf(page);
      await expect(panel).toBeVisible();
      // ONE header bar. The panel used to carry a second one above the
      // assistant's own row, repeating the document's name, which the page's
      // heading says a few pixels to the left. The hide button lives in the
      // remaining row.
      await expect(panel.locator('header')).toHaveCount(1);
      await expect(panel.locator('header')).not.toContainText(documentName);
      await expect(panel.getByTitle('Hide the assistant')).toBeVisible();

      const box = await panel.boundingBox();
      const viewport = page.viewportSize();
      // It is fixed to the viewport, so this holds by construction rather than
      // by measurement. It did not always: guessing a height in CSS put the
      // composer off the bottom of the screen, because an app header,
      // breadcrumbs, a tab strip, a run banner and a history drawer all sit
      // above where the panel used to start, and not one is a fixed height.
      expect(box.y).toBe(0);
      expect(box.y + box.height).toBeLessThanOrEqual(viewport.height + 1);
      expect(box.y + box.height).toBeGreaterThan(viewport.height - 4);

      const composer = panel.getByRole('textbox');
      const cbox = await composer.boundingBox();
      expect(cbox.y + cbox.height).toBeLessThanOrEqual(viewport.height);
    });

    test('the panel never covers the annotation', async ({ page }) => {
      // The dock is fixed and the shell pads by its width. Padding the wrong
      // element (or none) leaves the page as wide as it was and the panel
      // sitting on top of the annotation, which is the one thing it must never
      // do.
      await open(page);
      await toggle(page).click();
      // The dock slides in and the page's gutter widens with it: measured
      // mid-slide, the two can overlap by a fraction of a pixel.
      await settled(panelOf(page));
      const box = await panelOf(page).boundingBox();

      const overlap = () =>
        page.evaluate(
          ([selector, panelLeft]) =>
            document.querySelector(selector).getBoundingClientRect().right - panelLeft,
          [contentSelector, box.x],
        );
      await expect.poll(overlap).toBeLessThanOrEqual(0);
      // And the app header stops short of it too, rather than running
      // underneath.
      const header = await page.locator('header').first().boundingBox();
      expect(header.x + header.width).toBeLessThanOrEqual(box.x + 1);
    });

    if (ask) {
      test('Ask puts the sentence in the composer and then lets go of it', async ({ page }) => {
        await open(page);
        // The gesture opens the panel by itself: it is how you start asking.
        await ask.first(page);

        const panel = panelOf(page);
        await expect(panel).toBeVisible();
        await expect(panel).toContainText('Sentence');
        await expect(panel).toContainText('s1');

        // Removing the chip leaves the conversation alone.
        await panel.getByRole('button', { name: 'Remove' }).click();
        await expect(panel).not.toContainText('Sentence');
      });
    }

    test('the panel picks which assistant answers, while the thread is new', async ({ page }) => {
      await open(page, two);
      await toggle(page).click();
      await expect(panelOf(page)).toBeVisible();

      // The assistant's name IS the picker while the conversation is new: its
      // name, never the raw model id (RP-5).
      const picker = panelOf(page).getByRole('combobox', { name: 'Assistant' });
      await expect(picker).toHaveText(stub[0].serviceName);
      await picker.click();
      await page.getByRole('option', { name: two[1].serviceName }).click();
      await expect(picker).toHaveText(two[1].serviceName);
    });

    test('the pick is kept over a reload, and while its assistant is offline', async ({ page }) => {
      const picker = panelOf(page).getByRole('combobox', { name: 'Assistant' });
      await open(page, two);
      await toggle(page).click();
      await picker.click();
      const saved = page.waitForResponse(
        (r) => r.request().method() === 'PUT' && r.url().includes('assistant-choice'),
      );
      await page.getByRole('option', { name: two[1].serviceName }).click();
      await saved;

      // The panel comes back open.
      await page.reload();
      await expect(picker).toHaveText(two[1].serviceName);

      // The picked one offline, the panel names the one that answers instead.
      await withAssistant(page, [two[0], { ...two[1], online: false }]);
      await page.reload();
      await expect(panelOf(page).getByText(two[0].serviceName)).toBeVisible();
      await expect(picker).toHaveCount(0);

      await withAssistant(page, two);
      await page.reload();
      await expect(picker).toHaveText(two[1].serviceName);
    });

    test('the panel names the one assistant rather than offering a choice of one', async ({
      page,
    }) => {
      await open(page);
      await toggle(page).click();
      await expect(panelOf(page)).toBeVisible();
      await expect(panelOf(page).getByText(stub[0].serviceName)).toBeVisible();
      await expect(panelOf(page).getByRole('combobox', { name: 'Assistant' })).toHaveCount(0);
    });

    test('the PAGE scrolls, open or shut', async ({ page }) => {
      // The panel is fixed and the shell pads a gutter for it, so opening it
      // does not change what scrolls. It used to: the editor row was bounded to
      // the viewport and became its own scrollport, which is what every sticky
      // offset and every measured height in the app then had to agree with.
      await open(page);
      const scrolls = () =>
        page.evaluate(() => document.documentElement.scrollHeight > window.innerHeight + 1);
      await page.setViewportSize(SHORT_VIEWPORT);
      await expect.poll(scrolls).toBe(true);

      await toggle(page).click();
      await expect(panelOf(page)).toBeVisible();
      expect(await scrolls()).toBe(true);

      await page.getByRole('button', { name: 'Hide the assistant' }).click();
      await expect(panelOf(page)).toHaveCount(0);
      await expect.poll(scrolls).toBe(true);
    });

    test('a width survives a reload', async ({ page }) => {
      await open(page);
      await toggle(page).click();
      // The dock slides in, and a grip measured mid-slide is not where the
      // mouse finds it a moment later.
      await settled(panelOf(page));
      const before = (await panelOf(page).boundingBox()).width;

      const grip = page.getByRole('separator', { name: 'Resize the assistant' });
      const g = await grip.boundingBox();
      await page.mouse.move(g.x + g.width / 2, g.y + g.height / 2);
      await page.mouse.down();
      await page.mouse.move(g.x - 90, g.y + g.height / 2, { steps: 8 });
      await page.mouse.up();

      const widened = (await panelOf(page).boundingBox()).width;
      expect(widened).toBeGreaterThan(before + 40);

      // Both the width and the open state are remembered, so it comes back open
      // at the width it was dragged to.
      await page.reload();
      await expect(panelOf(page)).toBeVisible();
      const after = (await panelOf(page).boundingBox()).width;
      expect(Math.abs(after - widened)).toBeLessThan(3);
    });

    test("the panel does not build the tab's chrome", async ({ page }) => {
      await open(page);
      await toggle(page).click();
      const dock = panelOf(page);
      await expect(dock).toBeVisible();

      // These were once hidden with CSS, which still built every conversation
      // row and every starter prompt inside a 400px panel. They are not
      // rendered at all now, so the assertion is on the DOM and not on what is
      // visible: `toContainText` reads hidden text too, which is how it was
      // missed by hand.
      await expect(dock.locator('text=Conversations are private')).toHaveCount(0);
      await expect(dock.getByText(starterPrompt)).toHaveCount(0);

      // What it does carry: the conversation, and a way to the full tab.
      await expect(dock.getByRole('textbox')).toBeVisible();
      await expect(dock.getByRole('button', { name: 'New conversation' })).toBeVisible();
    });

    test('a file of the conversation is kept in the project, and only when asked', async ({
      page,
    }) => {
      const c = client();
      const id = `kept-${Date.now()}`;
      const key = (kind) => `${app}:assistant:${projectId()}:${kind}`;
      const at = new Date().toISOString();
      const records = {
        [key(`file:${id}:q1:part:0`)]: 'Page 1. Nasu.\n',
        [key(`file:${id}:r1:part:0`)]: 'form,gloss\nnasu,bird\n',
        [key(`conv:${id}`)]: {
          messages: [
            { role: 'user', content: 'Make a table.' },
            { role: 'assistant', content: 'Here it is.' },
          ],
          display: [
            {
              kind: 'user',
              text: 'Make a table.',
              files: [{ id: 'q1', name: 'grammar.pdf', bytes: 14, lines: 1, chunks: 1 }],
            },
            {
              kind: 'assistant',
              text: 'Here it is.',
              files: [{ id: 'r1', name: 'kept.csv', bytes: 21, lines: 2, chunks: 1, made: true }],
            },
          ],
        },
        [key(`meta:${id}`)]: {
          id,
          title: 'Make a table.',
          createdAt: at,
          updatedAt: at,
          serviceId: stub[0].serviceId,
          model: 'test/model',
          turns: 1,
          pending: null,
        },
      };
      const names = async () => (await c.files.list(projectId())).map((f) => f.name).sort();
      const before = await names();
      try {
        for (const [k, v] of Object.entries(records)) await c.userData.put(userId(), k, v);
        await seedAuth(page);
        await withAssistant(page);
        await openDocument(page);
        await toggle(page).click();
        const panel = panelOf(page);
        const actions = (name) => panel.getByRole('button', { name: `Actions for ${name}` });
        const toast = page.locator('[data-sonner-toast]');

        // Of a PDF only the text is there to be kept.
        await actions('grammar.pdf').click();
        await expect(page.getByRole('menuitem')).toHaveText(['Keep text in project files']);
        expect(await names()).toEqual(before);
        await page.getByRole('menuitem').click();
        await expect(toast).toContainText('Kept grammar.pdf.txt in project files.');

        await actions('kept.csv').click();
        const downloading = page.waitForEvent('download');
        await page.getByRole('menuitem', { name: 'Download' }).click();
        const chunks = [];
        for await (const chunk of await (await downloading).createReadStream()) chunks.push(chunk);
        await actions('kept.csv').click();
        await page.getByRole('menuitem', { name: 'Keep in project files' }).click();
        const said = toast.filter({ hasText: 'Kept kept.csv in project files.' });
        await expect(said).toBeVisible();
        const kept = (await c.files.list(projectId())).find((f) => f.name === 'kept.csv');
        const bytes = Buffer.from(await (await c.files.download(kept.id)).arrayBuffer());
        expect(bytes.equals(Buffer.concat(chunks))).toBe(true);

        await said.getByRole('link', { name: 'project files' }).click();
        await expect(fileRow(page, 'kept.csv')).toBeVisible();
        await expect(fileRow(page, 'grammar.pdf.txt')).toBeVisible();
      } finally {
        for (const k of Object.keys(records)) await c.userData.delete(userId(), k).catch(() => {});
        for (const f of await c.files.list(projectId())) {
          if (['kept.csv', 'grammar.pdf.txt'].includes(f.name)) await c.files.delete(f.id);
        }
      }
    });

    test('one of the project files is attached to a message', async ({ page }) => {
      const c = client();
      const made = [];
      for (const [name, text] of [
        ['style.md', '# Glosses'],
        ['nasu.wav', 'x'],
      ]) {
        made.push(await c.files.create(projectId(), new Blob([text]), { name }));
      }
      try {
        await open(page);
        await toggle(page).click();
        const panel = panelOf(page);
        const button = panel.getByRole('button', { name: 'Attach from project files' });
        await button.click();
        // Typed straight after the press, with no wait for the box.
        await page.keyboard.type('s');
        const dialog = page.getByRole('dialog', { name: 'Project files' });
        await expect(dialog.getByRole('textbox')).toHaveValue('s');
        // Closed with none chosen, the keyboard is back on the button.
        await page.keyboard.press('Escape');
        await expect(dialog).toHaveCount(0);
        await expect(button).toBeFocused();
        await page.keyboard.press('Enter');
        const wav = dialog.getByRole('button', { name: /^nasu\.wav/ });
        await expect(wav).toBeDisabled();
        await expect(wav).toContainText('Not a kind the assistant reads');
        await dialog.getByRole('button', { name: /^style\.md/ }).click();
        await expect(dialog).toHaveCount(0);
        await expect(panel.getByRole('button', { name: 'Remove style.md' })).toBeVisible();
        await expect(panel.getByRole('textbox')).toBeFocused();
      } finally {
        for (const f of made) await c.files.delete(f.id);
      }
    });

    test('a file of the computer is chosen from the paperclip', async ({ page }) => {
      await open(page);
      await toggle(page).click();
      const panel = panelOf(page);
      const choosing = page.waitForEvent('filechooser');
      await panel.getByRole('button', { name: 'Attach a file' }).focus();
      await page.keyboard.press('Enter');
      await (
        await choosing
      ).setFiles([{ name: 'own.txt', mimeType: 'text/plain', buffer: Buffer.from('ka') }]);
      await expect(panel.getByRole('button', { name: 'Remove own.txt' })).toBeVisible();
    });

    if (ask) {
      test('Ask keeps the reader where they were', async ({ page }) => {
        // Opening the panel used to dump the reader at the top of the document:
        // measuring the docked height puts the page at the top to do it, and the
        // discarded offset was the reader's place. Worst on "Ask", whose whole
        // point is the sentence in front of you. The dock is fixed in the shell
        // now, so nothing measures anything and the page is never touched, and
        // the assertion is correspondingly stronger: the scroll position is not
        // restored to within a line, it is UNCHANGED.
        await seedAuth(page);
        await withAssistant(page);
        await page.setViewportSize(SHORT_VIEWPORT);
        await openDocument(page);

        const { watch, click } = await ask.last(page);
        await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
        const scrolledTo = await page.evaluate(() => window.scrollY);
        const before = await watch.boundingBox();

        await click();
        await expect(panelOf(page)).toBeVisible();
        expect(await page.evaluate(() => window.scrollY)).toBe(scrolledTo);

        // The sentence asked about is still on screen, within a line of where it
        // was. Not exactly where it was: the dock takes width, so the column
        // narrows and what is above re-wraps. That reflow is the reason for a
        // tolerance here, and it is why the scroll position above is the
        // assertion that can be exact.
        const after = await watch.boundingBox();
        expect(after).not.toBeNull();
        expect(after.y).toBeGreaterThan(0);
        expect(after.y).toBeLessThan(SHORT_VIEWPORT.height);
        expect(Math.abs(after.y - before.y)).toBeLessThan(80);
      });
    }
  });
};
