import { describe, expect, it } from 'vitest';
import { CAP_EM, GAP_EM, MIN_EM, PAD_EM, timeLayout } from './timeLayout.js';

// Each character 6px, an em 10px.
const EM = 10;
const measure = (text) => [...text].length * 6;
const box = (layout, id) => {
  const [from, to] = layout.at.get(id);
  return { left: from * layout.width, width: (to - from) * layout.width };
};
const a = (id, from, to, value) => ({ id, from, to, value });

describe('the time line of a Structure tab', () => {
  // Two words, a long pause between them, morphemes and glosses under the
  // words, a sentence-wide translation.
  const stretch = {
    tiers: {
      wd: [a('w1', 0, 0.05, 'perros'), a('p', 0.05, 0.95, '<p:>'), a('w2', 0.95, 1, 'ladran')],
      mb: [a('m1', 0, 0.025, 'perro'), a('m2', 0.025, 0.05, '-s'), a('m3', 0.95, 1, 'ladr-an')],
      gl: [a('g1', 0, 0.025, 'dog'), a('g2', 0.025, 0.05, 'PL'), a('g3', 0.95, 1, 'bark-3PL')],
      ft: [a('f', 0, 1, 'the dogs bark')],
    },
  };

  it('gives each annotation with text its text’s width at least, and 1.5em at least', () => {
    const layout = timeLayout(stretch, measure, EM);
    for (const list of Object.values(stretch.tiers)) {
      for (const x of list) {
        const need = Math.max(MIN_EM * EM, measure(x.value) + PAD_EM * EM);
        expect(box(layout, x.id).width, x.id).toBeGreaterThanOrEqual(need - 1e-6);
      }
    }
  });

  it('never lets a long pause take the row: it is as wide as its text', () => {
    const layout = timeLayout(stretch, measure, EM);
    const pause = box(layout, 'p').width;
    expect(pause).toBeCloseTo(Math.max(MIN_EM * EM, measure('<p:>') + PAD_EM * EM));
    expect(pause).toBeLessThan(box(layout, 'w1').width + box(layout, 'w2').width);
  });

  it('keeps children inside their parent, and a parent as wide as its children', () => {
    const layout = timeLayout(stretch, measure, EM);
    const w1 = box(layout, 'w1');
    const [m1, m2] = [box(layout, 'm1'), box(layout, 'm2')];
    expect(m1.left).toBeCloseTo(w1.left);
    expect(m2.left + m2.width).toBeCloseTo(w1.left + w1.width);
    expect(w1.width).toBeGreaterThanOrEqual(m1.width + m2.width - 1e-6);
  });

  it('cuts a long text at the cap, never more than three times the median, and says so', () => {
    const long = 'x'.repeat(60);
    const layout = timeLayout(
      { tiers: { wd: [a('a', 0, 0.3, 'uno'), a('b', 0.3, 0.6, 'dos'), a('c', 0.6, 1, long)] } },
      measure,
      EM,
    );
    const median = Math.max(MIN_EM * EM, measure('dos') + PAD_EM * EM);
    expect(box(layout, 'c').width).toBeCloseTo(Math.min(CAP_EM * EM, 3 * median));
    expect([...layout.clipped]).toEqual(['c']);
  });

  it('gives twenty morphemes under one word each its own width, the word as wide as them', () => {
    const morphs = Array.from({ length: 20 }, (_, i) => a(`m${i}`, i / 20, (i + 1) / 20, `m${i}`));
    const layout = timeLayout({ tiers: { wd: [a('w', 0, 1, 'word')], mb: morphs } }, measure, EM);
    for (const m of morphs) {
      expect(box(layout, m.id).width).toBeGreaterThanOrEqual(MIN_EM * EM - 1e-6);
    }
    expect(box(layout, 'w').width).toBeCloseTo(layout.width);
  });

  it('gives a silence no annotation covers a narrow gap', () => {
    const layout = timeLayout(
      { tiers: { wd: [a('a', 0, 0.1, 'uno'), a('b', 0.9, 1, 'dos')] } },
      measure,
      EM,
    );
    expect(box(layout, 'b').left - (box(layout, 'a').left + box(layout, 'a').width)).toBeCloseTo(
      GAP_EM * EM,
    );
  });
});
