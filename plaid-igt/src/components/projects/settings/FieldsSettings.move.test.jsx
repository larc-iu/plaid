import { describe, it, expect, vi } from 'vitest';
import { renderComponent } from '@ui/test/renderComponent.jsx';
import { FieldsSettings } from './FieldsSettings.jsx';

// A shift swaps a layer with the next one stored. Project setup stores the
// layer of the sentence links after the first Sentence fields, and the table
// does not list it, so a field added later must go past it in the same press.
const role = (r) => ({ plaid: { role: r } });
const field = (id) => ({ id, name: id, config: { igt: { scope: 'Sentence' } } });

describe('Settings > Fields, a move past a layer the table does not list', () => {
  it('takes the place of the listed neighbor in one press', async () => {
    const sentenceLayers = [
      field('Free'),
      { id: 'links', name: 'Links', config: {} },
      field('Note'),
    ];
    const project = {
      id: 'p1',
      config: {},
      textLayers: [
        {
          id: 'text',
          config: role('baseline'),
          tokenLayers: [
            { id: 'sent', config: role('sentence'), spanLayers: sentenceLayers },
            { id: 'word', config: role('word'), spanLayers: [] },
          ],
        },
      ],
    };
    // As core's shift does: a swap with the neighbor, whatever it is.
    const shift = (id, direction) => {
      const i = sentenceLayers.findIndex((l) => l.id === id);
      const j = i + (direction === 'up' ? -1 : 1);
      [sentenceLayers[i], sentenceLayers[j]] = [sentenceLayers[j], sentenceLayers[i]];
    };
    const client = {
      projects: { get: async () => structuredClone(project) },
      spanLayers: { shift },
      batched: async (fn) => fn({ spanLayers: { shift } }),
    };
    const { step, unmount } = await renderComponent(
      <FieldsSettings project={project} projectId="p1" client={client} onProjectUpdate={vi.fn()} />,
    );
    await step(async () => {
      document.querySelector('[aria-label="Move Sentence Note up"]').click();
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(sentenceLayers.map((l) => l.id)).toEqual(['Note', 'Free', 'links']);
    await unmount();
  });
});
