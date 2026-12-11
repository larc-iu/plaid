import { describe, it, expect, beforeEach } from 'vitest';
import { renderComponent } from '../../test/renderComponent.jsx';
import { useServiceParams } from '../../hooks/useServiceParams.js';
import { ServiceMethodRow } from './ServiceMethodRow.jsx';

// Overwrite covers one run. A dialog whose spot outlives it (Auto-analyze
// stays mounted on the Analyze tab and only opens and closes) kept a ticked
// Overwrite for the next opening (REV-RERUN M3). The method row turns it off
// each time it is shown, in every dialog, and a project default of on comes
// back on.

const SCHEMA = [
  { key: 'language', label: 'Language', type: 'string', default: 'en' },
  { key: 'overwrite', label: 'Overwrite', type: 'boolean', default: false },
];

async function mount(defaultParams = null) {
  const seen = { current: null };
  const Probe = ({ open }) => {
    const params = useServiceParams({ schema: SCHEMA, storageKey: null, defaultParams });
    seen.current = params;
    const spot = {
      options: [{ value: 'service:x', label: 'X' }],
      selection: 'service:x',
      choose: () => {},
      service: null,
      builtin: { name: 'x', label: 'X' },
      params,
      fields: null,
    };
    return open ? <ServiceMethodRow spot={spot} /> : null;
  };
  const view = await renderComponent(<Probe open />);
  return {
    ...view,
    params: () => seen.current,
    show: (open) => view.rerender(<Probe open={open} />),
  };
}

describe('ServiceMethodRow', () => {
  beforeEach(() => localStorage.clear());

  it('turns Overwrite off each time it is shown, and keeps the other options', async () => {
    const view = await mount();
    await view.step(async () => view.params().setParam('language', 'pt'));
    await view.step(async () => view.params().setParam('overwrite', true));
    await view.show(false);
    expect(view.params().values.overwrite).toBe(true);
    await view.show(true);
    expect(view.params().values).toEqual({ language: 'pt', overwrite: false });
    await view.unmount();
  });

  it('gives a project default of Overwrite on back each time it is shown', async () => {
    const view = await mount({ overwrite: true });
    await view.step(async () => view.params().setParam('overwrite', false));
    await view.show(false);
    await view.show(true);
    expect(view.params().values.overwrite).toBe(true);
    await view.unmount();
  });
});
