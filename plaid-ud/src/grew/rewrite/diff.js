// Compare a sentence graph with its rewritten copy and say what changed, two
// ways: change lines for the preview (a person reads these), and the writes
// that bring the server up to date (the runner executes these). Node ids are
// syntactic-word token ids and edge ids are relation ids, so the address book
// each node carries (spanIds) turns a feature change into a span write.
//
// The graph's root edge runs from the anchor node; the server stores it as a
// self-loop on the root word, so an edge's server source is its target when
// its source is the anchor. Features a rule set on the anchor stay local.
//
// Writes come in three phases the runner keeps in order:
//   tokens        delete the words `del_node` removed (their spans and
//                 relations go with them, so nothing else is written for them)
//   lemmaCreates  lemma spans for words that now need one, because a
//                 dependency hangs on the lemma span and a word may have
//                 gained one without ever having a lemma; one made only for
//                 an edge carries the lemma-from-form rule's `metadata`
//   main          every other span and relation write; relation creates and
//                 endpoint moves name their words, and the runner resolves a
//                 word to its lemma span (existing or just created)

import { sameStoredValue } from '@larc-iu/plaid-client';
import { liveNodes, ANCHOR } from './graph.js';
import { GrewRuntimeError } from '../errors.js';
import { isEnhancedLabel, bareLabel } from '../edgeLabel.js';
import { SUPPRESS_KEY } from '../../domain/enhancedGraph.js';
import { notSetUp } from '../../../../plaid-ui/src/domain/setupGuard.js';
import { lossPhrase } from '../../../../plaid-ui/src/domain/annotationLoss.js';
import { otherDeleteLoss } from '../../domain/otherLoss.js';
import { lemmaFromForm } from '../../domain/newUdWord.js';
import { t, msg } from '../../../../plaid-ui/src/lib/i18n.js';

const COLUMN_LAYER = {
  form: 'formLayer',
  lemma: 'lemmaLayer',
  upos: 'uposLayer',
  xpos: 'xposLayer',
};

export function diffGraphs(before, rewritten, layerInfo) {
  const after = withRelabelsMoved(before, rewritten);
  const changes = [];
  const writes = { tokens: [], lemmaCreates: [], main: [] };
  const layer = (key) => layerInfo[key]?.id;
  const formOf = (g, id) => (id === ANCHOR ? t('(root)') : (g.nodes.get(id)?.form ?? '?'));
  const serverSrc = (e) => (e.src === ANCHOR ? e.tgt : e.src);
  const deleted = new Set();

  // --- words ---
  for (const id of before.order) {
    const b = before.nodes.get(id);
    const a = after.nodes.get(id);
    if (b.deleted || b.anchor) continue;
    if (a.deleted) {
      deleted.add(id);
      changes.push({
        kind: 'node',
        node: id,
        ...line(msg('{form}: word deleted'), { form: b.form }),
      });
      continue;
    }
    for (const col of ['form', 'lemma', 'upos', 'xpos']) {
      // A value in another Unicode form is the one stored (core composes).
      if (sameStoredValue(a[col], b[col])) continue;
      changes.push({
        kind: 'feat',
        node: id,
        ...line(msg('{form}: {column} {from} → {to}'), {
          form: b.form,
          column: col,
          from: describe(b[col]),
          to: describe(a[col]),
        }),
      });
      if (col === 'lemma' && a.lemma === undefined) {
        // A cleared lemma keeps its span, with no value. The span is the
        // tree's node, so deleting it takes the word's relations with it on
        // the server, and the writes that follow name relations that are
        // already gone, or hang a new edge on a span that is. The editor's
        // own cell does the same (ConlluDocument.setColumn).
        writes.main.push({
          op: 'updateSpan',
          id: b.spanIds.lemma,
          value: null,
          metadata: b.spanMeta.lemma,
        });
        continue;
      }
      if (col === 'lemma' && !b.spanIds.lemma) continue; // created below, with its value
      columnWrite(writes.main, b, col, a[col], layer(COLUMN_LAYER[col]));
    }
    const keys = new Set([...b.feats.keys(), ...a.feats.keys()]);
    for (const key of [...keys].sort()) {
      const bv = b.feats.get(key);
      const av = a.feats.get(key);
      // The other values of a feature given twice go once the rule has set the
      // feature or removed it.
      if (!a.moreFeats.has(key)) {
        for (const { value, spanId } of b.moreFeats.get(key) || []) {
          changes.push({
            kind: 'feat',
            node: id,
            ...line(msg('{form}: {key}={value} removed'), { form: b.form, key, value }),
          });
          writes.main.push({ op: 'deleteSpan', id: spanId });
        }
      }
      if (sameStoredValue(bv, av)) continue;
      const spanId = b.spanIds.features.get(key);
      if (av === undefined) {
        changes.push({
          kind: 'feat',
          node: id,
          ...line(msg('{form}: {key}={value} removed'), { form: b.form, key, value: bv }),
        });
        writes.main.push({ op: 'deleteSpan', id: spanId });
      } else if (bv === undefined) {
        changes.push({
          kind: 'feat',
          node: id,
          ...line(msg('{form}: {key}={value} added'), { form: b.form, key, value: av }),
        });
        writes.main.push({
          op: 'createSpan',
          layer: layer('featuresLayer'),
          tokens: [id],
          value: `${key}=${av}`,
        });
      } else {
        changes.push({
          kind: 'feat',
          node: id,
          ...line(msg('{form}: {key} {from} → {to}'), { form: b.form, key, from: bv, to: av }),
        });
        writes.main.push({
          op: 'updateSpan',
          id: spanId,
          value: `${key}=${av}`,
          metadata: b.spanMeta.features.get(key),
        });
      }
    }
  }

  // A word token goes when the last of its syntactic words does: left
  // standing it holds a stretch of text with nothing said about it, and the
  // grid shows a stand-in word over it again. One syntactic word of a
  // multi-word token going leaves the token, and its other words, alone.
  // The token takes with it what the text's other layers hold on it, whoever
  // made them, and the word's line says how much (N1-CASCADE-3).
  // The row's loss is counted once over every token it deletes, so a link
  // over two deleted words is one link (REV-N5-APPS R7). Each word's line
  // names what its own token adds to the count, and the last such line what
  // the row only shortens.
  let loss = { annotations: 0, links: 0, shortened: { annotations: 0, links: 0 } };
  {
    const wordCounts = new Map();
    for (const id of before.order) {
      const b = before.nodes.get(id);
      if (b.deleted || b.anchor || !b.wordId) continue;
      wordCounts.set(b.wordId, (wordCounts.get(b.wordId) || 0) + 1);
    }
    const goneCounts = new Map();
    for (const id of deleted) {
      const wordId = before.nodes.get(id)?.wordId;
      if (wordId) goneCounts.set(wordId, (goneCounts.get(wordId) || 0) + 1);
    }
    let last = null; // { at, form, phrase } of the last line that names a loss
    for (const id of deleted) {
      const b = before.nodes.get(id);
      const wholeWord = b.wordId && goneCounts.get(b.wordId) === wordCounts.get(b.wordId);
      if (wholeWord && writes.tokens.some((w) => w.id === b.wordId)) continue;
      const tokenId = wholeWord ? b.wordId : id;
      writes.tokens.push({ op: 'deleteToken', id: tokenId });
      const now = otherDeleteLoss(
        layerInfo,
        writes.tokens.map((w) => w.id),
      );
      const phrase = lossPhrase({
        annotations: now.annotations - loss.annotations,
        links: now.links - loss.links,
      });
      loss = now;
      if (!phrase) continue;
      const at = changes.findIndex((c) => c.kind === 'node' && c.node === id);
      changes[at] = {
        kind: 'node',
        node: id,
        loss: true,
        ...line(msg('{form}: word deleted, with {loss}'), { form: b.form, loss: phrase }),
      };
      last = { at, form: b.form, phrase };
    }
    const cut = lossPhrase(loss.shortened);
    if (cut) {
      if (!last) {
        const node = [...deleted].at(-1);
        last = {
          at: changes.findIndex((c) => c.kind === 'node' && c.node === node),
          form: before.nodes.get(node)?.form,
          phrase: '',
        };
      }
      const { at, form, phrase } = last;
      changes[at] = {
        kind: 'node',
        node: changes[at].node,
        loss: true,
        ...(phrase
          ? line(msg('{form}: word deleted, with {loss}, and shortens {cut}'), {
              form,
              loss: phrase,
              cut,
            })
          : line(msg('{form}: word deleted, and shortens {cut}'), { form, cut })),
      };
    }
  }

  // --- edges ---
  // An edge labelled `E:` lives in the enhanced layer and any other in the
  // tree's, under the bare deprel either way (edgeLabel.js).
  const touchesDeleted = (e) => deleted.has(e.src) || deleted.has(e.tgt);
  const needsLemma = new Set();
  // An enhanced edge says something only against the tree as the rule LEFT it,
  // and against the other extras landing beside it, so every extra a rule
  // creates, relabels or moves is settled once every edge has been read
  // (below). An entry carries what to write if the edge stands, and `row`, the
  // stored relation behind it, which is what a drop deletes and what a line
  // about a drop names: an edge that moved is not gone from where it lands,
  // it is gone from where it was.
  const pendingExtras = [];
  const layerIdOf = (key, what) => {
    const id = layer(key);
    if (!id) throw new GrewRuntimeError(notSetUp(`no ${what} layer`));
    return id;
  };
  const enhancedLayerId = () => layerIdOf('enhancedRelationLayer', 'enhanced dependency relation');
  const basicLayerId = () => layerIdOf('relationLayer', 'dependency relation');
  const writeCreate = (a, layerId, extra = {}) => {
    writes.main.push({
      op: 'createRelation',
      layer: layerId,
      src: serverSrc(a),
      tgt: a.tgt,
      value: bareLabel(a.label),
      ...extra,
    });
    needsLemma.add(serverSrc(a));
    needsLemma.add(a.tgt);
  };
  const emit = (lines, ops, needs = []) => {
    for (const l of lines) changes.push({ kind: 'edge', ...l });
    writes.main.push(...ops);
    for (const n of needs) needsLemma.add(n);
  };
  const pairOf = (e) => `${e.src}>${e.tgt}`;
  for (const [id, b] of before.edges) {
    const a = after.edges.get(id);
    if (!a) {
      if (touchesDeleted(b)) {
        // It goes with the word, which goes after the moves (runner.js). Its
        // dependent may get another head there, so in a document whose writes
        // take several requests it has to go first.
        if (!deleted.has(b.tgt) && !isEnhancedLabel(b.label))
          writes.main.push({ op: 'deleteRelation', id });
        continue;
      }
      changes.push({
        kind: 'edge',
        ...line(msg('{src} → {tgt}: {label} removed'), {
          src: formOf(before, b.src),
          tgt: formOf(before, b.tgt),
          label: b.label,
        }),
      });
      writes.main.push({ op: 'deleteRelation', id });
      continue;
    }
    const lines = [];
    if (!sameStoredValue(a.label, b.label)) {
      lines.push(
        line(msg('{src} → {tgt}: {from} → {to}'), {
          src: formOf(after, a.src),
          tgt: formOf(after, a.tgt),
          from: b.label,
          to: a.label,
        }),
      );
    }
    if (a.src !== b.src) {
      lines.push(
        line(msg('{label} of {word}: head {from} → {to}'), {
          label: a.label,
          word: formOf(after, a.tgt),
          from: formOf(before, b.src),
          to: formOf(after, a.src),
        }),
      );
    }
    if (a.tgt !== b.tgt) {
      lines.push(
        line(msg('{label} from {word}: {from} → {to}'), {
          label: a.label,
          word: formOf(after, a.src),
          from: formOf(before, b.tgt),
          to: formOf(after, a.tgt),
        }),
      );
    }
    // The relation as it stands on the server now, which is where it is drawn
    // and what a drop takes away.
    const row = {
      id,
      label: b.label,
      src: formOf(before, b.src),
      tgt: formOf(before, b.tgt),
    };
    // A relation never changes layers, so an edge that changed graphs
    // (`e.enhanced = yes`) is deleted from one and created in the other.
    if (isEnhancedLabel(a.label) !== isEnhancedLabel(b.label)) {
      const del = [{ op: 'deleteRelation', id }];
      if (isEnhancedLabel(a.label)) {
        pendingExtras.push({ a, lines, layerId: enhancedLayerId(), create: true, ops: del, row });
      } else {
        emit(lines, del);
        writeCreate(a, basicLayerId());
      }
      continue;
    }
    const ops = [];
    const needs = [];
    if (!sameStoredValue(a.label, b.label)) {
      ops.push({ op: 'updateRelation', id, value: bareLabel(a.label), metadata: b.metadata });
    }
    // A moved head makes the relation the person's (the runner stamps it
    // from the metadata it had).
    if (a.tgt !== b.tgt) {
      ops.push({ op: 'setTarget', id, node: a.tgt, metadata: b.metadata });
      needs.push(a.tgt);
    }
    if (serverSrc(a) !== serverSrc(b)) {
      ops.push({ op: 'setSource', id, node: serverSrc(a), metadata: b.metadata });
      needs.push(serverSrc(a));
    }
    // An extra the rule left alone is left alone: only what it touched is
    // settled against the tree.
    if (isEnhancedLabel(a.label) && ops.length) {
      pendingExtras.push({ a, lines, layerId: enhancedLayerId(), ops, needs, row });
      continue;
    }
    emit(lines, ops, needs);
  }
  for (const [id, a] of after.edges) {
    if (before.edges.has(id)) continue;
    const added = line(msg('{src} → {tgt}: {label} added'), {
      src: formOf(after, a.src),
      tgt: formOf(after, a.tgt),
      label: a.label,
    });
    if (isEnhancedLabel(a.label)) {
      pendingExtras.push({
        a,
        lines: [added],
        layerId: enhancedLayerId(),
        create: true,
        row: null,
      });
      continue;
    }
    emit([added], []);
    writeCreate(a, basicLayerId());
  }

  // --- the extra edges a rule touched, pair by pair ---
  // Over a pair the tree joins (as the rule left it), an extra edge is what
  // it is when drawn in the editor (ConlluDocument.createEnhancedRelation):
  //   the tree's own label   nothing to store. The enhanced graph has that
  //                          edge from the tree, unless the pair is suppressed,
  //                          and a stored copy would be a second copy of one
  //                          edge (DEPS names each head once).
  //   another label          a RELABEL. The new edge stands in place of the
  //                          tree's, so a suppressor goes in with it, but only
  //                          where the enhanced layer had nothing over the
  //                          pair, which is the editor's condition too.
  // Grew would keep both edges, and an annotator who wants both can put the
  // tree's back with Ctrl/Cmd+click. Settled here and not as each command
  // runs, because a later command may delete or move the tree edge: a rule
  // that adds `E:cc` and then deletes `cc` must keep its `E:cc`.
  const basicLabels = new Map();
  for (const e of after.edges.values()) {
    if (isEnhancedLabel(e.label)) continue;
    if (!basicLabels.has(pairOf(e))) basicLabels.set(pairOf(e), new Set());
    basicLabels.get(pairOf(e)).add(e.label);
  }
  const suppressedBefore = new Set((before.suppressors || []).map(pairOf));
  const enhancedPairsBefore = new Set(suppressedBefore);
  for (const e of before.edges.values())
    if (isEnhancedLabel(e.label)) enhancedPairsBefore.add(pairOf(e));
  const byPair = new Map();
  for (const p of pendingExtras) {
    if (!byPair.has(pairOf(p.a))) byPair.set(pairOf(p.a), []);
    byPair.get(pairOf(p.a)).push(p);
  }
  // What a drop comes to: the stored row goes, and the line names that row,
  // not where the edge was headed. `message` is the line, which says why.
  const drop = (p, message) => {
    if (!p.row) return; // nothing was stored, so nothing is written
    emit(
      [line(message, { src: p.row.src, tgt: p.row.tgt, label: p.row.label })],
      [{ op: 'deleteRelation', id: p.row.id }],
    );
  };
  const touched = new Set(pendingExtras.map((p) => p.a.id));
  // The label of every extra the rule left alone, by pair.
  const untouched = new Set(
    [...after.edges.values()]
      .filter((e) => isEnhancedLabel(e.label) && !touched.has(e.id))
      .map((e) => `${pairOf(e)}\u0000${bareLabel(e.label)}`),
  );
  for (const [pair, extras] of byPair) {
    // Two extras the rule leaves over one pair under one label are one edge.
    // Keep a stored row over a new one, so an edge is moved rather than
    // deleted and made again.
    const kept = [];
    for (const p of extras) {
      if (untouched.has(`${pair}\u0000${bareLabel(p.a.label)}`)) {
        drop(p, msg('{src} → {tgt}: {label} removed, the graph already has it'));
        continue;
      }
      const twin = kept.find((k) => bareLabel(k.a.label) === bareLabel(p.a.label));
      if (!twin) kept.push(p);
      else if (!twin.row && p.row) {
        drop(twin, msg('{src} → {tgt}: {label} removed, the graph already has it'));
        kept[kept.indexOf(twin)] = p;
      } else drop(p, msg('{src} → {tgt}: {label} removed, the graph already has it'));
    }
    const basics = basicLabels.get(pair);
    // Read over every extra, for one dropped as a second copy leaves its label
    // here all the same.
    const relabels = extras.some((p) => !basics?.has(bareLabel(p.a.label)));
    // A relabel that moved here with its tree edge brings its suppressor,
    // whatever other extra the pair held.
    const suppress =
      Boolean(basics) &&
      relabels &&
      !(after.movedPairs?.has(pair) ? suppressedBefore : enhancedPairsBefore).has(pair);
    const treeGivesIt = (p) =>
      basics?.has(bareLabel(p.a.label)) && !suppress && !suppressedBefore.has(pair);
    for (const p of kept) {
      if (treeGivesIt(p)) {
        // A row that is already an extra is dropped because the tree says the
        // same thing. One on its way out of the tree is just deleted.
        drop(
          p,
          isEnhancedLabel(p.row?.label)
            ? msg('{src} → {tgt}: {label} removed, the tree gives it')
            : msg('{src} → {tgt}: {label} removed'),
        );
        continue;
      }
      emit(p.lines, p.ops || [], p.needs);
      if (p.create) writeCreate(p.a, p.layerId);
    }
    if (suppress) {
      const { a, layerId } = extras[0];
      changes.push({
        kind: 'edge',
        ...line(msg('{src} → {tgt}: {labels} left out of the enhanced graph'), {
          src: formOf(after, a.src),
          tgt: formOf(after, a.tgt),
          labels: [...basics].join(', '),
        }),
      });
      writeCreate(a, layerId, { value: null, metadata: { [SUPPRESS_KEY]: true } });
    }
  }

  // A suppressor says the enhanced graph leaves out the basic edge it lies
  // over. Once a rule has removed or moved that edge it says nothing, so it
  // goes in the same write (the editor's own deletes do the same).
  //
  // It goes with the relabel it was made for, too. Relabelling an edge for
  // the enhanced graph is stored as a suppressor over the tree's edge plus an
  // extra under the new label, so a rule that deletes the extra asked for the
  // label to go, not for the word to be cut out of the enhanced graph. Left
  // standing, the suppressor gave the word no enhanced head at all, which
  // rules cannot see and nothing on screen said.
  const basicPairs = new Set();
  for (const e of after.edges.values())
    if (!isEnhancedLabel(e.label)) basicPairs.add(`${e.src}>${e.tgt}`);
  // Only a pair that HELD an extra was a relabel. A pair with a suppressor
  // and nothing else is a plain leaving-out, which a rule that touches
  // neither must not undo.
  const extrasBefore = new Set();
  for (const e of before.edges.values())
    if (isEnhancedLabel(e.label)) extrasBefore.add(`${e.src}>${e.tgt}`);
  const extrasAfter = new Set();
  for (const e of after.edges.values())
    if (isEnhancedLabel(e.label)) extrasAfter.add(`${e.src}>${e.tgt}`);
  for (const s of before.suppressors || []) {
    const pair = `${s.src}>${s.tgt}`;
    if (touchesDeleted(s)) continue;
    const relabelUndone = extrasBefore.has(pair) && !extrasAfter.has(pair);
    if (basicPairs.has(pair) && !relabelUndone) continue;
    if (basicPairs.has(pair)) {
      const label = [...(basicLabels.get(pair) || [])].join(', ');
      changes.push({
        kind: 'edge',
        ...line(msg('{src} → {tgt}: {labels} back in the enhanced graph'), {
          src: formOf(after, s.src),
          tgt: formOf(after, s.tgt),
          labels: label,
        }),
      });
    }
    writes.main.push({ op: 'deleteRelation', id: s.id });
  }

  // --- lemma spans that must exist first ---
  for (const n of liveNodes(after)) {
    if (n.anchor) continue;
    const b = before.nodes.get(n.id);
    const gained = b.lemma === undefined && n.lemma !== undefined;
    if (b.spanIds.lemma || !(gained || needsLemma.has(n.id))) continue;
    // One the rule set is the writer's. One made only to hang an edge on is
    // the lemma-from-form rule's, from the word's Form as the rewrite leaves
    // it (graph.js reads the form through formOf), as the editor's arc makes it.
    const { value, metadata } = gained
      ? { value: n.lemma }
      : lemmaFromForm(n.id, { form: n.form, text: n.form });
    if (!gained)
      changes.push({
        kind: 'feat',
        node: n.id,
        ...line(msg('{form}: lemma {lemma} added'), { form: b.form, lemma: value }),
      });
    writes.lemmaCreates.push({
      op: 'createSpan',
      layer: layer('lemmaLayer'),
      tokens: [n.id],
      value,
      ...(metadata ? { metadata } : {}),
      node: n.id,
    });
  }

  // --- what Grew allows and the project's rules refuse ---
  // One head a word (being the root counts) and no cycle in the tree. The
  // server refuses a write that breaks either, so the sentence is an error the
  // preview leaves out, and Apply writes the rest. What the stored tree
  // already breaks is not the rule's doing and is not counted against it.
  const errors = [];
  const tree = (g) => {
    const count = new Map();
    const headOf = new Map();
    for (const e of g.edges.values()) {
      if (isEnhancedLabel(e.label)) continue;
      count.set(e.tgt, (count.get(e.tgt) || 0) + 1);
      headOf.set(e.tgt, e.src);
    }
    return { count, headOf };
  };
  // A feature or a label left without a value would be stored as one that says
  // nothing.
  const empty = (name) => errors.push(t('{name} cannot be empty.', { name }));
  for (const [id, a] of after.nodes) {
    if (a.deleted || a.anchor) continue;
    const b = before.nodes.get(id);
    for (const col of Object.keys(COLUMN_LAYER))
      if (a[col] === '' && b[col] !== '') empty(`${b.form}.${col}`);
    for (const [key, v] of a.feats)
      if (v === '' && b.feats.get(key) !== '') empty(`${b.form}.${key}`);
  }
  for (const [id, e] of after.edges)
    if (bareLabel(e.label) === '' && before.edges.get(id)?.label !== e.label)
      empty(`${formOf(after, e.src)} → ${formOf(after, e.tgt)}`);
  // The root anchor is no word, so no edge can end there.
  if ([...after.edges.values()].some((e) => e.tgt === ANCHOR))
    errors.push(t('{word} would have a head.', { word: formOf(after, ANCHOR) }));
  const was = tree(before);
  const now = tree(after);
  for (const [id, n] of now.count) {
    if (n > 1 && n > (was.count.get(id) || 0))
      errors.push(t('{word} would have {n} heads.', { word: formOf(after, id), n }));
  }
  if (!errors.length) {
    const known = new Set(cyclesOf(was.headOf).map((c) => [...c].sort().join(' ')));
    for (const cycle of cyclesOf(now.headOf)) {
      if (known.has([...cycle].sort().join(' '))) continue;
      const forms = cycle.map((id) => formOf(after, id));
      errors.push(
        forms.length === 1
          ? t('{word} would head itself.', { word: forms[0] })
          : t('{words} would form a cycle.', { words: forms.join(', ') }),
      );
    }
  }

  return { changes, writes, errors, loss };
}

// The rewritten graph with each relabel moved along with its tree edge, as the
// editor moves it (enhancedGraph.js, relabelRowsOver). A relabel is a
// suppressor and the extras over the tree edge's pair. When a rule gives that
// edge's dependent a new head and leaves the extras alone, the extras go to
// the new head with it, and the suppressor follows them there (settled below,
// with every extra that moved). Left behind, the extra was a second enhanced
// head the rule never asked for. An extra the rule itself touched is the
// rule's to place.
function withRelabelsMoved(before, after) {
  const pair = (e) => `${e.src}>${e.tgt}`;
  const suppressed = new Set((before.suppressors || []).map(pair));
  const newHead = new Map();
  for (const [id, b] of before.edges) {
    const a = after.edges.get(id);
    if (!a || isEnhancedLabel(b.label) || isEnhancedLabel(a.label)) continue;
    // The root is no head to move a relabel to or from (H3-4-1), as in the
    // editor: the relabel stays where it was.
    if (a.src === ANCHOR || b.src === ANCHOR) continue;
    if (a.tgt === b.tgt && a.src !== b.src && suppressed.has(pair(b))) newHead.set(pair(b), a.src);
  }
  if (!newHead.size) return after;
  const edges = new Map(after.edges);
  const movedPairs = new Set();
  for (const [id, b] of before.edges) {
    const a = after.edges.get(id);
    if (!a || !isEnhancedLabel(b.label) || !newHead.has(pair(b))) continue;
    if (a.src !== b.src || a.tgt !== b.tgt || a.label !== b.label) continue;
    const moved = { ...a, src: newHead.get(pair(b)) };
    edges.set(id, moved);
    movedPairs.add(pair(moved));
  }
  return { ...after, edges, movedPairs };
}

// Each cycle of a one-head-a-word tree (`headOf` maps a word to its head), as
// its words in the order the heads lead. A word walked from leads either to
// the anchor or into a cycle.
function cyclesOf(headOf) {
  const out = [];
  const done = new Set();
  for (const start of headOf.keys()) {
    const path = [];
    const onPath = new Map();
    let cur = start;
    while (cur !== undefined && cur !== ANCHOR && !done.has(cur) && !onPath.has(cur)) {
      onPath.set(cur, path.length);
      path.push(cur);
      cur = headOf.get(cur);
    }
    if (cur !== undefined && onPath.has(cur)) out.push(path.slice(onPath.get(cur)));
    path.forEach((id) => done.add(id));
  }
  return out;
}

// A span write for one column value on a word.
function columnWrite(list, node, col, value, layerId) {
  const spanId = node.spanIds[col];
  if (value === undefined) {
    if (spanId) list.push({ op: 'deleteSpan', id: spanId });
    return;
  }
  // The Form span exists only while the form differs from the text.
  if (col === 'form' && value === node.substring) {
    if (spanId) list.push({ op: 'deleteSpan', id: spanId });
    return;
  }
  if (spanId) list.push({ op: 'updateSpan', id: spanId, value, metadata: node.spanMeta[col] });
  else list.push({ op: 'createSpan', layer: layerId, tokens: [node.id], value });
}

const describe = (v) => (v === undefined ? t('(none)') : String(v));

// A change line as `text` and as `parts`: the line's own words at even
// indices and each value it names (a form, a label, a feature) at odd ones.
// The preview isolates every value, since an Arabic form on each side of an
// arrow otherwise joins the arrow into one right-to-left run and the line
// reads as the relation going the other way. `message` is the whole line, in
// the interface's language, which may put its values in another order: each
// value goes in as a marker and the translation is cut at the markers.
const MARK = String.fromCharCode(1);
function line(message, values) {
  const names = Object.keys(values);
  const marked = Object.fromEntries(names.map((k, i) => [k, `${MARK}${i}${MARK}`]));
  const parts = t(message, marked)
    .split(MARK)
    .map((piece, i) => (i % 2 ? String(values[names[Number(piece)]]) : piece));
  return { text: parts.join(''), parts };
}
