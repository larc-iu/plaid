import { describe, it, expect } from 'vitest';
import { renderComponent } from '@ui/test/renderComponent.jsx';
import { useElanWizard } from './useElanWizard';

// Reading the files dropped on the wizard's first step.

const EAF = `<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="t" DATE="2026-01-01T00:00:00Z" VERSION="2.8" FORMAT="2.8">
<HEADER TIME_UNITS="milliseconds"/>
<TIME_ORDER><TIME_SLOT TIME_SLOT_ID="t1" TIME_VALUE="0"/><TIME_SLOT TIME_SLOT_ID="t2" TIME_VALUE="1000"/></TIME_ORDER>
<TIER TIER_ID="tx" LINGUISTIC_TYPE_REF="u"><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="a1" TIME_SLOT_REF1="t1" TIME_SLOT_REF2="t2"><ANNOTATION_VALUE>los perros</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION></TIER>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="u" TIME_ALIGNABLE="true"/>
</ANNOTATION_DOCUMENT>`;

const Probe = ({ onReady }) => {
  onReady(useElanWizard({ options: {} }));
  return null;
};

const mount = async () => {
  let last = null;
  const view = await renderComponent(<Probe onReady={(w) => (last = w)} />);
  return { ...view, read: () => last };
};

describe('useElanWizard reading files', () => {
  it('adds the files it can read and names the one it cannot', async () => {
    const v = await mount();
    let error = null;
    await v.step(() =>
      v
        .read()
        .readFiles([new File(['text outside a root'], 'broken.eaf'), new File([EAF], 'good.eaf')])
        .catch((e) => {
          error = e;
        }),
    );
    expect(v.read().files.map((f) => f.fileName)).toEqual(['good.eaf']);
    expect(error?.message).toMatch(/^broken\.eaf /);
    await v.unmount();
  });

  it('names every file it cannot read', async () => {
    const v = await mount();
    let error = null;
    await v.step(() =>
      v
        .read()
        .readFiles([
          new File(['x'], 'one.eaf'),
          new File([EAF], 'good.eaf'),
          new File(['y'], 'two.eaf'),
        ])
        .catch((e) => {
          error = e;
        }),
    );
    expect(v.read().files.map((f) => f.fileName)).toEqual(['good.eaf']);
    expect(error?.message).toMatch(/^one\.eaf .* two\.eaf /);
    await v.unmount();
  });
});
