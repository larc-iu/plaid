import { describe, it, expect } from 'vitest';
import { backup, planned, str } from '../../../../test/flexBackup.js';

// What the import stores of a FLEx backup, from the backup's own objects to
// the plan.

const form = (text) => `<Form>${str({ qaa: text })}</Form>`;

describe('the morphemes of a backup', () => {
  it('are stored without affix and clitic markers, a marker giving the type FLEx does not name', () => {
    const { morphemes } = planned(
      backup({ words: [{ form: 'kamosni', bundles: ['ka-', 'mo', '-s', '=ni'].map(form) }] }),
    );
    expect(morphemes).toEqual([
      { form: 'ka', morphType: 'prefix' },
      { form: 'mo' },
      { form: 's', morphType: 'suffix' },
      { form: 'ni', morphType: 'enclitic' },
    ]);
  });
});
