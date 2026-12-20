import { describe, it, expect } from 'vitest';
import { tierLabels } from './tierLabels.js';

// The upload's summary as settings.js tierSummary gives it, by its keys:
// ft under tx and ft under wd, nt of two types under tx, and a top ft.
const row = (key, name, parent = null) => ({ key, name, parent });
const SUMMARY = [
  row('tx', 'tx'),
  row('tx > wd (Symbolic_Subdivision)', 'wd', 'tx'),
  row('tx > ft (Symbolic_Association)', 'ft', 'tx'),
  row('tx > wd > ft (Symbolic_Association)', 'ft', 'wd'),
  row('tx > nt (Symbolic_Association)', 'nt', 'tx'),
  row('tx > nt (Included_In)', 'nt', 'tx'),
];

describe('tierLabels', () => {
  it('names a tier by its name, never its path or type', () => {
    const labels = tierLabels(SUMMARY);
    expect(labels.get('tx')).toBe('tx');
    expect(labels.get('tx > wd (Symbolic_Subdivision)')).toBe('wd');
  });

  it('adds the parent where two tiers of one name are in the list', () => {
    const labels = tierLabels(SUMMARY);
    expect(labels.get('tx > ft (Symbolic_Association)')).toBe('ft under tx');
    expect(labels.get('tx > wd > ft (Symbolic_Association)')).toBe('ft under wd');
    // Two of one name under one parent: the same words for both.
    expect(labels.get('tx > nt (Included_In)')).toBe('nt under tx');
    for (const label of labels.values()) expect(label).not.toMatch(/>|_|\(/);
  });

  it('looks only at the list shown', () => {
    const labels = tierLabels(SUMMARY, ['tx > ft (Symbolic_Association)', 'tx']);
    expect([...labels.values()]).toEqual(['ft', 'tx']);
  });

  it('gives a top tier its name alone, with no parent to name', () => {
    const labels = tierLabels([...SUMMARY, row('ft', 'ft')]);
    expect(labels.get('ft')).toBe('ft');
  });
});
