import { describe, it, expect, vi } from 'vitest';
import { renderComponent } from '@ui/test/renderComponent.jsx';

// A thread on a layer the app does not show (plaid-ud's, say) is still in the
// document, and was listed as outdated.

const ctx = vi.hoisted(() => ({ value: null }));
const seen = vi.hoisted(() => ({ props: null }));
vi.mock('../contexts/DocumentContext.jsx', () => ({ useDocumentCtx: () => ctx.value }));
vi.mock('react-router-dom', () => ({ useParams: () => ({ projectId: 'p', documentId: 'd' }) }));
vi.mock('@ui/domain/useDocumentModel.js', () => ({ useDocumentModel: () => {} }));
vi.mock('@/domain/commentAnchors', () => ({ buildAnchorIndex: () => new Map() }));
vi.mock('@ui/components/shared/CommentsBrowser', () => ({
  CommentsBrowser: (props) => {
    seen.props = props;
    return null;
  },
}));

const { CommentsTab } = await import('./CommentsTab.jsx');

describe('the Comments tab', () => {
  it('tells the browser what the document still holds', async () => {
    const raw = {
      id: 'd',
      textLayers: [
        {
          id: 'tl',
          text: { id: 'x' },
          tokenLayers: [
            { id: 'l', tokens: [{ id: 'tok' }], spanLayers: [{ id: 's', spans: [{ id: 'sp' }] }] },
          ],
        },
      ],
    };
    ctx.value = { doc: { id: 'd', dataVersion: 1, raw }, comments: null };
    const view = await renderComponent(<CommentsTab />);
    expect(seen.props.present.has('sp')).toBe(true);
    await view.unmount();
  });
});
