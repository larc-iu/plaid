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
