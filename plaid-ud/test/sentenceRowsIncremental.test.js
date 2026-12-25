// The annotation grid's rows are built again on each change to the document,
// keeping what the last build worked out for every sentence the change left
// as it was (`sentenceRowMemo`). The property: over thousands of random
// edits, made as every edit is made (a patch, which keeps every row it did
// not change the object it was), the kept rows read exactly as a build from
// nothing (`keptSentenceRows` with a fresh memo), and an edit to one sentence
// leaves the other sentences' rows the objects they were.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { ConlluDocument } from '../src/domain/ConlluDocument.js';
import { keptSentenceRows, sentenceRowMemo } from '../src/domain/sentenceRows.js';
import { rawDocFromConllu } from './helpers/rawDoc.js';

const rng = (seed) => {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    int: (n) => Math.floor(next() * n),
    pick: (l) => l[Math.floor(next() * l.length)],
  };
};

const UPOS = ['NOUN', 'VERB', 'ADJ', 'DET', 'ADP', 'PRON', 'PUNCT'];
const FEATS = ['Number=Sing', 'Number=Plur', 'Case=Nom', 'Tense=Past', 'Definite=Def'];
const DEPRELS = ['nsubj', 'obj', 'det', 'case', 'amod', 'punct', 'obl'];

// A treebank of `n` sentences with multi-word tokens, features, a tree each
// and some enhanced edges.
function randomConllu(r, n) {
  const out = [];
  for (let s = 0; s < n; s += 1) {
    const words = 2 + r.int(9);
    const rows = [];
    const forms = [];
    for (let w = 1; w <= words; w += 1) forms.push(`w${s}x${w}${r.int(3) ? '' : 'é'}`);
    const root = 1 + r.int(words);
    const mwt = r.int(3) === 0 && words > 2 ? 1 + r.int(words - 1) : 0;
    for (let w = 1; w <= words; w += 1) {
      if (w === mwt) rows.push(`${w}-${w + 1}\t${forms[w - 1]}${forms[w]}\t_\t_\t_\t_\t_\t_\t_\t_`);
      const head = w === root ? 0 : r.int(4) === 0 ? root : 1 + r.int(words);
      const feats = r.int(2) ? [...new Set([r.pick(FEATS), r.pick(FEATS)])].sort().join('|') : '_';
      const deps =
        r.int(5) === 0 && head !== w ? `${head}:${w === root ? 'root' : r.pick(DEPRELS)}` : '_';
      rows.push(
        [
          w,
          forms[w - 1],
          r.int(5) ? `l${s}x${w}` : '_',
          r.pick(UPOS),
          r.int(3) ? '_' : `X${r.int(3)}`,
          feats,
          head === w ? '_' : head,
          head === w ? '_' : w === root ? 'root' : r.pick(DEPRELS),
          deps,
          '_',
        ].join('\t'),
      );
    }
    out.push(`# sent_id = s${s}`, `# text = ${forms.join(' ')}`, ...rows, '');
  }
  return out.join('\n');
}

let made = 0;
const fresh = (p) => `${p}-new-${(made += 1)}`;

// One random edit, as a patch producer over the document's copy and its
// layer info, as every write of ConlluDocument makes one.
function randomEdit(r) {
  const op = r.int(18);
  const pickLayer = (info) =>
    r.pick(
      [info.formLayer, info.lemmaLayer, info.uposLayer, info.xposLayer, info.featuresLayer].filter(
        Boolean,
      ),
    );
  const k = r.next();
  const k2 = r.next();
  const at = (list, x = k) => (list.length ? list[Math.floor(x * list.length)] : null);
  return (next, info) => {
    const morphemes = info.morphemeTokenLayer?.tokens || [];
    switch (op) {
      case 0: {
        const span = at(pickLayer(info).spans || []);
        if (span) span.value = `v${Math.floor(k2 * 5)}`;
        break;
      }
      case 1: {
        const layer = pickLayer(info);
        const gone = at(layer.spans || []);
        if (gone) layer.spans = layer.spans.filter((s) => s !== gone);
        break;
      }
      case 2: {
        const m = at(morphemes);
        if (m) info.featuresLayer.spans.push({ id: fresh('f'), tokens: [m.id], value: 'Mood=Ind' });
        break;
      }
      case 3: {
        const m = at(morphemes);
        if (m) info.lemmaLayer.spans.push({ id: fresh('l'), tokens: [m.id], value: 'again' });
        break;
      }
      case 4: {
        const rel = at(info.relationLayer?.relations || []);
        if (rel) rel.value = `dep${Math.floor(k2 * 3)}`;
        break;
      }
      case 5: {
        const layer = k2 < 0.5 ? info.relationLayer : info.enhancedRelationLayer;
        const gone = at(layer?.relations || []);
        if (gone) layer.relations = layer.relations.filter((x) => x !== gone);
        break;
      }
      case 6:
      case 7: {
        const layer = op === 6 ? info.relationLayer : info.enhancedRelationLayer;
        const spans = info.lemmaLayer.spans;
        const [a, b] = [at(spans), at(spans, k2)];
        if (layer && a && b)
          layer.relations.push({ id: fresh('r'), source: a.id, target: b.id, value: 'x' });
        break;
      }
      case 8: {
        const gone = at(morphemes);
        if (gone) info.morphemeTokenLayer.tokens = morphemes.filter((m) => m !== gone);
        break;
      }
      case 9: {
        const word = at(info.wordTokenLayer?.tokens || []);
        if (word) {
          info.morphemeTokenLayer.tokens.push({
            id: fresh('m'),
            begin: word.begin,
            end: word.end,
            precedence: Math.floor(k2 * 3),
          });
        }
        break;
      }
      case 10:
        info.textLayer.text.body = `${info.textLayer.text.body}.`;
        break;
      case 11: {
        const layer = info.sentenceTokenLayer;
        const gone = at(layer?.tokens || []);
        if (gone) layer.tokens = layer.tokens.filter((t) => t !== gone);
        break;
      }
      case 12: {
        const sentence = at(info.sentenceTokenLayer?.tokens || []);
        if (sentence) sentence.metadata = { ...(sentence.metadata || {}), note: `n${k2}` };
        break;
      }
      case 13: {
        const layer = pickLayer(info);
        (layer.spans || []).sort((a, b) => (a.id < b.id ? 1 : -1));
        break;
      }
      case 14: {
        const m = at(morphemes);
        if (m && m.end > m.begin + 1) m.end -= 1;
        break;
      }
      case 15: {
        const span = at(pickLayer(info).spans || []);
        const m = at(morphemes, k2);
        if (span && m) span.tokens = [m.id];
        break;
      }
      case 16: {
        const word = at(info.wordTokenLayer?.tokens || []);
        if (word) word.metadata = { form: `F${k2}` };
        break;
      }
      default:
        // Read only.
        void (info.lemmaLayer?.spans || []).length;
    }
  };
}

test('kept rows read exactly as rows built from nothing, over thousands of random edits', () => {
  let steps = 0;
  let kept = 0;
  let rowsSeen = 0;
  for (let seed = 1; seed <= 20; seed += 1) {
    const r = rng(seed);
    const doc = new ConlluDocument({
      raw: rawDocFromConllu(randomConllu(r, 8 + r.int(20)), `d${seed}`, { enhanced: true }),
    });
    let last = doc.sentences;
    for (let step = 0; step < 150; step += 1) {
      doc._applyRawPatch(randomEdit(r));
      const rows = doc.sentences;
      const fromNothing = keptSentenceRows(doc.body, doc.layerInfo, sentenceRowMemo());
      assert.deepStrictEqual(rows, fromNothing, `seed ${seed} step ${step}`);
      assert.equal(JSON.stringify(rows), JSON.stringify(fromNothing), `seed ${seed} step ${step}`);
      const before = new Set(last);
      kept += rows.filter((row) => before.has(row)).length;
      rowsSeen += rows.length;
      last = rows;
      steps += 1;
    }
  }
  assert.equal(steps, 3000);
  // Most edits change one sentence: most rows are the ones before.
  assert.ok(kept / rowsSeen > 0.75, `kept ${kept} of ${rowsSeen}`);
  console.log(`kept ${kept} of ${rowsSeen}`);
});

test('an edit to one sentence leaves every other row the object it was', () => {
  const r = rng(99);
  const doc = new ConlluDocument({ raw: rawDocFromConllu(randomConllu(r, 12), 'one') });
  const before = doc.sentences;
  const target = before[5].tokens[0];
  doc._applyRawPatch((next, info) => {
    const span = info.uposLayer.spans.find((s) => s.tokens.includes(target.token.id));
    span.value = 'INTJ';
  });
  const after = doc.sentences;
  assert.equal(after[5].tokens[0].upos.value, 'INTJ');
  after.forEach((row, i) => {
    if (i !== 5) assert.equal(row, before[i], `row ${i}`);
  });
  assert.notEqual(after[5], before[5]);
  assert.equal(after[5].tokens[1], before[5].tokens[1]);
  assert.equal(after[5].relations, before[5].relations);
});
