import { describe, it, expect, afterEach, vi } from 'vitest';
import { eafOf, screenOf } from '@/test/elanScreen.js';

const saved = vi.hoisted(() => []);
vi.mock('@ui/lib/download.js', async (real) => ({
  ...(await real()),
  saveBlob: (blob, name) => saved.push({ blob, name }),
}));

let screen;
afterEach(async () => {
  await screen?.close();
  screen = null;
  saved.length = 0;
});

describe('Download list of values', () => {
  it('saves a row for each annotation of every file, as the settings are now', async () => {
    const tiers = [
      { id: 'tx', anns: [['a1', 0, 1000, 'uno']] },
      { id: 'note', anns: [['n1', 1500, 2000, 'zz']] },
    ];
    screen = await screenOf([
      ['a.eaf', eafOf(tiers)],
      ['b.eaf', eafOf(tiers)],
    ]);
    const save = async () => {
      await screen.step(() => screen.button('Download list of values').click());
      const { blob, name } = saved.at(-1);
      expect(name).toBe('values.csv');
      const text = await new Promise((done) => {
        const r = new FileReader();
        r.onload = () => done(r.result);
        r.readAsText(blob);
      });
      return text.trim().split('\r\n').slice(1);
    };
    // Also before every tier is assigned.
    const before = await save();
    expect(before).toHaveLength(4);
    expect(before[1]).toBe('a.eaf,note,zz,00:00:01.500,00:00:02.000,,Tier unassigned.');
    await screen.assign({ tx: 'sentences', note: 'onSentence' });
    expect(await save()).toEqual(
      ['a.eaf', 'b.eaf'].flatMap((file) => [
        `${file},tx,uno,00:00:00.000,00:00:01.000,Sentences,`,
        `${file},note,zz,00:00:01.500,00:00:02.000,,Not converted: not inside any sentence.`,
      ]),
    );
  });
});
