import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { vi } from 'vitest';
import { renderComponent } from './renderComponent.jsx';
import { writeRunRecord } from '../domain/runRecord.js';

/**
 * An app's own shell around a page that is not the document, and a run of
 * `task` on document d1 that ends with `result` meanwhile. The test file mocks
 * the app's auth, whose client this fills in.
 */
export async function endRunElsewhere({ Layout, client, task, label, result }) {
  let finish;
  client.documents = { get: vi.fn(async () => ({ name: 'Story 1' })) };
  client.messages = {
    attachServiceRequest: vi.fn(() => new Promise((resolve) => (finish = resolve))),
  };
  writeRunRecord('d1', { requestId: `r-${task}`, projectId: 'p1', label, task });
  const view = await renderComponent(
    <MemoryRouter initialEntries={['/projects']}>
      <Routes>
        <Route element={<Layout />}>
          <Route path="*" element={<p>the project list</p>} />
        </Route>
      </Routes>
    </MemoryRouter>,
  );
  await view.step(async () => {
    finish(result);
    await new Promise((resolve) => setTimeout(resolve, 5));
  });
  await view.unmount();
}
