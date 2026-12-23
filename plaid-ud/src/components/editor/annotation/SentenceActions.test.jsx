import { describe, it, expect, vi } from 'vitest';
import { renderComponent } from '@ui/test/renderComponent.jsx';
import { SentenceActions } from './SentenceActions.jsx';
import { EditorSessionContext } from './editorSession.js';

// The sentence's metadata is read by everybody and edited by those who can.

const metadataButton = async (isReadOnly) => {
  const session = { isReadOnly, sentenceFields: [], onSentenceMetadata: vi.fn() };
  const view = await renderComponent(
    <EditorSessionContext.Provider value={session}>
      <SentenceActions
        sentenceData={{ sentenceToken: { id: 's1', metadata: {} }, tokens: [] }}
        sentenceNumber={1}
      />
    </EditorSessionContext.Provider>,
  );
  const button = view.container.querySelector('.sentence-meta__toggle');
  return [button.textContent.trim(), button.title];
};

describe('the metadata action under a sentence', () => {
  it('says Edit only where the metadata can be edited', async () => {
    expect(await metadataButton(false)).toEqual([
      'Edit metadata',
      "Edit this sentence's CoNLL-U comment lines",
    ]);
    expect(await metadataButton(true)).toEqual([
      'Metadata',
      "This sentence's CoNLL-U comment lines",
    ]);
  });
});
