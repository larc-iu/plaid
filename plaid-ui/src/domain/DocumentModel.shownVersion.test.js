// Every queued write claims the version of the document on screen, never one
// the client learned from an answer the screen did not show (H-TWO): a read
// made for something else through the same client, or a write the server takes
// whatever the version. The edit of a page that is behind is refused, and one
// person alone is refused nothing.
import { describe, it, expect } from 'vitest';
import { DocumentModel } from './DocumentModel.js';

// A document of glosses, each a row of its own, and a text. A write is
// refused when it claims an old version, but for a text edit and what the
// server takes unchecked. Every answer teaches the client the version.
function setup() {
  const server = { glosses: { a: 'one', b: 'two' }, text: 'x', version: 5, reads: 0 };
  const read = () => ({
    id: 'd1',
    version: server.version,
    text: { id: 't', body: server.text },
    spans: Object.entries(server.glosses).map(([id, value]) => ({ id, value })),
  });
  const learn = () => {
    client.documentVersions = { ...client.documentVersions, d1: server.version };
  };
  const client = {
    strictModeDocumentId: 'd1',
    documentVersions: { d1: 5 },
    withOperation: (label, fn) => fn(() => {}),
    documents: {
      get: async () => {
        server.reads += 1;
        learn();
        return read();
      },
    },
    gloss: async (id, value) => {
      if (client.documentVersions.d1 !== server.version) {
        throw Object.assign(new Error('HTTP 409'), { status: 409, method: 'PATCH' });
      }
      server.glosses[id] = value;
      server.version += 1;
      learn();
    },
    text: async (body) => {
      server.text = body;
      server.version += 1;
      learn();
    },
  };
  class Doc extends DocumentModel {
    gloss(id, value) {
      this._applyRawPatch((raw) => {
        raw.spans.find((s) => s.id === id).value = value;
      });
      return this.resendsByEntity(() =>
        this._queueWrite(`gloss ${id}`, () => client.gloss(id, value)),
      );
    }
    saveText(body) {
      return this._queueWrite('text', async () => {
        const { behind } = await this._sendUnchecked(() => client.text(body));
        this._applyRawPatch((raw) => {
          raw.text.body = body;
        });
        if (behind) await this._reloadInSend();
      });
    }
  }
  const doc = new Doc({ raw: read(), client });
  const ben = (id, value) => {
    server.glosses[id] = value;
    server.version += 1;
  };
  const shown = (id) => doc.raw.spans.find((s) => s.id === id).value;
  return { doc, server, client, ben, shown };
}

describe('the version a queued write claims', () => {
  it('is the one on screen, not one a read for something else brought', async () => {
    const { doc, server, client, ben, shown } = setup();
    ben('a', 'BEN');
    await client.documents.get('d1');
    expect(await doc.gloss('a', 'ANA')).toBe(false);
    await doc.whenSaved();
    expect(server.glosses.a).toBe('BEN');
    expect(shown('a')).toBe('BEN');
  });

  it("moves on with the page's own writes, checked or not, with no read", async () => {
    const { doc, server } = setup();
    expect(await doc.gloss('a', '1')).toBe(true);
    expect(await doc.saveText('y')).toBe(true);
    expect(await doc.gloss('a', '2')).toBe(true);
    expect(server.glosses.a).toBe('2');
    expect(server.reads).toBe(0);
  });

  it('shows what someone else wrote after a write the server takes unchecked', async () => {
    const { doc, server, ben, shown } = setup();
    ben('a', 'BEN');
    expect(await doc.saveText('y')).toBe(true);
    expect(shown('a')).toBe('BEN');
    expect(server.reads).toBe(1);
  });

  it('refuses an edit queued behind such a write that the change touches, and sends the others', async () => {
    const { doc, server, ben } = setup();
    ben('a', 'BEN');
    const save = doc.saveText('y');
    const onIt = doc.gloss('a', 'ANA');
    const beside = doc.gloss('b', 'ANA');
    expect(await save).toBe(true);
    expect(await onIt).toBe(false);
    expect(await beside).toBe(true);
    await doc.whenSaved();
    expect(server.glosses).toEqual({ a: 'BEN', b: 'ANA' });
  });
});
