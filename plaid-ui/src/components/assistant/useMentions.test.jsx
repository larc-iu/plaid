import { describe, it, expect, vi, beforeEach } from 'vitest';
import { useRef, useState } from 'react';
import { renderComponent } from '../../test/renderComponent.jsx';
import { useMentions } from './useMentions.js';
import { mentionsClient as fakeClient } from '../../test/fakeClient.js';

// `@` in the composer. The pure arithmetic is mentions.test.js; this is the
// half that holds state: when the list is open, what feeds it, and which keys
// it takes before the composer sees them.

const key = (k) => {
  let taken = false;
  return { key: k, preventDefault: () => (taken = true), wasPrevented: () => taken };
};

const mount = async (client, { offer, enabled = true, projectId = 'p1' } = {}) => {
  const box = {};
  const Probe = ({ pid }) => {
    const [text, setText] = useState('');
    const inputRef = { current: null };
    box.text = text;
    box.setText = setText;
    box.mentions = useMentions({
      client,
      projectId: pid,
      enabled,
      text,
      setText,
      inputRef,
      offer,
    });
    return (
      <span data-testid="m">
        {box.mentions.open ? box.mentions.items.map((i) => i.value).join(',') || 'empty' : 'shut'}
      </span>
    );
  };
  const r = await renderComponent(<Probe pid={projectId} />);
  return {
    ...r,
    box,
    Probe,
    read: () => r.container.querySelector('[data-testid="m"]').textContent,
    // Type `value` and put the caret at its end, the way the composer does.
    async type(value) {
      await r.step(() => {
        box.setText(value);
        box.mentions.noteCaret(value.length);
      });
    },
  };
};

beforeEach(() => vi.clearAllMocks());

describe('useMentions', () => {
  it('stays shut until an `@` is typed, and does not read the documents before then', async () => {
    const client = fakeClient([{ name: 'Text 1' }]);
    const m = await mount(client);
    await m.type('a plain question');
    expect(m.read()).toBe('shut');
    expect(client.projects.listDocumentsPage).not.toHaveBeenCalled();
    await m.unmount();
  });

  it('offers what the screen has, then the project’s documents', async () => {
    const client = fakeClient([{ name: 'Text 1' }, { name: 'Text 2' }]);
    const offer = vi.fn(() => [{ group: 'Sentences', items: [{ value: 's1', label: 's1' }] }]);
    const m = await mount(client, { offer });
    await m.type('about @');
    expect(m.read()).toBe('s1,Text 1,Text 2');
    await m.unmount();
  });

  it('lists the documents by name in number order', async () => {
    // Core hands them back in plain string order, "(10)" before "(2)".
    const client = fakeClient([{ name: '(1) One' }, { name: '(10) Ten' }, { name: '(2) Two' }]);
    const m = await mount(client);
    await m.type('@');
    expect(m.read()).toBe('(1) One,(2) Two,(10) Ten');
    await m.unmount();
  });

  it('asks for one page of the project’s documents', async () => {
    const client = fakeClient([{ name: 'Text 1' }]);
    const m = await mount(client);
    await m.type('@');
    expect(client.projects.listDocumentsPage).toHaveBeenCalledWith('p1', { limit: 1000 });
    await m.unmount();
  });

  it('reads the documents once, and again for another project', async () => {
    const client = fakeClient([{ name: 'Text 1' }]);
    const m = await mount(client);
    await m.type('@');
    await m.type('@T');
    expect(client.projects.listDocumentsPage).toHaveBeenCalledTimes(1);
    await m.rerender(<m.Probe pid="p2" />);
    await m.type('@');
    expect(client.projects.listDocumentsPage).toHaveBeenCalledTimes(2);
    await m.unmount();
  });

  it('reads them again each time the list opens, showing the last ones meanwhile', async () => {
    const client = fakeClient([{ name: 'Text 1' }]);
    const m = await mount(client);
    await m.type('@');
    await m.type('');
    client.projects.listDocumentsPage.mockResolvedValue({ entries: [{ name: 'Story 1' }] });
    await m.type('@');
    expect(m.read()).toBe('Story 1');
    await m.type('');
    client.projects.listDocumentsPage.mockRejectedValue(new Error('no'));
    await m.type('@');
    expect(m.read()).toBe('Story 1');
    await m.unmount();
  });

  it('opens again for a new `@` where one was dismissed in an earlier message', async () => {
    const m = await mount(fakeClient([{ name: 'Text 1' }]));
    await m.type('@Te');
    await m.step(() => m.box.mentions.handleKeyDown(key('Escape')));
    expect(m.read()).toBe('shut');
    await m.type('');
    await m.type('@');
    expect(m.read()).toBe('Text 1');
    await m.unmount();
  });

  it('still offers the screen’s half when the documents cannot be read', async () => {
    const client = fakeClient([]);
    client.projects.listDocumentsPage.mockRejectedValue(new Error('no'));
    const offer = () => [{ group: 'Sentences', items: [{ value: 's1', label: 's1' }] }];
    const m = await mount(client, { offer });
    await m.type('@s');
    expect(m.read()).toBe('s1');
    expect(m.box.mentions.loading).toBe(false);
    await m.unmount();
  });

  it('narrows by what a sentence says, not only by its reference', async () => {
    const client = fakeClient([]);
    const offer = () => [
      {
        group: 'Sentences',
        items: [
          { value: 's1', label: 's1', hint: 'Todos los seres humanos' },
          { value: 's2', label: 's2', hint: 'nacen libres' },
        ],
      },
    ];
    const m = await mount(client, { offer });
    await m.type('@libres');
    expect(m.read()).toBe('s2');
    await m.unmount();
  });

  it('takes the arrows and Enter before the composer can send', async () => {
    const client = fakeClient([{ name: 'Text 1' }, { name: 'Text 2' }]);
    const m = await mount(client);
    await m.type('@Text');
    expect(m.box.mentions.items[0].id).toBe(m.box.mentions.activeId);

    const down = key('ArrowDown');
    await m.step(() => expect(m.box.mentions.handleKeyDown(down)).toBe(true));
    expect(down.wasPrevented()).toBe(true);
    expect(m.box.mentions.items[1].id).toBe(m.box.mentions.activeId);

    const enter = key('Enter');
    await m.step(() => expect(m.box.mentions.handleKeyDown(enter)).toBe(true));
    expect(enter.wasPrevented()).toBe(true);
    expect(m.box.text).toBe('Text 2 ');
    await m.unmount();
  });

  // On a busy page the next letters come before any frame, and they went in at
  // the end of the message, where the new text had left the caret.
  it('has the caret after the mention before the next key', async () => {
    const Box = () => {
      const [text, setText] = useState('see @Te for more');
      const inputRef = useRef(null);
      const client = useRef(fakeClient([{ name: 'Text 1' }])).current;
      const mentions = useMentions({
        client,
        projectId: 'p1',
        enabled: true,
        text,
        setText,
        inputRef,
      });
      return (
        <textarea
          ref={inputRef}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onSelect={mentions.trackCaret}
          onKeyDown={mentions.handleKeyDown}
        />
      );
    };
    const m = await renderComponent(<Box />);
    const box = m.container.querySelector('textarea');
    await m.step(() => {
      box.focus();
      box.setSelectionRange('see @Te'.length, 'see @Te'.length);
      // React's onSelect answers a key let go.
      box.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true }));
    });
    await m.step(() => {
      box.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
      );
      const at = 'see Text 1'.length;
      expect(box.value).toBe('see Text 1 for more');
      expect([box.selectionStart, box.selectionEnd]).toEqual([at, at]);
    });
    await m.unmount();
  });

  // Core puts no unique constraint on a document name. Tracked by the value it
  // inserts, two rows spelled alike are one row to the arrows: ArrowDown finds
  // the first index every time and the highlight never moves off it.
  it('walks past two documents of the same name', async () => {
    const client = fakeClient([{ name: 'Text 1' }, { name: 'Text 1' }, { name: 'Text 2' }]);
    const m = await mount(client);
    await m.type('@Text');
    const ids = m.box.mentions.items.map((i) => i.id);
    expect(new Set(ids).size).toBe(3);
    expect(m.box.mentions.activeId).toBe(ids[0]);

    for (const at of [1, 2]) {
      const down = key('ArrowDown');
      await m.step(() => m.box.mentions.handleKeyDown(down));
      expect(m.box.mentions.activeId).toBe(ids[at]);
    }
    await m.unmount();
  });

  it('leaves Enter alone when nothing is being mentioned', async () => {
    const client = fakeClient([]);
    const m = await mount(client);
    await m.type('just a question');
    const enter = key('Enter');
    expect(m.box.mentions.handleKeyDown(enter)).toBe(false);
    expect(enter.wasPrevented()).toBe(false);
    await m.unmount();
  });

  it('Escape shuts the list and leaves the typed text alone', async () => {
    const client = fakeClient([{ name: 'Text 1' }]);
    const m = await mount(client);
    await m.type('@Te');
    const esc = key('Escape');
    await m.step(() => expect(m.box.mentions.handleKeyDown(esc)).toBe(true));
    expect(m.read()).toBe('shut');
    expect(m.box.text).toBe('@Te');
    // It stays dismissed while the same `@` is being typed, and a new one
    // opens the list again.
    await m.type('@Tex');
    expect(m.read()).toBe('shut');
    await m.type('@Tex and @Te');
    expect(m.read()).toBe('Text 1');
    await m.unmount();
  });

  it('offers nothing while a message cannot be sent', async () => {
    const client = fakeClient([{ name: 'Text 1' }]);
    const m = await mount(client, { enabled: false });
    await m.type('@');
    expect(m.read()).toBe('shut');
    await m.unmount();
  });
});
