import { describe, it, expect, vi } from 'vitest';
import { renderComponent } from '@ui/test/renderComponent.jsx';

// The dialog is drawn on every change to the document, open or not, and
// counting reads the text of every segment. Closed, it counts nothing.

const segmentsWithText = vi.fn(() => []);
vi.mock('@/domain/segments.js', () => ({ segmentsWithText }));

// The dialog's props as last drawn, open or closing.
let lastConfirmLabel = null;
vi.mock('@ui/components/shared/ConfirmDeleteDialog', async (importOriginal) => {
  const real = await importOriginal();
  return {
    ...real,
    ConfirmDeleteDialog: (props) => {
      lastConfirmLabel = props.confirmLabel;
      return <real.ConfirmDeleteDialog {...props} />;
    },
  };
});

const { DeleteSegmentsDialog } = await import('./DeleteSegmentsDialog.jsx');

const doc = { body: 'ab', clearAlignments: vi.fn(), deleteAlignments: vi.fn() };
const tokens = [{ id: 'a', begin: 0, end: 1 }];

describe('DeleteSegmentsDialog', () => {
  it('counts the segments only while it is open', async () => {
    const view = await renderComponent(
      <DeleteSegmentsDialog
        open={false}
        onOpenChange={() => {}}
        doc={doc}
        alignmentTokens={tokens}
      />,
    );
    expect(segmentsWithText).not.toHaveBeenCalled();
    await view.rerender(
      <DeleteSegmentsDialog open onOpenChange={() => {}} doc={doc} alignmentTokens={tokens} />,
    );
    expect(segmentsWithText).toHaveBeenCalledWith(tokens, 'ab', '');
  });

  it('keeps its count while it closes, as it fades out', async () => {
    segmentsWithText.mockImplementation(() => tokens);
    const props = { onOpenChange: () => {}, doc, alignmentTokens: tokens };
    const view = await renderComponent(<DeleteSegmentsDialog open {...props} />);
    expect(document.body.textContent).toContain('Delete 1 segment');
    segmentsWithText.mockClear();
    await view.rerender(<DeleteSegmentsDialog open={false} {...props} />);
    expect(segmentsWithText).not.toHaveBeenCalled();
    // jsdom has no animation, so the content goes at once: the dialog's
    // footer is read from what it was last drawn with.
    expect(lastConfirmLabel).toBe('Delete 1 segment');
  });
});

// Speech-detection proposals are rows of the same list: a choice of their
// own, and All segments takes them too.
describe('DeleteSegmentsDialog with proposals', () => {
  const proposals = [
    { id: 'p1', timeBegin: 3, timeEnd: 4 },
    { id: 'p2', timeBegin: 5, timeEnd: 6 },
  ];
  const settle = () => new Promise((done) => setTimeout(done, 0));
  const button = (text) =>
    [...document.querySelectorAll('button')].find((b) => b.textContent === text);
  const choose = (value) =>
    document.querySelector(`input[name="delete-segments-scope"][value="${value}"]`).click();
  const mount = (over = {}) => {
    const props = {
      open: true,
      onOpenChange: vi.fn(),
      doc: {
        body: 'ab',
        clearAlignments: vi.fn(async () => true),
        deleteAlignments: vi.fn(async () => true),
      },
      alignmentTokens: tokens,
      proposals,
      onDiscardProposals: vi.fn(),
      ...over,
    };
    return { props, view: renderComponent(<DeleteSegmentsDialog {...props} />) };
  };

  it('counts and discards the proposals under Proposed segments, and touches no segment', async () => {
    segmentsWithText.mockImplementation(() => []);
    const { props, view } = mount();
    const r = await view;
    await r.step(() => choose('proposals'));
    expect(document.body.textContent).toContain('2 proposed segments.');
    expect(document.body.textContent).not.toContain('baseline text');
    await r.step(async () => {
      button('Delete 2 proposed segments').click();
      await settle();
    });
    expect(props.onDiscardProposals).toHaveBeenCalledTimes(1);
    expect(props.doc.clearAlignments).not.toHaveBeenCalled();
    expect(props.doc.deleteAlignments).not.toHaveBeenCalled();
    await r.unmount();
  });

  it('takes the segments and then the proposals under All segments', async () => {
    const order = [];
    const { view } = mount({
      doc: {
        body: 'ab',
        clearAlignments: vi.fn(async () => {
          order.push('segments');
          return true;
        }),
        deleteAlignments: vi.fn(),
      },
      onDiscardProposals: vi.fn(() => order.push('proposals')),
    });
    const r = await view;
    await r.step(() => choose('all'));
    expect(document.body.textContent).toContain(
      '1 segment and 2 proposed segments. Times and speakers are removed. The baseline text is unchanged.',
    );
    await r.step(async () => {
      button('Delete 1 segment and 2 proposed segments').click();
      await settle();
    });
    expect(order).toEqual(['segments', 'proposals']);
    await r.unmount();
  });

  // ASTRA F7: proposals typed into are hidden under their segments, so none
  // was shown and none discarded, and they came back once the segments went.
  it('discards the kept proposals under All segments though none is shown', async () => {
    const order = [];
    const { view } = mount({
      proposals: [],
      doc: {
        body: 'ab',
        clearAlignments: vi.fn(async () => {
          order.push('segments');
          return true;
        }),
        deleteAlignments: vi.fn(),
      },
      onDiscardProposals: vi.fn(() => order.push('proposals')),
    });
    const r = await view;
    await r.step(() => choose('all'));
    await r.step(async () => {
      button('Delete 1 segment').click();
      await settle();
    });
    expect(order).toEqual(['segments', 'proposals']);
    await r.unmount();
  });

  // REV-ASTRAFIX L4: with none shown, a detection going on is left to land.
  it('leaves a detection going on alone under All segments when none is shown', async () => {
    const { props, view } = mount({ proposals: [], detecting: true });
    const r = await view;
    await r.step(() => choose('all'));
    await r.step(async () => {
      button('Delete 1 segment').click();
      await settle();
    });
    expect(props.doc.clearAlignments).toHaveBeenCalled();
    expect(props.onDiscardProposals).not.toHaveBeenCalled();
    await r.unmount();
  });

  it('leaves the proposals as they were when the segments are not deleted', async () => {
    const { props, view } = mount({
      doc: { body: 'ab', clearAlignments: vi.fn(async () => false), deleteAlignments: vi.fn() },
    });
    const r = await view;
    await r.step(() => choose('all'));
    await r.step(async () => {
      button('Delete 1 segment and 2 proposed segments').click();
      await settle();
    });
    expect(props.onDiscardProposals).not.toHaveBeenCalled();
    await r.unmount();
  });

  it('leaves the proposals out of the choices on segments', async () => {
    segmentsWithText.mockImplementation(() => tokens);
    const { props, view } = mount();
    const r = await view;
    // Opened on Segments with no text.
    expect(
      document.querySelector('input[name="delete-segments-scope"][value="empty"]').checked,
    ).toBe(true);
    expect(button('Delete 1 segment')).toBeTruthy();
    await r.step(async () => {
      button('Delete 1 segment').click();
      await settle();
    });
    expect(props.doc.deleteAlignments).toHaveBeenCalledWith(['a']);
    expect(props.onDiscardProposals).not.toHaveBeenCalled();
    await r.unmount();
  });

  it('opens on Proposed segments when there are no segments', async () => {
    const { view } = mount({ alignmentTokens: [], open: false });
    const r = await view;
    await r.rerender(
      <DeleteSegmentsDialog
        open
        onOpenChange={() => {}}
        doc={{ body: '' }}
        alignmentTokens={[]}
        proposals={proposals}
        onDiscardProposals={() => {}}
      />,
    );
    expect(
      document.querySelector('input[name="delete-segments-scope"][value="proposals"]').checked,
    ).toBe(true);
    expect(button('Delete 2 proposed segments')).toBeTruthy();
    await r.unmount();
  });

  it('says so when there are no proposals', async () => {
    const { view } = mount({ proposals: [] });
    const r = await view;
    await r.step(() => choose('proposals'));
    expect(document.body.textContent).toContain('No proposed segments.');
    await r.unmount();
  });
});
