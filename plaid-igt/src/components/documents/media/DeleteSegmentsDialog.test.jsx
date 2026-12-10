import { describe, it, expect, vi } from 'vitest';
import { renderComponent } from '@ui/test/renderComponent.jsx';

// The dialog is drawn on every change to the document, open or not, and
// counting reads the text of every segment. Closed, it counts nothing.

const segmentsWithText = vi.fn(() => []);
vi.mock('@/domain/segments.js', () => ({ segmentsWithText }));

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
});
