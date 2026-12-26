import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { renderComponent } from '@ui/test/renderComponent.jsx';
import { BackToText } from './BackToText.jsx';

// The lexicon page's way back to the text it was opened from.

let view;
afterEach(async () => {
  await view?.unmount();
  view = null;
});

const mount = async (search, get) => {
  const client = { documents: { get: vi.fn(get) } };
  view = await renderComponent(
    <MemoryRouter initialEntries={[`/vocabularies/v${search}`]}>
      <BackToText client={client} />
    </MemoryRouter>,
  );
  await view.step(async () => {});
  return { client, link: view.container.querySelector('a') };
};
const story = async () => ({ id: 'd', name: 'Pear story', project: 'p' });

describe('Back to the text', () => {
  it('is a link to the document at the sentence', async () => {
    const { link } = await mount('?item=i&from=p.d.s', story);
    expect(link.textContent).toMatch(/^Back to .?Pear story.?$/);
    expect(link.getAttribute('href')).toBe('/projects/p/documents/d?tab=analyze&focusSentence=s');
  });

  it('is not there without a text, and nothing is read', async () => {
    for (const search of ['', '?from=', '?from=nonsense']) {
      const { client, link } = await mount(search, story);
      expect(link).toBeNull();
      expect(client.documents.get).not.toHaveBeenCalled();
      await view.unmount();
    }
  });

  it('is not there for a document that cannot be read, or of another project', async () => {
    const refused = await mount('?from=p.d.s', () => Promise.reject(new Error('404')));
    expect(refused.link).toBeNull();
    await view.unmount();
    expect((await mount('?from=other.d.s', story)).link).toBeNull();
  });
});
