// .umr import: text in, a new document in the project out.
//
// The text is the sentences' words joined by spaces, one sentence per line,
// since a .umr file carries tokens and not a text. Sentences tile the text
// (the sentence layer is partitioning), each taking the newline after it.
import { cpLength } from '@larc-iu/plaid-client';
import { UMR_NAMESPACE, missingUmrLayerLabels, getUmrLayerInfo } from '../utils/umrLayerUtils.js';
import { parseUmrFile } from './format/umrFile.js';
import { resolveIlg } from './ilg.js';
import { nfc } from './format/penman.js';
import { DOC_CONSTANTS } from './format/inventory.js';
import {
  buildDocumentGraph,
  fileNumbersItsSentences,
  holdFor,
  KEPT_VARIABLE,
  wordForFile,
  wordsLine,
} from './sentenceGraph.js';
import { createOnce } from '../../../plaid-ui/src/lib/createOnce.js';
import { pendingId } from '../../../plaid-ui/src/domain/pendingIds.js';
import { humanizeError } from '../../../plaid-ui/src/lib/errors.js';
import { CHUNK, sendInChunks } from '../../../plaid-ui/src/domain/bulkChunks.js';
import { listOf, msg, t } from '../../../plaid-ui/src/lib/i18n.js';

/**
 * @param {object} client
 * @param {string} projectId
 * @param {string} name the document's name
 * @param {string} text the .umr file
 * @param {object} layerInfo from getUmrLayerInfo(project), configured
 * @param {object} [options] `into`: an existing document's id to annotate,
 *   whose words must match the file's sentence by sentence; it must hold no
 *   UMR nodes yet. `mint`: a `{ current }` holding the id the new document
 *   is created under, kept by the caller across attempts of the same import
 *   so a second cannot make a second document (createOnce.js). `ilg`: the
 *   project's saved Gloss lines (readIlgConfig), so the report can say when
 *   they show none of the lines the file carried
 * @returns {Promise<{ document: { id: string, name: string }, warnings: string[], attached: boolean }>}
 */
export const importUmrDocument = (client, projectId, name, text, layerInfo, options = {}) =>
  client.withOperation(
    `Import UMR document "${name}"`, // i18n-ignore: an audit label, sent to the server
    () => importDocument(client, projectId, name, text, layerInfo, options),
    IMPORT_KIND,
  );

// What an import is in the audit log, for a reader counting operations by
// kind. Core keeps what an import writes as the file has it, a cycle of
// relations included, where a person's write would be refused.
const IMPORT_KIND = { kind: 'import', ref: 'format:umr' };

async function importDocument(client, projectId, name, text, layerInfo, options) {
  if (!name || !name.trim()) throw new Error(t('Document name is required'));
  if (!text || !text.trim()) throw new Error(t('No content to import'));
  if (!layerInfo?.isConfigured) {
    console.error(
      'UMR layers missing:',
      missingUmrLayerLabels(layerInfo?.missingLayers).join(', '),
    );
    throw new Error(t('This project is not set up for UMR.'));
  }

  const parsed = parseUmrFile(text);
  if (!parsed.sentences.length) {
    const first = parsed.errors?.[0];
    // Content and no sentence: the file has none of the separator lines a
    // sentence starts with.
    const noSeparator = parsed.warnings.some((w) => w.code === 'content-before-first-sentence');
    throw new Error(
      first
        ? t('Failed to read the file: {error}', { error: first.message })
        : noSeparator
          ? t('No sentences found. Each sentence starts with a line of 80 #.')
          : t('No sentences found in the file.'),
    );
  }
  const warnings = [];

  // Onto an existing document: its words are the file's, sentence by sentence,
  // and nothing of the substrate is written.
  let existing = null;
  if (options.into) {
    const raw = await client.documents.get(options.into, true);
    const info = getUmrLayerInfo(raw);
    if (!info.isConfigured) throw new Error(t('The document is not set up for UMR.'));
    const graph = buildDocumentGraph(info);
    if (standingOf(info, graph) === 'graph') throw new Error(hasGraph(raw.name));
    existing = { raw, info, graph };
  }

  const plan = planImport(parsed.sentences, warnings, existing ? { existing: existing.graph } : {});
  // Saved Gloss lines without "Lines an import stored" show none of the
  // file's own lines, which are stored all the same (H17-UMR-3).
  if (
    plan.sentences.some((s) => s.meta.ilg.length) &&
    !resolveIlg(options.ilg).some((e) => e.source === 'stored')
  ) {
    warnings.push(
      t('Gloss lines stored but not shown. Add "Lines an import stored" in UMR settings.'),
    );
  }
  // What an attach makes and changes, for the rollback below: the anchors,
  // whose deletion cascades to the spans and relations made on them, the
  // relations (a triple between two constants the document had hangs on no
  // anchor of this run), and each record it rewrote with its value before.
  let createdTokenIds = [];
  const createdRelationIds = [];
  const rewrittenRecords = [];

  let documentId = existing ? existing.raw.id : null;
  // The name stored, which the report gives: a new document's may be "Name (2)".
  let documentName = name;
  try {
    let textId;
    if (existing) {
      textId = existing.info.textLayer.text.id;
    } else {
      // Names are unique in a project: a name another document holds
      // becomes the first free "Name (2)", which the server picks.
      const created = await createOnce(options.mint ?? { current: null }, (id) =>
        client.documents.create(projectId, name, undefined, undefined, { id, freeName: true }),
      );
      documentId = created.id;
      documentName = created.name ?? name;
      const textResponse = await client.texts.create(layerInfo.textLayer.id, documentId, plan.body);
      textId = textResponse.id;
    }

    // Tokens: sentences, words, node anchors and the sentences' records, then
    // the nodes on the anchors. Onto an existing document, the anchors,
    // records and nodes alone: a sentence that has a record takes what the
    // file said in it. Every row is made under an id minted here, so the
    // nodes name their anchors, sentences and words without waiting for an
    // answer. The sentences go in one request (a sentence layer partitions
    // its text) and every other list in requests of about CHUNK rows
    // (plaid-ui bulkChunks.js), so no request holds the write lock for a
    // whole document's rows. Each request of nodes makes the anchors they
    // stand on, so no anchor is ever stored without its node, whatever cuts
    // the import off after it. A request refused part way is taken back by
    // the catch, with the document, or on an existing one with the anchors,
    // records and relations this run put there and the records it rewrote.
    const sentenceOps = existing
      ? []
      : plan.sentences.map((s) => ({
          id: pendingId(),
          tokenLayerId: layerInfo.sentenceTokenLayer.id,
          text: textId,
          begin: s.begin,
          end: s.end,
        }));
    // The triples between two constants under ids made here, so each
    // sentence's record can list the ones its block writes.
    const tripleIds = plan.triples.map(() => pendingId());
    const recordOf = (s) => {
      const listed = s.triples.map((ref) => (typeof ref === 'number' ? tripleIds[ref] : ref));
      return listed.length ? { ...s.meta, triples: listed } : s.meta;
    };
    const had = existing ? existing.graph.sentences : [];
    const recordOps = plan.sentences
      .filter((s) => !had[s.index - 1]?.recordToken)
      .map((s) => ({
        id: pendingId(),
        tokenLayerId: layerInfo.nodeTokenLayer.id,
        text: textId,
        begin: s.begin,
        end: s.end,
        metadata: { [UMR_NAMESPACE]: recordOf(s) },
      }));
    const wordOps = existing
      ? []
      : plan.sentences.flatMap((s) =>
          s.words.map((w) => ({
            id: pendingId(),
            tokenLayerId: layerInfo.wordTokenLayer.id,
            text: textId,
            begin: w.begin,
            end: w.end,
          })),
        );
    const pieceOps = plan.pieces.map((p) => ({
      id: pendingId(),
      tokenLayerId: layerInfo.nodeTokenLayer.id,
      text: textId,
      begin: p.begin,
      end: p.end,
      ...(p.metadata ? { metadata: p.metadata } : {}),
    }));
    const pieceIds = pieceOps.map((p) => p.id);
    // The sentence tokens by number, for the unaligned nodes to record.
    const sentenceIds = existing
      ? existing.graph.sentences.map((s) => s.tokenId)
      : sentenceOps.map((s) => s.id);
    // The words by their position in text order (planImport), for the
    // aligned nodes to record.
    const wordIds = existing
      ? plan.sentences.flatMap((s) => s.words.map((w) => w.id))
      : wordOps.map((w) => w.id);
    const metaOf = (n) => {
      if (n.home) return { ...n.meta, sentence: sentenceIds[n.home - 1] };
      return n.words.length ? { ...n.meta, words: n.words.map((k) => wordIds[k]) } : n.meta;
    };
    // Nodes: one span per graph node and per constant in use. A constant the
    // document already has (an attach onto one with triples) is reused.
    const toCreate = plan.nodes.filter((n) => !n.existingId);
    const spanOps = toCreate.map((n) => ({
      id: pendingId(),
      spanLayerId: layerInfo.conceptLayer.id,
      tokens: n.pieceIndexes.map((i) => pieceIds[i]),
      value: n.concept,
      metadata: { [UMR_NAMESPACE]: metaOf(n) },
    }));
    const tokensIn = (ops, mine) =>
      sendInChunks(ops, (slice) => {
        // Named before the send: a request whose answer is lost may have
        // made them, and a bulk delete skips an id that is not there.
        if (mine) createdTokenIds.push(...slice.map((op) => op.id));
        return client.batched(async (b) => b.tokens.bulkCreate(slice));
      });
    if (sentenceOps.length) await client.batched(async (b) => b.tokens.bulkCreate(sentenceOps));
    await tokensIn(wordOps, false);
    // The nodes in groups of at most CHUNK rows, each with the anchors its
    // nodes are the first to name.
    const pieceById = new Map(pieceOps.map((op) => [op.id, op]));
    const groups = [];
    let group = { anchors: [], nodes: [] };
    for (const op of spanOps) {
      const anchors = op.tokens.map((id) => pieceById.get(id)).filter(Boolean);
      for (const a of anchors) pieceById.delete(a.id);
      const size = group.anchors.length + group.nodes.length;
      if (group.nodes.length && size + anchors.length + 1 > CHUNK) {
        groups.push(group);
        group = { anchors: [], nodes: [] };
      }
      group.anchors.push(...anchors);
      group.nodes.push(op);
    }
    if (group.nodes.length) groups.push(group);
    for (const { anchors, nodes } of groups) {
      createdTokenIds.push(...anchors.map((op) => op.id));
      await client.batched(async (b) => {
        if (anchors.length) b.tokens.bulkCreate(anchors);
        b.spans.bulkCreate(nodes);
      });
    }
    // An anchor no node stands on: none is planned, and it would go alone.
    await tokensIn([...pieceById.values()], true);
    await tokensIn(recordOps, Boolean(existing));
    const recordWrites = plan.sentences
      .map((s) => [had[s.index - 1]?.recordToken, s])
      .filter(([record]) => record);
    const recordTokens = new Map(
      (existing?.info.nodeTokenLayer.tokens || []).map((tr) => [tr.id, tr]),
    );
    await sendInChunks(recordWrites, (slice) => {
      for (const [record] of slice) {
        rewrittenRecords.push([record, recordTokens.get(record)?.metadata?.[UMR_NAMESPACE]]);
      }
      return client.batched(async (b) => {
        for (const [record, s] of slice) {
          b.tokens.patchMetadata(record, [
            { op: 'set', path: [UMR_NAMESPACE], value: recordOf(s) },
          ]);
        }
      });
    });
    const spanIds = spanOps.map((op) => op.id);
    const createdIndex = new Map(toCreate.map((n, i) => [n.key, i]));
    const spanOf = (key) => {
      const node = plan.nodes[plan.nodeIndex.get(key)];
      return node?.existingId || spanIds[createdIndex.get(key)];
    };

    // Edges and triples, on two layers, in requests of CHUNK rows.
    const edgeOps = plan.edges.map((e) => ({
      id: pendingId(),
      relationLayerId: layerInfo.relationLayer.id,
      source: spanOf(e.source),
      target: spanOf(e.target),
      value: e.role,
      metadata: { [UMR_NAMESPACE]: { order: e.order } },
    }));
    const tripleOps = plan.triples.map((tr, i) => ({
      id: tripleIds[i],
      relationLayerId: layerInfo.documentGraphLayer.id,
      source: spanOf(tr.source),
      target: spanOf(tr.target),
      value: tr.rel,
      metadata: { [UMR_NAMESPACE]: tr.meta },
    }));
    for (const ops of [edgeOps, tripleOps]) {
      await sendInChunks(ops, (slice) => {
        if (existing) createdRelationIds.push(...slice.map((op) => op.id));
        return client.batched(async (b) => b.relations.bulkCreate(slice));
      });
    }

    return {
      document: { id: documentId, name: documentName },
      warnings: [...warnings, ...readerNotes(parsed)],
      attached: !!existing,
    };
  } catch (err) {
    if (existing) {
      // Take back what this run put on the document and put its records back,
      // so a retry is possible. A bulk delete skips an id that is not there.
      try {
        if (createdRelationIds.length) await client.relations.bulkDelete(createdRelationIds);
        if (createdTokenIds.length) await client.tokens.bulkDelete(createdTokenIds);
        await sendInChunks(rewrittenRecords, (slice) =>
          client.batched(async (b) => {
            for (const [record, old] of slice) {
              b.tokens.patchMetadata(record, [
                old === undefined
                  ? { op: 'delete', path: [UMR_NAMESPACE] }
                  : { op: 'set', path: [UMR_NAMESPACE], value: old },
              ]);
            }
          }),
        );
      } catch (delErr) {
        console.error('Failed to take back the attach after its failure:', delErr);
      }
    }
    if (documentId && !existing) {
      try {
        await client.documents.delete(documentId);
      } catch (delErr) {
        console.error('Failed to clean up the document after an import failure:', delErr);
        const wrapped = new Error(
          t('{error} The partial document “{name}” was not deleted. Delete it by hand.', {
            error: humanizeError(err, t('Failed to import.')),
            name: name.trim(),
          }),
        );
        wrapped.cause = err;
        throw wrapped;
      }
    }
    throw err;
  }
}

const hasGraph = (name) => t('"{name}" already has a graph.', { name });

const standingOf = (info, graph) => {
  // Constants (author, root) are not a graph: a document whose only nodes
  // are those is as bare as one with none. A graph kept as text is one.
  if (graph.sentences.some((s) => s.nodes.length || typeof s.rawGraph === 'string')) {
    return 'graph';
  }
  return (info.wordTokenLayer?.tokens || []).length ? 'words' : 'empty';
};

/**
 * What an import of a file does with the project's document of the same
 * name (ruled 2026-09-28, umr-import-repeat-file), from that document read
 * with its body: `{ into }`, its id, when it has words and no graph, and the
 * file's graphs go onto its words; `{ into: null, note }` when it has no
 * words, and the file becomes a new document with that note. A document that
 * already has a graph (a node, or a graph kept as text) refuses: a repeated
 * import is the common accident. Words that differ are found by the import
 * itself (`importUmrDocument` with `into`), and also make a new document.
 *
 * @param {object} raw the document, from `documents.get(id, true)`
 * @returns {{into: string|null, note?: string}}
 */
export function importTarget(raw) {
  const info = getUmrLayerInfo(raw);
  const standing = info.isConfigured ? standingOf(info, buildDocumentGraph(info)) : 'empty';
  if (standing === 'graph') throw new Error(hasGraph(raw.name));
  if (standing === 'empty') {
    return { into: null, note: t('"{name}" has no words.', { name: raw.name }) };
  }
  return { into: raw.id };
}

// Notes the reader makes once per node, said once per sentence instead: the
// Navajo sample has a space before the colon on every alignment line, and the
// report was a line per node. Messages: shown through t().
const PER_SENTENCE = {
  'alignment-space-before-colon': msg('Alignment lines have a space before the colon.'),
  'legacy-unaligned': msg("Alignment '-1--1' is UMR 1.0 for unaligned."),
};

// The number a sentence of the file goes by in the report: the file's own
// `snt` when the file numbers its sentences (fileNumbersItsSentences, an
// excerpt starting at snt5), else its place. `index` is its place, from 1.
const shownNumbers = (parsedSentences) => {
  const byFile = fileNumbersItsSentences(parsedSentences);
  return (index) => (byFile ? (parsedSentences[index - 1]?.snt ?? index) : index);
};

/**
 * What the reader noted about the file, as lines of the import report, after
 * the lines about what the import did. Each names its sentence, and a note
 * the reader made in many sentences (an obsolete header, a missing sentence
 * id) is one line with a count, so it does not bury the rest. A graph the
 * reader could not parse is left out: its sentence has its own "unreadable
 * graph" line (planImport).
 *
 * @param {{warnings?: Array, errors?: Array}} parsed what parseUmrFile returned
 * @returns {string[]}
 */
export function readerNotes(parsed) {
  const shown = shownNumbers(parsed.sentences);
  const lines = [];
  const sentencesOf = new Map();
  const notes = [
    ...(parsed.warnings || []),
    ...(parsed.errors || []).filter((e) => e.code !== 'sentence-graph'),
  ];
  notes.forEach(({ code, message: said, sentence }) => {
    const message = PER_SENTENCE[code] ? t(PER_SENTENCE[code]) : said;
    if (sentence == null) {
      if (!lines.includes(message)) lines.push(message);
      return;
    }
    if (!sentencesOf.has(message)) sentencesOf.set(message, []);
    const list = sentencesOf.get(message);
    if (!list.includes(sentence)) list.push(sentence);
  });
  sentencesOf.forEach((sentences, message) => {
    lines.push(
      sentences.length === 1
        ? t('Sentence {n}: {message}', { n: shown(sentences[0]), message })
        : t('{n} sentences: {message}', { n: sentences.length, message }),
    );
  });
  return lines;
}

// Everything the writes need, computed before the first request so a file
// that cannot be imported costs no document. Node keys are `sentence:var`,
// constants are their own name. A sentence whose graph the parser could not
// read keeps its graph and alignment blocks as text on the sentence, so the
// export writes them back and nothing is lost; its document-level triples
// are read all the same.
/**
 * A file whose sentences or words are not the document's it was to go onto.
 * The import page imports it as a document of its own instead, and says why
 * in this error's message.
 */
export class WordsDiffer extends Error {
  constructor(message) {
    super(message);
    this.name = 'WordsDiffer';
  }
}

export function planImport(parsedSentences, warnings = [], { existing = null } = {}) {
  const shown = shownNumbers(parsedSentences);
  const byFile = fileNumbersItsSentences(parsedSentences);
  if (existing) {
    if (existing.sentences.length !== parsedSentences.length) {
      throw new WordsDiffer(
        t('The file has {file} sentences and the document {doc}.', {
          file: parsedSentences.length,
          doc: existing.sentences.length,
        }),
      );
    }
    parsedSentences.forEach((ps, i) => {
      // Word by word, as the export writes them: joined, the words of a
      // document with a merged word ("in order") matched a file that split
      // it, and every anchor after it landed one word late.
      // In NFC, as the file is read: a document whose text has combining
      // accents still holds the file's words.
      const have = existing.sentences[i].words.map((w) => nfc(wordForFile(w)));
      if (have.length !== ps.words.length || have.some((w, k) => w !== ps.words[k])) {
        throw new WordsDiffer(
          t('Sentence {n} differs: the file has "{file}", the document "{doc}".', {
            n: shown(i + 1),
            file: ps.words.join(' '),
            doc: have.join(' '),
          }),
        );
      }
    });
  }
  let offset = 0;
  const bodyLines = [];
  const sentences = [];
  const pieces = [];
  const nodes = [];
  const nodeIndex = new Map();
  const edges = [];
  const triples = [];
  const tripleBySig = new Map();
  const varToKey = new Map();
  const pendingTriples = [];

  // `home` is the sentence an UNALIGNED node belongs to, by number: its
  // anchor is a point, so it records its sentence's token once that exists
  // (see umrReconcile.js). `words` are the words an aligned node records
  // (planWordSplits), as positions among all the sentences' words in text
  // order, which is the order the import makes them in.
  const addNode = (
    key,
    concept,
    meta,
    pieceIndexes,
    existingId = null,
    home = null,
    words = [],
  ) => {
    nodeIndex.set(key, nodes.length);
    nodes.push({ key, concept, meta, pieceIndexes, existingId, home, words });
  };
  let wordCount = 0;
  // Constants the document already has, and the triples it already holds
  // (by the variables' names), when attaching.
  const existingConstants = new Map((existing?.constants || []).map((c) => [c.var, c.id]));
  const existingTriples = new Set(
    (existing?.sentences || []).flatMap((s) =>
      s.triples.map((tr) => {
        const name = (id) => existing.nodesById.get(id)?.var;
        return `${name(tr.source)} ${tr.rel} ${name(tr.target)}`;
      }),
    ),
  );
  const addPiece = (begin, end, metadata = null) => {
    pieces.push(metadata ? { begin, end, metadata } : { begin, end });
    return pieces.length - 1;
  };

  // The triples between two constants the document already has, by name,
  // for a sentence's record to list when attaching.
  const existingConstantTriples = new Map();
  (existing?.constants || []).forEach((c) =>
    c.docOut.forEach((tr) => {
      const target = existing.nodesById.get(tr.target);
      if (target?.constant) existingConstantTriples.set(`${c.var} ${tr.rel} ${target.var}`, tr.id);
    }),
  );

  parsedSentences.forEach((ps, i) => {
    const index = i + 1;
    const line = ps.words.join(' ');
    let begin = offset;
    let end;
    const words = [];
    if (existing) {
      const have = existing.sentences[i];
      begin = have.begin;
      end = have.end;
      have.words.forEach((w) =>
        words.push({ index: w.index, begin: w.begin, end: w.end, at: wordCount++, id: w.id }),
      );
    } else {
      let cursor = begin;
      ps.words.forEach((w, wi) => {
        const len = cpLength(w);
        words.push({ index: wi + 1, begin: cursor, end: cursor + len, at: wordCount++ });
        cursor += len + 1;
      });
      // The sentence takes the newline after it, so the layer tiles the text.
      end = begin + cpLength(line) + 1;
      bodyLines.push(line);
      offset = end;
    }
    // A Sentence line is the sentence's text (parseUmrFile), which the
    // export writes back from the text, so it is not also kept as a line.
    const meta = {
      snt: ps.snt ?? index,
      // The document goes by the file's numbers (sentenceGraph.js
      // `numberedByFile`), its export writing them back as they are.
      ...(byFile ? { numbering: 'file' } : {}),
      ilg: (ps.ilg || []).filter((l) => !['index', 'words', 'sentence'].includes(l.key)),
      meta: ps.meta || [],
    };
    // The file's text where the body is only its words joined. Onto an
    // existing document the body is the text, and a copy stored beside it
    // would go stale at the next edit in IGT. In a new document it is read
    // only while the words are still these (sentenceGraph.js `recordFields`).
    const sentenceText = (ps.sentenceText || '').trim();
    if (!existing && sentenceText && sentenceText !== line) {
      meta.text = sentenceText;
      meta.textWords = wordsLine(ps.words);
    }
    // `triples`: the triples between two constants this sentence's block
    // writes, as indexes into the plan's triples or, attaching, the ids of
    // ones the document has. The import lists them in the sentence's record.
    sentences.push({ index, begin, end, words, meta, triples: [] });

    // Any graph with a parse error is kept as text, a graph whose root could
    // not be found too: `((s2d / ...` lost the whole sentence.
    const readable = ps.graph?.root && !ps.graph.errors?.length;
    if (ps.graph?.errors?.length) {
      meta.rawGraph = ps.raw?.graph || '';
      meta.rawAlignment = ps.raw?.alignment || '';
      warnings.push(
        t('Sentence {n}: unreadable graph, stored as text ({error}).', {
          n: shown(index),
          error: ps.graph.errors[0].message,
        }),
      );
    }
    if (readable) {
      ps.graph.nodes.forEach((node, v) => {
        // The export names each sentence's document-level block `s<n>s0`,
        // and the editors refuse a node of that name (UmrDocument), so a
        // file's node of that name can clash with a block the export writes.
        const docGraphOf = /^s([0-9]+)s0$/.exec(v)?.[1];
        if (docGraphOf) {
          warnings.push(
            t('Sentence {n}: {v} names the document graph of sentence {other}. Rename the node.', {
              n: shown(index),
              v,
              other: Number(docGraphOf),
            }),
          );
        }
        const ranges = ps.alignment?.get(v) || [];
        const pieceIndexes = [];
        const aligned = [];
        ranges.forEach(([a, b]) => {
          const first = words[a - 1];
          const last = words[b - 1];
          if (!first || !last) {
            warnings.push(
              t('Sentence {n}: {v} aligns to words {a}-{b}, outside the sentence.', {
                n: shown(index),
                v,
                a,
                b,
              }),
            );
            return;
          }
          // A range written backwards made a token that ends before it
          // begins, and the whole import failed on it.
          if (a > b) {
            warnings.push(
              t('Sentence {n}: {v} aligns to words {a}-{b}, a range backwards.', {
                n: shown(index),
                v,
                a,
                b,
              }),
            );
            return;
          }
          pieceIndexes.push(addPiece(first.begin, last.end));
          words.slice(a - 1, b).forEach((w) => aligned.includes(w.at) || aligned.push(w.at));
        });
        // A node the file aligns to no word stands over its whole sentence,
        // which is what keeps it alive through an edit to the text around it
        // (UmrDocument.piecesFor). Its record is what says it is unaligned.
        // An aligned one gets its hold (sentenceGraph.js `holdFor`), which keeps
        // it when another app deletes its words' text.
        const unaligned = !pieceIndexes.length;
        if (unaligned) pieceIndexes.push(addPiece(begin, end));
        else {
          const hold = holdFor(
            pieceIndexes.map((k) => pieces[k]),
            { end },
          );
          pieceIndexes.push(addPiece(hold.begin, hold.end, hold.metadata));
        }
        const attrs = [];
        node.children.forEach((child, order) => {
          if (child.kind === 'node') {
            edges.push({
              source: `${index}:${v}`,
              target: `${index}:${child.value}`,
              role: child.rel,
              order,
              sentence: index,
            });
          } else {
            attrs.push({ rel: child.rel, value: child.value, order });
          }
        });
        const key = `${index}:${v}`;
        varToKey.set(v, key);
        const meta = { var: v, attrs };
        // The file's root is data: a graph with a cycle no :quote explains
        // has no root by derivation, and the file says which node it is.
        if (v === ps.graph.root) meta.root = true;
        addNode(key, node.concept, meta, pieceIndexes, null, unaligned ? index : null, aligned);
      });
      // An alignment line for a variable the graph does not have aligns
      // nothing and is not kept, so the report says so (H19-3). A `0-0` line
      // aligns nothing in any case, and is not named (REV-HFU-6).
      for (const [v, ranges] of ps.alignment || []) {
        const real = (ranges || []).some(([a, b]) => a !== 0 || b !== 0);
        if (real && !ps.graph.nodes.has(v)) {
          warnings.push(
            t('Sentence {n}: the alignment of {v} dropped, no node {v}.', { n: shown(index), v }),
          );
        }
      }
    }

    if (ps.docGraph) pendingTriples.push({ index, dg: ps.docGraph });
  });

  // Document-level triples, resolved once every sentence's nodes are known:
  // a file may name a node of a later sentence, and the export writes the
  // triple where the later of its two nodes lives.
  //
  // One naming a node of a graph kept as text (it could not be read) has
  // nothing to point at yet. It is HELD, by name, on the sentence whose block
  // wrote it (`held` on its token), written back in that block on export,
  // and made a real relation when the graph is mended in Text mode (the
  // owner's ruling). It was dropped with "no node s37e", which the kept
  // graph did define. The variables a kept graph defines, by sentence:
  const keptVars = new Map();
  sentences.forEach((s) => {
    const raw = s.meta.rawGraph;
    if (typeof raw !== 'string') return;
    for (const m of raw.matchAll(KEPT_VARIABLE)) {
      if (!keptVars.has(m[1])) keptVars.set(m[1], s.index);
    }
  });
  // Per block sentence: how many it holds, and for which kept sentences.
  const heldBy = new Map();
  pendingTriples.forEach(({ index, dg }) => {
    const resolve = (name) => {
      if (DOC_CONSTANTS.includes(name)) {
        if (!nodeIndex.has(name)) {
          const had = existingConstants.get(name);
          if (had) addNode(name, name, { var: name, constant: true }, [], had);
          else addNode(name, name, { var: name, constant: true }, [addPiece(0, 0)]);
        }
        return name;
      }
      // Two sentences of an invalid file may name one variable: the block's
      // own sentence comes first.
      const own = `${index}:${name}`;
      return nodeIndex.has(own) ? own : varToKey.get(name) || null;
    };
    ['temporal', 'modal', 'coref'].forEach((group) => {
      (dg[group] || []).forEach(([a, rel, b]) => {
        const source = resolve(a);
        const target = resolve(b);
        if (!source || !target) {
          const missing = [...new Set([source ? null : a, target ? null : b])].filter(Boolean);
          if (missing.every((v) => keptVars.has(nfc(v)) || keptVars.has(v))) {
            const meta = sentences[index - 1].meta;
            (meta.held ||= []).push({ source: a, rel, target: b, group });
            const note = heldBy.get(index) || { count: 0, kept: new Set() };
            note.count += 1;
            missing.forEach((v) => note.kept.add(keptVars.get(nfc(v)) ?? keptVars.get(v)));
            heldBy.set(index, note);
            return;
          }
          warnings.push(
            missing.length === 1
              ? t('Sentence {n}: ({a} {rel} {b}) dropped, no node {v}.', {
                  n: shown(index),
                  a,
                  rel,
                  b,
                  v: missing[0],
                })
              : t('Sentence {n}: ({a} {rel} {b}) dropped, no node {v} or {w}.', {
                  n: shown(index),
                  a,
                  rel,
                  b,
                  v: missing[0],
                  w: missing[1],
                }),
          );
          return;
        }
        const sig = `${source} ${rel} ${target}`;
        // The same triple in several sentences is one relation. One between
        // two constants is listed in the record of every sentence that
        // writes it.
        const constantOnly = DOC_CONSTANTS.includes(a) && DOC_CONSTANTS.includes(b);
        const list = sentences[index - 1].triples;
        const listed = (ref) => {
          if (constantOnly && !list.includes(ref)) list.push(ref);
        };
        if (existingTriples.has(`${a} ${rel} ${b}`)) {
          const had = existingConstantTriples.get(`${a} ${rel} ${b}`);
          if (had) listed(had);
          return;
        }
        if (tripleBySig.has(sig)) {
          listed(tripleBySig.get(sig));
          return;
        }
        tripleBySig.set(sig, triples.length);
        listed(triples.length);
        triples.push({ source, target, rel, meta: { group } });
      });
    });
  });

  // Attaching, a sentence's record is replaced by what the file says of it,
  // and a triple between two constants is shown only where a record lists it.
  // One the record lists and the file leaves out stays listed: the document
  // has it, and dropping it from the list would leave it stored and shown
  // nowhere, exports included. One the file lists in another sentence has
  // been moved there, and is listed only where the file puts it.
  if (existing) {
    const fileLists = new Set(sentences.flatMap((s) => s.triples));
    const live = new Set([...existingConstantTriples.values()].filter((id) => !fileLists.has(id)));
    (existing.records || []).forEach(({ sentence, own, record }) => {
      const list = own ? sentences[sentence - 1]?.triples : null;
      if (!list || !Array.isArray(record?.triples)) return;
      record.triples.forEach((id) => {
        if (live.has(id) && !list.includes(id)) list.push(id);
      });
    });
  }

  heldBy.forEach(({ count: n, kept }, index) => {
    const which = [...kept].sort((x, y) => x - y);
    warnings.push(
      t(
        'Sentence {n}: {held, plural, one {# document-level relation is} other {# document-level relations are}} held until {k, plural, one {sentence {list} is} other {sentences {list} are}} mended.',
        { n: shown(index), held: n, k: which.length, list: listOf(which.map(shown)) },
      ),
    );
  });

  // An edge to a node the sentence never defined (a reference the parser
  // could not resolve) has nowhere to land.
  const kept = edges.filter((e) => {
    const ok = nodeIndex.has(e.source) && nodeIndex.has(e.target);
    if (!ok) {
      warnings.push(
        `Sentence ${shown(e.sentence)}: ${e.role} to ${e.target.split(':')[1]} dropped, no such node.`,
      );
    }
    return ok;
  });

  // A graph kept as text is not "no graph": it has its own line above.
  const empty = parsedSentences.filter((ps) => !ps.graph?.root && !ps.graph?.errors?.length).length;
  if (empty) {
    warnings.push(
      t('{n, plural, one {# sentence has} other {# sentences have}} no graph.', { n: empty }),
    );
  }

  return {
    body: bodyLines.join('\n') + '\n',
    sentences,
    pieces,
    nodes,
    nodeIndex,
    edges: kept.map(({ source, target, role, order }) => ({ source, target, role, order })),
    triples,
  };
}
