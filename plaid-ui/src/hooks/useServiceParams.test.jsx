import { describe, it, expect, beforeEach } from 'vitest';
import { renderComponent } from '../test/renderComponent.jsx';
import { useServiceParams } from './useServiceParams.js';

// The merge order is schema defaults, then the app's seed, then the project's
// defaults, then the user's cache. What is worth pinning is that none of them
// has to be there at the first render: discovery is one small GET and a
// project is not, so a spot commonly has its storage key before it has
// anything to seed with.

const SCHEMA = [
  { key: 'language', label: 'Language', type: 'string', default: 'en' },
  { key: 'overwrite', label: 'Overwrite', type: 'boolean', default: false },
];

async function mount(props) {
  const seen = { current: null };
  const Probe = (p) => {
    seen.current = useServiceParams(p);
    return null;
  };
  const r = await renderComponent(<Probe schema={SCHEMA} storageKey={null} {...props} />);
  const again = (next) => r.rerender(<Probe schema={SCHEMA} storageKey={null} {...next} />);
  return { ...r, params: () => seen.current, again };
}

describe('useServiceParams', () => {
  beforeEach(() => localStorage.clear());

  // A value remembered from an earlier run can name a field this project does
  // not have, and the cache outranks everything else in the merge. It is
  // replaced by the field paired with the parameter's role, never by
  // one whose name it begins.
  it('replaces a remembered field the project does not have', async () => {
    const schema = [
      {
        key: 'gloss_field',
        label: 'Gloss field',
        type: 'field',
        scope: 'Morpheme',
        role: 'gloss',
        default: 'Gloss',
      },
    ];
    localStorage.setItem('k', JSON.stringify({ gloss_field: 'Gloss' }));
    const { params, unmount } = await mount({
      schema,
      storageKey: 'k',
      fields: { Morpheme: ['Gloss (pmy)', 'Meaning', 'POS'] },
      fieldRoles: { Morpheme: { Meaning: 'gloss', POS: 'pos' } },
    });
    expect(params().values.gloss_field).toBe('Meaning');
    await unmount();
  });

  it('remembers a field parameter by its span layer id, so a rename keeps it, never by name', async () => {
    const schema = [
      { key: 'gloss_field', label: 'Gloss field', type: 'field', scope: 'Morpheme', role: 'gloss' },
    ];
    const fieldIds = { Morpheme: { Gloss: 'id-gloss', Glosa: 'id-glosa' } };
    const first = await mount({
      schema,
      storageKey: 'k',
      fields: { Morpheme: ['Gloss', 'Glosa'] },
      fieldRoles: { Morpheme: { Gloss: 'gloss' } },
      fieldIds,
    });
    await first.step(() => first.params().setParam('gloss_field', 'Glosa'));
    expect(JSON.parse(localStorage.getItem('k'))).toEqual({ gloss_field: 'id-glosa' });
    await first.unmount();
    // "Glosa" is renamed: the remembered id reads as the new name.
    const again = await mount({
      schema,
      storageKey: 'k',
      fields: { Morpheme: ['Gloss', 'Glosa2'] },
      fieldRoles: { Morpheme: { Gloss: 'gloss' } },
      fieldIds: { Morpheme: { Gloss: 'id-gloss', Glosa2: 'id-glosa' } },
    });
    expect(again.params().values.gloss_field).toBe('Glosa2');
    await again.unmount();
    // A remembered name is no id: it fills nothing, and the role fill runs.
    localStorage.setItem('k', JSON.stringify({ gloss_field: 'Glosa' }));
    const named = await mount({
      schema,
      storageKey: 'k',
      fields: { Morpheme: ['Gloss', 'Glosa'] },
      fieldRoles: { Morpheme: { Gloss: 'gloss' } },
      fieldIds,
    });
    expect(named.params().values.gloss_field).toBe('Gloss');
    await named.unmount();
  });

  it('never seeds a field parameter from its schema default, and a required one says so', async () => {
    const schema = [
      {
        key: 'gloss_field',
        label: 'Gloss field',
        type: 'field',
        scope: 'Morpheme',
        required: true,
        default: 'Gloss',
      },
    ];
    const { params, unmount } = await mount({
      schema,
      storageKey: 'k',
      fields: { Morpheme: ['Gloss', 'POS'] },
    });
    expect(params().values.gloss_field).toBe('');
    expect(params().errors.gloss_field).toBe('Gloss field is required');
    await unmount();
  });

  it('seeds from the schema when there is nothing else', async () => {
    const { params, unmount } = await mount({});
    expect(params().values.language).toBe('en');
    await unmount();
  });

  it('takes a seed that only arrives on a later render', async () => {
    // The spot's storage key is set from the SERVICE, which discovery returns
    // first. Keying the seed on that key alone meant the project's language
    // never reached the form.
    const { params, again, unmount } = await mount({ storageKey: 'k', seedParams: null });
    expect(params().values.language).toBe('en');

    await again({ storageKey: 'k', seedParams: { language: 'es' } });
    expect(params().values.language).toBe('es');
    await unmount();
  });

  it("takes the project's defaults late too, and they outrank the seed", async () => {
    const { params, again, unmount } = await mount({
      storageKey: 'k',
      seedParams: { language: 'es' },
    });
    expect(params().values.language).toBe('es');

    await again({
      storageKey: 'k',
      seedParams: { language: 'es' },
      defaultParams: { language: 'fr' },
    });
    expect(params().values.language).toBe('fr');
    await unmount();
  });

  it('keeps a ticked destructive opt-in across a late re-seed', async () => {
    // The re-seed exists for the late-arriving project, which is a moment the
    // user may already have spent ticking Overwrite. `seed()` never restores
    // those from the cache, on purpose, so a re-seed used to clear the tick
    // with no feedback: the user asked to replace human work and the run
    // quietly did not.
    // In memory, so nothing is cached: a cached value outranks a seed by
    // design, which would otherwise hide whether the re-seed ran at all.
    const { params, step, again, unmount } = await mount({});
    await step(async () => params().setParam('overwrite', true));
    expect(params().values.overwrite).toBe(true);

    await again({ seedParams: { language: 'es' } });
    expect(params().values.language).toBe('es'); // the re-seed really happened
    expect(params().values.overwrite).toBe(true); // and it kept the tick
    await unmount();
  });

  it('turns the destructive opt-in off again on disarm, and keeps the rest', async () => {
    const { params, step, unmount } = await mount({ defaultParams: { overwrite: false } });
    await step(async () => params().setParam('language', 'pt'));
    await step(async () => params().setParam('overwrite', true));
    await step(async () => params().disarm());
    expect(params().values).toEqual({ language: 'pt', overwrite: false });
    await unmount();
  });

  it('on disarm, gives a project default of Overwrite on back, as a fresh form does', async () => {
    const { params, step, unmount } = await mount({ defaultParams: { overwrite: true } });
    expect(params().values.overwrite).toBe(true);
    await step(async () => params().setParam('overwrite', false));
    await step(async () => params().disarm());
    expect(params().values.overwrite).toBe(true);
    await unmount();
  });

  it('still starts a fresh form with the destructive opt-in off', async () => {
    localStorage.setItem('k', JSON.stringify({ overwrite: true }));
    const { params, unmount } = await mount({ storageKey: 'k' });
    expect(params().values.overwrite).toBe(false);
    await unmount();
  });

  it('does not re-seed when the same values arrive as a new object', async () => {
    const { params, step, again, unmount } = await mount({
      storageKey: 'k',
      seedParams: { language: 'es' },
    });
    await step(async () => params().setParam('language', 'pt'));
    expect(params().values.language).toBe('pt');

    // A caller that rebuilds this object every render must not stomp the edit.
    await again({ storageKey: 'k', seedParams: { language: 'es' } });
    expect(params().values.language).toBe('pt');
    await unmount();
  });
});
