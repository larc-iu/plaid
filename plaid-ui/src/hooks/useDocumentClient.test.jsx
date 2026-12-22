import { afterEach, beforeEach, describe, it, expect } from 'vitest';
import { renderComponent } from '../test/renderComponent.jsx';
import { authService } from '../services/auth.js';
import { useDocumentClient } from './useDocumentClient.js';

// An open document's client is its own and in strict mode for good. On the
// session's client, leaving a tab turned the version check off for the edits
// still waiting to be sent, and one of them replaced another person's value.

const seen = {};
const Probe = ({ documentId }) => {
  seen.client = useDocumentClient(documentId);
  return null;
};

describe('useDocumentClient', () => {
  beforeEach(() => localStorage.setItem('token', 'tok'));
  afterEach(() => localStorage.removeItem('token'));

  it('stays in strict mode for its document after another opens and after the screen goes', async () => {
    const view = await renderComponent(<Probe documentId="d1" />);
    const first = seen.client;
    expect(first.token).toBe('tok');
    expect(first.strictModeDocumentId).toBe('d1');
    await view.rerender(<Probe documentId="d1" />);
    expect(seen.client).toBe(first);

    await view.rerender(<Probe documentId="d2" />);
    expect(seen.client.strictModeDocumentId).toBe('d2');
    await view.unmount();
    expect(first.strictModeDocumentId).toBe('d1');
    expect(authService.getClient().strictModeDocumentId).toBe(null);
  });
});
