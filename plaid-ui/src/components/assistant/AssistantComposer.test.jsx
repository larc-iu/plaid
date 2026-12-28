import { describe, it, expect, vi, beforeEach } from 'vitest';
import { useRef, useState } from 'react';
import { renderComponent, all } from '../../test/renderComponent.jsx';
import { AssistantComposer } from './AssistantComposer.jsx';
import { mentionsClient as fakeClient } from '../../test/fakeClient.js';

// The composer mounted, because what it has to get right is the keyboard. The
// `@` list takes Enter before the Enter that sends, Escape closes the list and
// leaves the typed text alone, and Shift+Enter is the newline the placeholder
// promises rather than a send. The hook under it is covered on its own
// (useMentions.test.jsx) and takes every key as an argument, so only a mount
// can show that the composer hands them over in that order.

const SERVICE = { serviceId: 'a', serviceName: 'Assistant one' };
const SECOND = { serviceId: 'b', serviceName: 'Assistant two' };

const choiceOf = (over = {}) => ({
  service: SERVICE,
  assistants: [SERVICE],
  choose: vi.fn(),
  canChoose: false,
  wentOffline: false,
  ...over,
});

const SENTENCES = () => [
  {
    group: 'Sentences',
    items: [
      { value: 's1', label: 's1', hint: 'Todos los seres humanos' },
      { value: 's2', label: 's2', hint: 'nacen libres' },
    ],
  },
];

const mount = async ({
  client = fakeClient(),
  choice = choiceOf(),
  onSend = vi.fn(),
  offer,
  ...rest
} = {}) => {
  const Host = () => {
    const [text, setText] = useState('');
    const inputRef = useRef(null);
    return (
      <AssistantComposer
        client={client}
        projectId="p1"
        choice={choice}
        text={text}
        setText={setText}
        inputRef={inputRef}
        canSend
        onSend={onSend}
        mentionOffer={offer}
        {...rest}
      />
    );
  };
  const view = await renderComponent(<Host />);
  const box = view.container.querySelector('textarea');
  // Type `value` with the caret at its end, the way a keyboard leaves it.
  const type = (value) =>
    view.step(() => {
      const setter = Object.getOwnPropertyDescriptor(
        window.HTMLTextAreaElement.prototype,
        'value',
      ).set;
      setter.call(box, value);
      box.selectionStart = value.length;
      box.selectionEnd = value.length;
      box.dispatchEvent(new Event('input', { bubbles: true }));
    });
  const press = (key, init = {}) =>
    view.step(async () => {
      box.dispatchEvent(
        new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }),
      );
      // The pick that Enter makes puts the caret back after a paint.
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  const rows = () => all(view.container, '[data-active]').map((n) => n.textContent);
  return { ...view, box, onSend, client, choice, type, press, rows };
};

beforeEach(() => vi.clearAllMocks());

describe('AssistantComposer', () => {
  it('names its box, whose placeholder changes with what is going on', async () => {
    const m = await mount();
    expect(m.box.getAttribute('aria-label')).toBe('Message');
    await m.unmount();
  });

  it('says a tab that holds no conversation is read-only, with no plan prompt', async () => {
    const m = await mount({ held: true, pendingPlan: true, canSend: false });
    expect(m.box.getAttribute('placeholder')).toBe('Read-only in this tab');
    await m.unmount();
  });

  it('sends on Enter', async () => {
    const m = await mount();
    await m.type('gloss it');
    await m.press('Enter');
    expect(m.onSend).toHaveBeenCalledTimes(1);
    await m.unmount();
  });

  it('leaves Shift+Enter to the newline the placeholder promises', async () => {
    const m = await mount();
    await m.type('first line');
    await m.press('Enter', { shiftKey: true });
    expect(m.onSend).not.toHaveBeenCalled();
    expect(m.box.value).toBe('first line');
    await m.unmount();
  });

  // The Enter that confirms an input method's candidate (Chinese, Japanese)
  // is the input method's: Chrome flags it `isComposing`, Safari reports it
  // as keyCode 229.
  it('never sends on the Enter that ends an input-method composition', async () => {
    const m = await mount();
    await m.type('请帮我');
    await m.press('Enter', { isComposing: true });
    await m.step(() => {
      const e = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
      Object.defineProperty(e, 'keyCode', { value: 229 });
      m.box.dispatchEvent(e);
    });
    expect(m.onSend).not.toHaveBeenCalled();
    await m.press('Enter');
    expect(m.onSend).toHaveBeenCalledTimes(1);
    await m.unmount();
  });

  it('leaves the `@` list alone on the Enter of a composition', async () => {
    const m = await mount({ offer: SENTENCES });
    await m.type('about @libres');
    await m.press('Enter', { isComposing: true });
    expect(m.box.value).toBe('about @libres');
    expect(m.rows()).toEqual(['s2nacen libres']);
    expect(m.onSend).not.toHaveBeenCalled();
    await m.unmount();
  });

  it('takes Enter for the `@` list instead of sending', async () => {
    // The one real risk in the gesture: this composer sends on Enter, so the
    // list has to be asked first.
    const m = await mount({ offer: SENTENCES });
    await m.type('about @libres');
    expect(m.rows()).toEqual(['s2nacen libres']);
    await m.press('Enter');
    expect(m.onSend).not.toHaveBeenCalled();
    expect(m.box.value).toBe('about s2 ');
    expect(m.rows()).toEqual([]);
    await m.unmount();
  });

  it('takes a space typed right after a pick as the one the pick put there (H8-ASSISTANT)', async () => {
    const m = await mount({ offer: SENTENCES });
    await m.type('about @libres');
    await m.press('Enter');
    expect(m.box.value).toBe('about s2 ');
    m.box.selectionStart = m.box.value.length;
    m.box.selectionEnd = m.box.value.length;
    let spaced = null;
    await m.step(() => {
      const e = new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true });
      m.box.dispatchEvent(e);
      spaced = e.defaultPrevented;
    });
    expect(spaced).toBe(true);
    // Only the first: a second space is the reader's own.
    await m.step(() => {
      const e = new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true });
      m.box.dispatchEvent(e);
      spaced = e.defaultPrevented;
    });
    expect(spaced).toBe(false);
    await m.unmount();
  });

  it('closes the list on Escape and keeps what was typed', async () => {
    const m = await mount({ offer: SENTENCES });
    await m.type('about @s');
    expect(m.rows()).toHaveLength(2);
    await m.press('Escape');
    expect(m.rows()).toEqual([]);
    expect(m.box.value).toBe('about @s');
    expect(m.onSend).not.toHaveBeenCalled();
    await m.unmount();
  });

  it('names the assistant that replaces one gone offline, and offers the choice', async () => {
    const m = await mount({
      choice: choiceOf({ wentOffline: true, canChoose: true, assistants: [SERVICE, SECOND] }),
    });
    expect(m.container.textContent).toContain(
      'The assistant this conversation started with is offline',
    );
    expect(m.container.textContent).toContain('Assistant one');
    expect(m.container.querySelector('[aria-label="Assistant"]')).not.toBeNull();
    await m.unmount();
  });

  it('offers no substitute picker where there is nothing to choose between', async () => {
    const m = await mount({ choice: choiceOf({ wentOffline: true }) });
    expect(m.container.textContent).toContain(
      'The assistant this conversation started with is offline',
    );
    expect(m.container.querySelector('[aria-label="Assistant"]')).toBeNull();
    await m.unmount();
  });
});

// A file arriving: the three gestures, and the chips they leave. The chat owns
// what is attached (AssistantChat's send stores it), so what the composer has
// to get right is handing every gesture over and drawing what it is given.
describe('AssistantComposer attachments', () => {
  const FILE = { name: 'wordlist.csv' };
  const ATTACHED = [{ id: 'f1', name: 'wordlist.csv', bytes: 2400, lines: 30 }];

  // An event carrying files the way a browser's does, which happy-dom cannot
  // build: a DataTransfer is not constructible here.
  const fire = (target, type, field, files, types = ['Files']) => {
    const e = new Event(type, { bubbles: true, cancelable: true });
    Object.defineProperty(e, field, { value: { files, types } });
    target.dispatchEvent(e);
    return e;
  };

  it('offers no paperclip where nothing can take a file', async () => {
    const m = await mount();
    expect(m.container.querySelector('[aria-label="Attach a file"]')).toBeNull();
    await m.unmount();
  });

  it('opens the file chooser from the paperclip, and the project files from the button beside it', async () => {
    const onAttach = vi.fn();
    const client = {
      ...fakeClient(),
      files: {
        list: vi.fn(async () => [
          { id: 'f1', name: 'style.md', size: 9, createdAt: '2026-12-01T10:00:00Z' },
        ]),
        download: vi.fn(async () => new Blob(['# Glosses'])),
      },
    };
    const m = await mount({ onAttach, client });
    const button = (label) => m.container.querySelector(`[aria-label="${label}"]`);
    const dialog = () => document.querySelector('[role="dialog"]');
    const click = vi.spyOn(m.container.querySelector('input[type="file"]'), 'click');
    await m.step(() => button('Attach a file').click());
    expect(click).toHaveBeenCalledTimes(1);
    expect(client.files.list).not.toHaveBeenCalled();

    // Closed with none chosen, the keyboard goes back to the button.
    const project = button('Attach from project files');
    project.focus();
    await m.step(() => project.click());
    expect(client.files.list).toHaveBeenCalledWith('p1');
    await m.step(() =>
      dialog().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })),
    );
    await m.step(() => new Promise((r) => setTimeout(r, 0)));
    expect(dialog()).toBeNull();
    expect(document.activeElement).toBe(project);
    expect(onAttach).not.toHaveBeenCalled();

    await m.step(() => project.click());
    await m.step(() => dialog().querySelector('li button').click());
    await m.step(() => new Promise((r) => setTimeout(r, 0)));
    const [[[file]]] = onAttach.mock.calls;
    expect(file.name).toBe('style.md');
    expect(dialog()).toBeNull();
    expect(document.activeElement).toBe(m.box);
    await m.unmount();
  });

  it('hands over a picked file', async () => {
    const onAttach = vi.fn();
    const m = await mount({ onAttach });
    const input = m.container.querySelector('input[type="file"]');
    expect(input.getAttribute('accept')).toContain('.csv');
    Object.defineProperty(input, 'files', { value: [FILE], configurable: true });
    await m.step(() => input.dispatchEvent(new Event('change', { bubbles: true })));
    expect(onAttach).toHaveBeenCalledWith([FILE]);
    await m.unmount();
  });

  it('takes a file dropped anywhere on the composer', async () => {
    const onAttach = vi.fn();
    const m = await mount({ onAttach });
    const zone = m.container.firstElementChild;
    await m.step(() => fire(zone, 'dragover', 'dataTransfer', []));
    await m.step(() => fire(m.box, 'drop', 'dataTransfer', [FILE]));
    expect(onAttach).toHaveBeenCalledWith([FILE]);
    await m.unmount();
  });

  it('takes a pasted file and leaves pasted text to the box', async () => {
    const onAttach = vi.fn();
    const m = await mount({ onAttach });
    await m.step(() => fire(m.box, 'paste', 'clipboardData', []));
    expect(onAttach).not.toHaveBeenCalled();
    await m.step(() => fire(m.box, 'paste', 'clipboardData', [FILE]));
    expect(onAttach).toHaveBeenCalledWith([FILE]);
    await m.unmount();
  });

  // Excel puts a picture of the copied cells beside their text.
  it('leaves cells copied from a spreadsheet to the box, as text', async () => {
    const onAttach = vi.fn();
    const m = await mount({ onAttach });
    const PICTURE = new File(['x'], 'image.png', { type: 'image/png' });
    const paste = async (files, text) => {
      const e = new Event('paste', { bubbles: true, cancelable: true });
      e.clipboardData = { files, getData: () => text };
      await m.step(() => m.box.dispatchEvent(e));
      return e.defaultPrevented;
    };
    expect(await paste([PICTURE], 'ka\tgo')).toBe(false);
    expect(onAttach).not.toHaveBeenCalled();
    // A file copied in a file manager, whose name comes as text.
    expect(await paste([FILE], 'wordlist.csv')).toBe(true);
    expect(onAttach).toHaveBeenCalledTimes(1);
    // A picture alone is still refused by name.
    expect(await paste([PICTURE], '')).toBe(true);
    await m.unmount();
  });

  // Chrome took two minutes over 2 MB of cells with the direction left open.
  it('fixes the direction of the box while a long text is pasted, and only then', async () => {
    const m = await mount({ onAttach: vi.fn() });
    const paste = (text) =>
      m.step(() => {
        const e = new Event('paste', { bubbles: true, cancelable: true });
        e.clipboardData = { files: [], getData: () => text };
        m.box.dispatchEvent(e);
      });
    let during;
    m.box.addEventListener('paste', () => queueMicrotask(() => (during = m.box.dir)));
    await paste('ka\tgo\n'.repeat(20_000));
    expect(during).toBe('ltr');
    await m.step(() => new Promise((r) => setTimeout(r, 5)));
    expect(m.box.dir).toBe('auto');
    await paste('ka\tgo');
    expect(during).toBe('auto');
    await m.unmount();
  });

  it('takes nothing while it cannot send', async () => {
    const onAttach = vi.fn();
    const m = await mount({ onAttach, canSend: false });
    let over;
    let drop;
    await m.step(() => {
      over = fire(m.box, 'dragover', 'dataTransfer', [FILE]);
      drop = fire(m.box, 'drop', 'dataTransfer', [FILE]);
    });
    expect(onAttach).not.toHaveBeenCalled();
    // Nor is the file the browser's, which would open it over the page.
    expect(over.defaultPrevented && drop.defaultPrevented).toBe(true);
    expect(over.dataTransfer.dropEffect).toBe('none');
    expect(m.container.querySelector('[aria-label="Attach a file"]').disabled).toBe(true);
    await m.unmount();
  });

  it('shows what is attached, and removes one', async () => {
    const onRemoveAttachment = vi.fn();
    const m = await mount({ onAttach: vi.fn(), attachments: ATTACHED, onRemoveAttachment });
    expect(m.container.textContent).toContain('wordlist.csv');
    expect(m.container.textContent).toContain('2 KB');
    await m.step(() => m.container.querySelector('[aria-label="Remove wordlist.csv"]').click());
    expect(onRemoveAttachment).toHaveBeenCalledWith('f1');
    await m.unmount();
  });

  it('will not send while a file is still being read', async () => {
    const m = await mount({ onAttach: vi.fn(), attaching: true });
    await m.type('count these');
    expect(m.container.querySelector('[title="Send"]').disabled).toBe(true);
    await m.unmount();
  });
});

// The other projects a conversation reads: the button beside the paperclip,
// offered only by an assistant that says how many it reads, and a chip each.
describe('AssistantComposer and other projects', () => {
  const B = { id: 'pB', name: 'Lamkang B' };
  const projectsClient = () => ({
    ...fakeClient(),
    projects: {
      ...fakeClient().projects,
      list: vi
        .fn()
        .mockResolvedValue([{ id: 'p1', name: 'Home' }, B, { id: 'pC', name: 'Lamkang C' }]),
    },
  });
  const addButton = (m) => m.container.querySelector('[aria-label="Add project"]');

  it('offers no button when the assistant names no number of projects', async () => {
    const m = await mount({ onAddProject: vi.fn(), maxProjects: null });
    expect(addButton(m)).toBeNull();
    await m.unmount();
  });

  it('offers the button beside the paperclip when it does', async () => {
    const m = await mount({ onAddProject: vi.fn(), maxProjects: 5 });
    expect(addButton(m).disabled).toBe(false);
    expect(addButton(m).title).toBe('Add project');
    await m.unmount();
  });

  it('is disabled at the cap, which counts the home project', async () => {
    const four = ['a', 'b', 'c', 'd'].map((id) => ({ id, name: id }));
    const m = await mount({ onAddProject: vi.fn(), maxProjects: 5, projects: four });
    // Reachable by keyboard, so its reason is: aria-disabled, and a press
    // opens nothing.
    expect(addButton(m).disabled).toBe(false);
    expect(addButton(m).getAttribute('aria-disabled')).toBe('true');
    expect(addButton(m).title).toBe('At most 5 projects');
    await m.step(() => addButton(m).click());
    expect(document.body.querySelector('[aria-label="Project"]')).toBeNull();
    await m.unmount();
  });

  it('shows a chip for each project, and removes one', async () => {
    const onRemoveProject = vi.fn();
    const m = await mount({
      onAddProject: vi.fn(),
      maxProjects: 5,
      projects: [B],
      onRemoveProject,
    });
    expect(m.container.textContent).toContain('Lamkang B');
    await m.step(() => m.container.querySelector('[aria-label="Remove Lamkang B"]').click());
    expect(onRemoveProject).toHaveBeenCalledWith('pB');
    await m.unmount();
  });

  it('lists the projects not yet in the conversation, and adds the one picked', async () => {
    const onAddProject = vi.fn().mockResolvedValue(true);
    const client = projectsClient();
    const m = await mount({ client, onAddProject, maxProjects: 5, projects: [B] });
    await m.step(() => addButton(m).click());
    await m.step(() => new Promise((resolve) => setTimeout(resolve, 0)));
    const options = all(document.body, '[role="option"]').map((n) => n.textContent);
    expect(options).toEqual(['Lamkang C']);
    await m.step(() => document.body.querySelector('[role="option"]').click());
    expect(onAddProject).toHaveBeenCalledWith({ id: 'pC', name: 'Lamkang C' });
    await m.unmount();
  });

  it('tells two projects of one name apart by their document count', async () => {
    const client = {
      ...fakeClient(),
      projects: {
        ...fakeClient().projects,
        list: vi.fn().mockResolvedValue([
          { id: 'p1', name: 'Home' },
          { id: 'pX', name: 'Lezgi', documentCount: 12 },
          { id: 'pY', name: 'Lezgi', documentCount: 1 },
          { id: 'pC', name: 'Lamkang C', documentCount: 3 },
        ]),
      },
    };
    const onAddProject = vi.fn().mockResolvedValue(true);
    const m = await mount({ client, onAddProject, maxProjects: 5 });
    await m.step(() => addButton(m).click());
    await m.step(() => new Promise((resolve) => setTimeout(resolve, 0)));
    const options = all(document.body, '[role="option"]').map((n) => n.textContent);
    expect(options).toEqual(
      expect.arrayContaining(['Lezgi · 12 documents', 'Lezgi · 1 document', 'Lamkang C']),
    );
    const second = all(document.body, '[role="option"]').find((n) =>
      n.textContent.endsWith('1 document'),
    );
    await m.step(() => second.click());
    expect(onAddProject).toHaveBeenCalledWith({ id: 'pY', name: 'Lezgi' });
    await m.unmount();
  });

  it('tells two projects of one name and one document count apart by their language', async () => {
    const client = {
      ...fakeClient(),
      projects: {
        ...fakeClient().projects,
        list: vi.fn().mockResolvedValue([
          { id: 'p1', name: 'Home' },
          { id: 'pX', name: 'Stories', documentCount: 3, config: { lang: 'Lezgi' } },
          { id: 'pY', name: 'Stories', documentCount: 3, config: { lang: 'Kalamang' } },
        ]),
      },
    };
    const m = await mount({
      client,
      onAddProject: vi.fn().mockResolvedValue(true),
      maxProjects: 5,
      projectLanguage: (p) => p.config?.lang || '',
    });
    await m.step(() => addButton(m).click());
    await m.step(() => new Promise((resolve) => setTimeout(resolve, 0)));
    const options = all(document.body, '[role="option"]').map((n) => n.textContent);
    expect(options).toEqual(['Stories · Lezgi', 'Stories · Kalamang']);
    await m.unmount();
  });
});
