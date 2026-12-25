import { afterEach, describe, expect, it } from 'vitest';
import { __test } from '../lib/i18n.js';
import fr from '../locales/fr.js';
import { operationOf, shownLabel, writeLabel } from './writeLabel.js';

// A label is in the reader's language on screen and in English in the audit
// log, whichever language the interface is in.
afterEach(() => __test.switchLanguage('en'));

const update = 'Failed to update {field}';

describe('a write label', () => {
  it('shows its message, and names the operation after it', () => {
    expect(shownLabel('Failed to create relation')).toBe('Failed to create relation');
    expect(operationOf('Failed to create relation')).toBe('Create relation');
  });

  it('fills its values in on screen and in the audit log', async () => {
    const label = writeLabel(update, { field: 'Gloss' });
    expect(shownLabel(label)).toBe('Failed to update Gloss');
    expect(operationOf(label)).toBe('Update Gloss');
    await __test.switchLanguage('fr', fr);
    expect(shownLabel(label)).toBe('Échec de la mise à jour\u00a0: Gloss');
    expect(operationOf(label)).toBe('Update Gloss');
  });

  it('leaves out of the audit log a value it was not given', () => {
    expect(operationOf(writeLabel(update, {}))).toBe('Update ');
  });

  it('shows a value that is a word of the interface as the screen says it', async () => {
    await __test.switchLanguage('fr', fr);
    const label = writeLabel(update, { field: 'Lemma' }, { field: 'Lemme' });
    expect(shownLabel(label)).toBe('Échec de la mise à jour\u00a0: Lemme');
    expect(operationOf(label)).toBe('Update Lemma');
  });
});
