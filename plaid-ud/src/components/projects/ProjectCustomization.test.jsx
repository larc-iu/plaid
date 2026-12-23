import { describe, it, expect, vi, beforeEach } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { renderComponent } from '@ui/test/renderComponent.jsx';

// One rule for Save in every app: the default button, disabled until its
// section differs from what is stored. This tab has one Save for all of it, and
// it used to be enabled with nothing changed.

const managed = vi.hoisted(() => ({ current: null }));
vi.mock('@ui/hooks/useManagedProject.js', () => ({ useManagedProject: () => managed.current }));
vi.mock('../../contexts/AuthContext.jsx', () => ({ useAuth: () => ({ getClient: () => null }) }));
const feedback = vi.hoisted(() => ({ notifySuccess: vi.fn(), notifyError: vi.fn() }));
vi.mock('../../utils/feedback.jsx', () => feedback);

// The tab reads the project only through this resolver, so a hand-made answer
// stands in for a configured project.
const info = vi.hoisted(() => ({
  isConfigured: true,
  vocab: {
    upos: ['NOUN', 'VERB'],
    xpos: [],
    deprel: ['nsubj'],
    featureInventory: { list: [{ key: 'Number', values: ['Sing'] }] },
  },
  colors: { upos: {}, deprel: {} },
  modes: {},
  descriptions: { upos: {}, xpos: {}, deprel: {}, feats: {} },
}));
vi.mock('../../utils/udLayerUtils.js', async (orig) => ({
  ...(await orig()),
  getUdLayerInfo: () => info,
}));

const { ProjectCustomization } = await import('./ProjectCustomization.jsx');
const { autoColor } = await import('../../utils/udVocab.js');

// A typed value, as React hears it from the keyboard.
const type = (input, value) => {
  Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(
    input,
    value,
  );
  input.dispatchEvent(new Event('input', { bubbles: true }));
};
const { hasUnsavedDraft } = await import('@ui/hooks/useUnsavedDraft.js');

const button = (root, text) =>
  [...root.querySelectorAll('button')].find((b) => b.textContent.trim() === text);

const mount = () =>
  renderComponent(
    <MemoryRouter>
      <ProjectCustomization />
    </MemoryRouter>,
  );

beforeEach(() => {
  managed.current = {
    project: { id: 'p1', name: 'P', config: {} },
    loading: false,
    fetchProject: vi.fn(),
    canConfigure: true,
  };
});

describe('UD customization', () => {
  it('keeps Save disabled until something on the tab changes, and again once undone', async () => {
    const view = await mount();
    const save = button(view.container, 'Save');
    expect(save.disabled).toBe(true);
    await view.step(() => button(view.container, 'Add feature').click());
    expect(save.disabled).toBe(false);
    await view.step(() => view.container.querySelector('[aria-label="Remove feature"]').click());
    expect(save.disabled).toBe(true);
    await view.unmount();
  });

  // Q2-UD-POLISH-5: a change at the top of the page was dropped without a word
  // by a tab click, with its Save a long page below.
  it('asks before leaving with a change made, and keeps Save at the bottom of the window', async () => {
    const view = await mount();
    expect(hasUnsavedDraft()).toBe(null);
    await view.step(() => button(view.container, 'Add feature').click());
    expect(hasUnsavedDraft()).toBe('The change to these settings');
    const bar = button(view.container, 'Save').parentElement;
    expect(bar.className.split(/\s+/)).toContain('sticky');
    expect(bar.textContent).toContain('Not saved');
    await view.unmount();
    expect(hasUnsavedDraft()).toBe(null);
  });

  it('draws a feature row trash grey, red only on hover', async () => {
    const view = await mount();
    const trash = view.container.querySelector('[aria-label="Remove Number"]');
    const classes = trash.className.split(/\s+/);
    expect(classes).toContain('text-muted-foreground');
    expect(classes).toContain('hover:text-destructive');
    expect(classes).not.toContain('text-destructive');
    await view.unmount();
  });

  // H18-2: emptying a hex box filled it again with the automatic color, so a
  // hex typed next was appended to it, and a malformed one was saved.
  it('leaves an emptied hex box empty, showing the automatic color as its placeholder', async () => {
    const view = await mount();
    const hex = view.container.querySelector('[aria-label="VERB hex"]');
    expect(hex.value).toBe('');
    expect(hex.placeholder).toBe(autoColor('VERB'));
    await view.step(() => type(hex, '#00ff00'));
    expect(hex.value).toBe('#00ff00');
    await view.step(() => type(hex, ''));
    expect(hex.value).toBe('');
    await view.unmount();
  });

  it('refuses to save a hex that is not a color, and says which', async () => {
    feedback.notifyError.mockClear();
    const view = await mount();
    const hex = view.container.querySelector('[aria-label="NOUN hex"]');
    await view.step(() => type(hex, '#12'));
    expect(hex.getAttribute('aria-invalid')).toBe('true');
    await view.step(() => button(view.container, 'Save').click());
    expect(feedback.notifyError).toHaveBeenCalledWith(
      'NOUN: "#12" is not a color of the form #RGB or #RRGGBB.',
      'UD settings not saved',
    );
    expect(managed.current.fetchProject).not.toHaveBeenCalled();
    await view.unmount();
  });

  // H3-7-2: an emptied list was saved as [], which reads as no list, so the
  // full default came back after a reload while the page said "saved" and
  // stayed unsaved. An empty UPOS or relation list is refused, by name.
  for (const [tag, card] of [
    ['NOUN', 'UPOS tags'],
    ['nsubj', 'Dependency relations'],
  ]) {
    it(`refuses to save an empty ${card} list, and says which`, async () => {
      feedback.notifyError.mockClear();
      const view = await mount();
      const chips = () => [...view.container.querySelectorAll('[aria-label^="Remove "]')];
      const others = { NOUN: ['VERB'], nsubj: [] }[tag];
      for (const t of [tag, ...others]) {
        await view.step(() =>
          chips()
            .find((b) => b.getAttribute('aria-label') === `Remove ${t}`)
            .click(),
        );
      }
      await view.step(() => button(view.container, 'Save').click());
      expect(feedback.notifyError).toHaveBeenCalledWith(
        `${card}: the list is empty.`,
        'UD settings not saved',
      );
      expect(managed.current.fetchProject).not.toHaveBeenCalled();
      await view.unmount();
    });
  }

  // REV-HFU-4: a colour whose tag is no longer listed has no box to correct
  // it in, so it does not hold Save back.
  it('saves past a bad colour on a tag no longer listed', async () => {
    feedback.notifyError.mockClear();
    const view = await mount();
    await view.step(() => type(view.container.querySelector('[aria-label="NOUN hex"]'), '#12'));
    await view.step(() => view.container.querySelector('[aria-label="Remove NOUN"]').click());
    expect(view.container.querySelector('[aria-label="NOUN hex"]')).toBeNull();
    await view.step(async () => {
      button(view.container, 'Save').click();
      await new Promise((r) => setTimeout(r, 0));
    });
    const messages = feedback.notifyError.mock.calls.map((c) => String(c[0]));
    expect(messages.some((m) => m.includes('is not a color'))).toBe(false);
    await view.unmount();
  });

  // REV-HFU-8: a three-digit hex was stored before the check, so it still is,
  // as typed, and the swatch shows it.
  it('takes a three-digit hex as it was taken before', async () => {
    feedback.notifyError.mockClear();
    const view = await mount();
    const hex = view.container.querySelector('[aria-label="NOUN hex"]');
    await view.step(() => type(hex, '#F00'));
    expect(hex.getAttribute('aria-invalid')).toBe(null);
    expect(view.container.querySelector('[aria-label="NOUN color"]').value).toBe('#ff0000');
    await view.step(async () => {
      button(view.container, 'Save').click();
      await new Promise((r) => setTimeout(r, 0));
    });
    const messages = feedback.notifyError.mock.calls.map((c) => String(c[0]));
    expect(messages.some((m) => m.includes('is not a color'))).toBe(false);
    await view.unmount();
  });

  const saveAndRead = async (view) => {
    feedback.notifyError.mockClear();
    await view.step(() => button(view.container, 'Save').click());
    expect(managed.current.fetchProject).not.toHaveBeenCalled();
    return feedback.notifyError.mock.calls[0];
  };

  // core-layers-constraints-r2#2: as an emptied tag list, it came back whole.
  it('refuses to save an empty feature inventory', async () => {
    const view = await mount();
    await view.step(() => view.container.querySelector('[aria-label="Remove Number"]').click());
    expect(await saveAndRead(view)).toEqual([
      'Feature inventory: the list is empty.',
      'UD settings not saved',
    ]);
  });

  // core-layers-constraints-r2#1: only one of the two rows was read back.
  it('refuses to save a feature listed twice, and says which', async () => {
    const view = await mount();
    await view.step(() => button(view.container, 'Add feature').click());
    const names = view.container.querySelectorAll('[aria-label="Feature name"]');
    await view.step(() => type(names[names.length - 1], ' Number '));
    expect(await saveAndRead(view)).toEqual([
      'Feature inventory: Number is listed twice.',
      'UD settings not saved',
    ]);
  });

  // ud-editor-r1#3: a new relation is `dep`, or `root` on the root, so a
  // closed list without one of them refused every relation drawn.
  it('refuses to close a relation list without dep or root, and says which', async () => {
    const view = await mount();
    await view.step(() => view.container.querySelector('#deprel-closed').click());
    const [message] = await saveAndRead(view);
    expect(message).toBe(
      'Dependency relations: a closed list needs dep, the label a new relation gets.',
    );
  });

  // A field name is refused with its reason, which goes with the next letter.
  // A tag typed twice is dropped without one.
  it('says why a field name is refused, and takes no field out on Backspace', async () => {
    const view = await mount();
    const press = (input, key) =>
      input.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    const box = view.container.querySelector('input[aria-label="Document fields"]');
    const list = box.parentElement;
    const chips = () => list.querySelectorAll('button').length;
    await view.step(() => type(box, 'genre'));
    await view.step(() => press(box, 'Enter'));
    expect(chips()).toBe(1);
    expect(box.value).toBe('');
    for (const refused of ['a.b', 'genre']) {
      await view.step(() => type(box, refused));
      await view.step(() => press(box, 'Enter'));
      expect(chips()).toBe(1);
      expect(box.value).toBe(refused);
      expect(list.querySelector('p.text-destructive')).not.toBe(null);
      await view.step(() => type(box, `${refused}x`));
      expect(list.querySelector('p')).toBe(null);
      await view.step(() => type(box, ''));
    }
    await view.step(() => press(box, 'Backspace'));
    expect(chips()).toBe(1);

    const upos = view.container.querySelector('input[aria-label="UPOS tags"]');
    const tags = () => upos.parentElement.querySelectorAll('button').length;
    await view.step(() => type(upos, 'NOUN'));
    await view.step(() => press(upos, 'Enter'));
    expect([tags(), upos.value]).toEqual([2, '']);
    expect(upos.parentElement.querySelector('p')).toBe(null);
    await view.step(() => press(upos, 'Backspace'));
    expect(tags()).toBe(1);
    await view.unmount();
  });
});
