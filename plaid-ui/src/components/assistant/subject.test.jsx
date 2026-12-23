import { describe, it, expect, vi } from 'vitest';
import { renderComponent } from '../../test/renderComponent.jsx';
import { AssistantSubjectProvider } from './AssistantSubject.jsx';
import {
  useAskAssistant,
  useAssistantFocus,
  useAssistantFresh,
  useAssistantScope,
  useAssistantSubject,
  useStartConversation,
} from './subject.js';

// The screen publishes what it is showing and the shell's panel reads it. The
// two things worth pinning down: a screen that passes its callbacks inline
// (every screen does) must not re-publish on every render, and a screen
// leaving must not wipe a subject that has since been published.

// Renders whatever the panel would see, and counts how often it changed.
const Watcher = ({ seen }) => {
  const subject = useAssistantScope();
  seen.push(subject);
  return <span data-testid="subject">{subject ? `${subject.kind}:${subject.id}` : 'none'}</span>;
};

const Screen = ({ onApplied, ...props }) => {
  useAssistantSubject({ onApplied, ...props });
  return null;
};

const read = (container) => container.querySelector('[data-testid="subject"]').textContent;

// By object IDENTITY. A re-publish builds a NEW subject object, which is the
// thing the test below has to be able to see; collapsing by the values the
// panel keys on folded a re-publish carrying the same values into one entry, so
// that test could not have failed.
const distinct = (seen) => {
  const out = [];
  for (const s of seen) if (!out.length || out[out.length - 1] !== s) out.push(s);
  return out;
};

describe('useAssistantSubject', () => {
  it('publishes what the screen is showing', async () => {
    const seen = [];
    const { container, unmount } = await renderComponent(
      <AssistantSubjectProvider>
        <Watcher seen={seen} />
        <Screen projectId="p1" projectName="Lezgi" kind="document" id="d1" name="Text 1" />
      </AssistantSubjectProvider>,
    );
    expect(read(container)).toBe('document:d1');
    const last = seen[seen.length - 1];
    expect(last.projectId).toBe('p1');
    expect(last.projectName).toBe('Lezgi');
    expect(last.name).toBe('Text 1');
    await unmount();
  });

  it('does not re-publish when only the callbacks are new', async () => {
    // A screen writes `onApplied={() => …}` in its JSX, so every render hands
    // over a different function. Treating that as a new subject reset the
    // panel on every keystroke anywhere on the screen.
    const seen = [];
    const tree = (n) => (
      <AssistantSubjectProvider>
        <Watcher seen={seen} />
        <Screen
          projectId="p1"
          kind="document"
          id="d1"
          name="Text 1"
          onApplied={() => n}
          onFocusHere={() => n}
        />
      </AssistantSubjectProvider>
    );
    const { rerender, unmount } = await renderComponent(tree(1));
    const after = distinct(seen).length;
    await rerender(tree(2));
    await rerender(tree(3));
    expect(distinct(seen).length).toBe(after);
    await unmount();
  });

  it("reaches the screen's CURRENT callback, not the one it published with", async () => {
    // The published subject is held while the screen re-renders, so the panel
    // must not be holding a stale closure over the screen's old state.
    const first = vi.fn();
    const second = vi.fn();
    const seen = [];
    const tree = (fn) => (
      <AssistantSubjectProvider>
        <Watcher seen={seen} />
        <Screen projectId="p1" kind="document" id="d1" name="Text 1" onApplied={fn} />
      </AssistantSubjectProvider>
    );
    const { rerender, unmount } = await renderComponent(tree(first));
    await rerender(tree(second));
    seen[seen.length - 1].onApplied();
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
    await unmount();
  });

  it('publishes nothing without a project, because the assistant is per project', async () => {
    const seen = [];
    const { container, unmount } = await renderComponent(
      <AssistantSubjectProvider>
        <Watcher seen={seen} />
        <Screen kind="lexicon" id="v1" name="Verbs" />
      </AssistantSubjectProvider>,
    );
    expect(read(container)).toBe('none');
    await unmount();
  });

  it('clears when the screen goes', async () => {
    const seen = [];
    const tree = (withScreen) => (
      <AssistantSubjectProvider>
        <Watcher seen={seen} />
        {withScreen && <Screen projectId="p1" kind="document" id="d1" name="Text 1" />}
      </AssistantSubjectProvider>
    );
    const { container, rerender, unmount } = await renderComponent(tree(true));
    expect(read(container)).toBe('document:d1');
    await rerender(tree(false));
    expect(read(container)).toBe('none');
    await unmount();
  });

  it('a leaving screen does not wipe the arriving one', async () => {
    // The navigation case. Whichever order the two effects run in, what the
    // panel ends up with has to be the screen that is actually on show.
    const seen = [];
    const { container, rerender, unmount } = await renderComponent(
      <AssistantSubjectProvider>
        <Watcher seen={seen} />
        <Screen key="a" projectId="p1" kind="document" id="d1" name="Text 1" />
      </AssistantSubjectProvider>,
    );
    await rerender(
      <AssistantSubjectProvider>
        <Watcher seen={seen} />
        <Screen key="b" projectId="p1" kind="lexicon" id="v1" name="Verbs" />
      </AssistantSubjectProvider>,
    );
    expect(read(container)).toBe('lexicon:v1');
    await unmount();
  });

  it('a screen that changes what it shows republishes', async () => {
    // One screen, a different document: the reader followed a link within the
    // same route, so no component unmounted.
    const seen = [];
    const tree = (id) => (
      <AssistantSubjectProvider>
        <Watcher seen={seen} />
        <Screen projectId="p1" kind="document" id={id} name={`Text ${id}`} />
      </AssistantSubjectProvider>
    );
    const { container, rerender, unmount } = await renderComponent(tree('d1'));
    await rerender(tree('d2'));
    expect(read(container)).toBe('document:d2');
    expect(seen[seen.length - 1].name).toBe('Text d2');
    await unmount();
  });
});

// The other direction: a screen points at something and the panel picks it up.
const Pointer = ({ detail }) => {
  const ask = useAskAssistant();
  return (
    <button type="button" onClick={() => ask(detail)}>
      Ask
    </button>
  );
};

const FocusWatcher = () => {
  const { focus, clearFocus } = useAssistantFocus();
  return (
    <>
      <span data-testid="focus">{focus ? focus.ref : 'none'}</span>
      <button type="button" onClick={clearFocus}>
        Remove
      </button>
    </>
  );
};

const readFocus = (container) => container.querySelector('[data-testid="focus"]').textContent;
const press = (container, label) =>
  [...container.querySelectorAll('button')].find((b) => b.textContent === label).click();

describe('useAskAssistant', () => {
  it('hands the panel what the screen pointed at, and lets go on request', async () => {
    const { container, step, unmount } = await renderComponent(
      <AssistantSubjectProvider>
        <FocusWatcher />
        <Pointer detail={{ ref: 's1', label: 'Sentence' }} />
      </AssistantSubjectProvider>,
    );
    expect(readFocus(container)).toBe('none');
    await step(() => press(container, 'Ask'));
    expect(readFocus(container)).toBe('s1');
    await step(() => press(container, 'Remove'));
    expect(readFocus(container)).toBe('none');
    await unmount();
  });

  it('drops a reference into something the reader has since left', async () => {
    // A sentence of the document you walked away from is not a thing to ask
    // about, so it does not travel with the reader.
    const seen = [];
    const tree = (id) => (
      <AssistantSubjectProvider>
        <Watcher seen={seen} />
        <FocusWatcher />
        <Pointer detail={{ ref: 's1', label: 'Sentence' }} />
        <Screen projectId="p1" kind="document" id={id} name={`Text ${id}`} />
      </AssistantSubjectProvider>
    );
    const { container, step, rerender, unmount } = await renderComponent(tree('d1'));
    await step(() => press(container, 'Ask'));
    expect(readFocus(container)).toBe('s1');
    await rerender(tree('d2'));
    expect(readFocus(container)).toBe('none');
    await unmount();
  });

  it('is a no-op outside a provider, so a screen need not know it has a panel', async () => {
    const { container, step, unmount } = await renderComponent(<Pointer detail={{ ref: 's1' }} />);
    await expect(step(() => press(container, 'Ask'))).resolves.not.toThrow();
    await unmount();
  });
});

describe('useStartConversation', () => {
  // "Discuss with the assistant" on a screen: the panel's side sees a request,
  // new for each press, until it lets go of it.
  const Panel = ({ seen }) => {
    const { fresh, clearFresh } = useAssistantFresh();
    seen.push(fresh);
    return (
      <button type="button" data-testid="take" onClick={clearFresh}>
        {fresh === null ? 'none' : String(fresh)}
      </button>
    );
  };
  const Discuss = () => {
    const start = useStartConversation();
    return (
      <button type="button" data-testid="discuss" onClick={start}>
        Discuss
      </button>
    );
  };

  it('hands the panel a request it lets go of, and a second press is a new one', async () => {
    const seen = [];
    const { container, step, unmount } = await renderComponent(
      <AssistantSubjectProvider>
        <Panel seen={seen} />
        <Discuss />
      </AssistantSubjectProvider>,
    );
    const take = () => container.querySelector('[data-testid="take"]');
    const press = () => container.querySelector('[data-testid="discuss"]').click();
    expect(take().textContent).toBe('none');
    await step(press);
    const first = take().textContent;
    expect(first).not.toBe('none');
    await step(() => take().click());
    expect(take().textContent).toBe('none');
    await step(press);
    expect(take().textContent).not.toBe('none');
    await unmount();
  });

  // No conversation is started FOR anything (the owner, 2026-11-17): a request
  // is a new conversation and nothing more, whatever a caller hands it.
  it('hands the panel a new conversation and nothing more, whatever it is called with', async () => {
    const seen = [];
    const Asks = () => {
      const start = useStartConversation();
      return (
        <button type="button" data-testid="ask" onClick={() => start({ purpose: 'job-setup' })}>
          Ask
        </button>
      );
    };
    const { container, step, unmount } = await renderComponent(
      <AssistantSubjectProvider>
        <Panel seen={seen} />
        <Asks />
      </AssistantSubjectProvider>,
    );
    await step(() => container.querySelector('[data-testid="ask"]').click());
    expect(Object.keys(seen.at(-1))).toEqual(['seq']);
    await unmount();
  });

  it('hands over a first message for the reader to send', async () => {
    const seen = [];
    const Asks = () => {
      const start = useStartConversation();
      return (
        <button type="button" data-testid="ask" onClick={() => start('Write a note')}>
          Ask
        </button>
      );
    };
    const { container, step, unmount } = await renderComponent(
      <AssistantSubjectProvider>
        <Panel seen={seen} />
        <Asks />
      </AssistantSubjectProvider>,
    );
    await step(() => container.querySelector('[data-testid="ask"]').click());
    expect(seen.at(-1)).toEqual({ seq: 1, draft: 'Write a note' });
    await unmount();
  });

  it('does nothing outside a provider', async () => {
    const { container, step, unmount } = await renderComponent(<Discuss />);
    await step(() => container.querySelector('[data-testid="discuss"]').click());
    await unmount();
  });
});
