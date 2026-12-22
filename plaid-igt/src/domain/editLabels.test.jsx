import { describe, it, expect, vi } from 'vitest';
import { renderComponent } from '@ui/test/renderComponent.jsx';
import { IsolatedLabel } from '@ui/components/shared/IsolatedLabel.jsx';
import { labelText } from '@ui/lib/bidi.js';
import { respellLabel, fieldApplyLabel, replaceLabel } from '@/domain/editLabels.js';

vi.mock('@/utils/feedback', () => ({
  notifyError: vi.fn(),
  notifyInfo: vi.fn(),
  notifyWarning: vi.fn(),
  notifySuccess: vi.fn(),
  humanizeError: (e) => String(e),
}));

// REV-G4-R2-2: Bulk Edit and the vocabulary's Replace save their History
// labels plain, and History draws each value in a <bdi> where it shows them,
// so nothing invisible is stored for good.
const AR = '\u0630\u0647\u0628 Ahmed';
const AR2 = '\u0643\u062a\u0628';
const ISOLATES = /[\u2066-\u2069]/;

describe('the History labels Bulk Edit and Replace save', () => {
  const labels = [
    [respellLabel(AR, AR2), [AR, AR2]],
    [fieldApplyLabel({ action: 'replace', find: AR, repl: AR2 }, 'Gloss'), [AR, AR2]],
    [fieldApplyLabel({ action: 'replace', find: AR, repl: '' }, 'Gloss'), [AR]],
    [fieldApplyLabel({ action: 'set', value: AR2 }, 'Gloss'), [AR2]],
    [fieldApplyLabel({ action: 'clear' }, 'Gloss'), []],
    [
      replaceLabel({ filling: false, find: AR, repl: AR2, field: 'Gloss', vocabularyName: 'Lex' }),
      [AR, AR2],
    ],
    [
      replaceLabel({ filling: true, find: '', repl: AR2, field: 'Gloss', vocabularyName: 'Lex' }),
      [AR2],
    ],
  ];

  it('hold no isolate character', () => {
    for (const [label] of labels) expect(label).not.toMatch(ISOLATES);
    expect(labels.map(([l]) => l)).toEqual([
      `Respell “${AR}” → “${AR2}”`,
      `Replace “${AR}” → “${AR2}” in Gloss`,
      `Clear “${AR}” in Gloss`,
      `Set Gloss to “${AR2}”`,
      'Clear Gloss',
      `Replace “${AR}” → “${AR2}” in Gloss of Lex`,
      `Set Gloss to “${AR2}” where empty in Lex`,
    ]);
  });

  it('cut each text of a field change at 40 characters, as a cell edit is cut', () => {
    const kept = '\u{10400}'.repeat(40);
    const long = `${kept}x`;
    const label = (change) => fieldApplyLabel(change, 'Gloss');
    expect(label({ action: 'set', value: kept })).toBe(`Set Gloss to “${kept}”`);
    expect(label({ action: 'set', value: long })).toBe(`Set Gloss to “${kept}…”`);
    expect(label({ action: 'replace', find: long, repl: long })).toBe(
      `Replace “${kept}…” → “${kept}…” in Gloss`,
    );
    expect(label({ action: 'replace', find: long, repl: '' })).toBe(`Clear “${kept}…” in Gloss`);
  });

  it('are drawn in History with each value in a <bdi>, the text the stored label', async () => {
    for (const [label, values] of labels) {
      const view = await renderComponent(<IsolatedLabel label={label} />);
      expect(view.container.textContent).toBe(label);
      const innermost = [...view.container.querySelectorAll('bdi')]
        .filter((b) => !b.querySelector('bdi'))
        .map((b) => b.textContent);
      expect(innermost).toEqual(values);
      await view.unmount();
    }
  });

  // Entries saved before this stored the isolates. They are left as they are:
  // drawn, the text is still exactly what was stored, with nothing added.
  it('draws a label stored with isolates as it was stored', async () => {
    const stored = `Respell “\u2068${AR}\u2069” → “\u2068${AR2}\u2069”`;
    expect(labelText([stored])).toBe(stored);
    const view = await renderComponent(<IsolatedLabel label={stored} />);
    expect(view.container.textContent).toBe(stored);
    await view.unmount();
  });
});
