import { describe, it, expect, vi } from 'vitest';
import { renderComponent } from '@ui/test/renderComponent.jsx';
import { LayerSelectionStep } from './LayerSelectionStep.jsx';

// The step mounts again each time it is come back to.
describe('the Text layer step', () => {
  const client = {
    projects: {
      get: async () => ({ id: 'p1', textLayers: [{ id: 't1', name: 'Text', config: {} }] }),
    },
  };
  const mount = async (data) => {
    const onDataChange = vi.fn();
    const view = await renderComponent(
      <LayerSelectionStep data={data} onDataChange={onDataChange} client={client} projectId="p1" />,
    );
    await view.step(async () => {});
    await view.unmount();
    return onDataChange;
  };

  it('picks the only text layer at first, and leaves a choice made there', async () => {
    expect(await mount({})).toHaveBeenCalledWith(
      expect.objectContaining({ textLayerType: 'existing', selectedTextLayerId: 't1' }),
    );
    expect(await mount({ textLayerType: 'new' })).not.toHaveBeenCalled();
  });
});
