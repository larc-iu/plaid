// A UMR document: the lifecycle is plaid-ui's DocumentModel, what the layers
// mean is here. Reads through `graph` (sentenceGraph.js), and every edit is
// one audited operation that shows at once, creates included (see the
// mutations section).
//
// By their real paths rather than through `@ui`: the node suite has no alias.
import {
  applyMetadataOps,
  createdId,
  createdIds,
  MAX_BATCH_OPS,
  metadataOps,
  provState,
  PROV_STATES,
} from '@larc-iu/plaid-client';
import { DocumentModel } from '../../../plaid-ui/src/domain/DocumentModel.js';
import { pendingId, settledId } from '../../../plaid-ui/src/domain/pendingIds.js';
import { isUnknownOutcome } from '../../../plaid-ui/src/lib/errors.js';
import { countOf } from '../../../plaid-ui/src/lib/plural.js';
import { applyTokenDelete } from '../../../plaid-ui/src/domain/annotationLoss.js';
import { readProjectVocabularies } from '../../../plaid-ui/src/domain/interlinear.js';
import { buildLexicon, vocabLinksByToken } from './vocabLexicon.js';
import { getUmrLayerInfo, UMR_NAMESPACE, readIlgConfig } from '../utils/umrLayerUtils.js';
import { resolveIlg, ilgLinesFor, ilgInputs } from './ilg.js';
import {
  buildDocumentGraph,
  toUmrSentences,
  sentencePenman,
  nextVariable,
  crossSentenceEdges,
  unreachedByRoot,
  relationsLeftOut,
  groupOf,
  variablesSharedInSentence,
  graphKeeper,
  keptVariables,
  KEPT_VARIABLE,
  wordsUnder,
  holdFor,
} from './sentenceGraph.js';
import { CYCLE_ROLES, DOC_CONSTANTS } from './format/inventory.js';
import { editScopes, resendableBySentence } from './umrRebase.js';
import {
  describeUmrReconcile,
  planRecordExtents,
  planRenumber,
  planUnalignedHeal,
  planWordSplits,
  unalignedStretch,
} from './umrReconcile.js';
import {
  serializeUmrFile,
  readAlignment,
  umrFileProblems,
  UnwritableUmrError,
} from './format/umrFile.js';
import {
  conceptProblem,
  cycleEdges,
  relationProblem as relationFormProblem,
  attrValueProblem as valueFormProblem,
  nfc,
  parsePenman,
} from './format/penman.js';
import {
  validateDocument,
  nodeUnderAttributeProblem,
  unknownRelationProblem,
  unknownDocRelationProblem,
  valueGrammarProblem,
} from './format/validate.js';
import { listOf, msg, t } from '../../../plaid-ui/src/lib/i18n.js';

// A write's label is the English message, marked msg(): DocumentModel shows
// its translation and names the audit operation after the English. The
// operation a write names itself (the third argument of `_queueWrite`) is an
// audit label, sent to the server, and stays English.

// A new name's letters are a to z: the official validator's document-level
// check reads variables as ASCII (validate.py:406), so `s4pé` exports a file
// it refuses. A file may still hold such a name (penman.js reads it), and
// validate.js warns about it.
const VARIABLE = /^s[0-9]+[a-z]+[0-9]*$/;
// What the export calls a sentence's document-level block.
const DOC_GRAPH_VARIABLE = /^s[0-9]+s0$/;

const umrOf = (entity) => entity?.metadata?.[UMR_NAMESPACE] || {};

// What stands when a Text mode apply sent in several requests failed after
// the first landed: `stage` is the request that failed ('changes' when it was
// one of the first's own requests), and `counts` what the apply does, as
// `{ deletions, changes, nodes, edges }` (new nodes and new edges).
// Each side is a list of counted phrases, each its own message.
const partlyApplied = (stage, { deletions, changes, nodes, edges }) => {
  const list = (parts) => listOf(parts.filter(Boolean));
  const altered =
    list([
      deletions && t('{n, plural, one {# deletion} other {# deletions}}', { n: deletions }),
      changes && t('{n, plural, one {# change} other {# changes}}', { n: changes }),
    ]) || t('changes');
  const newNodes = nodes
    ? t('{n, plural, one {# new node} other {# new nodes}}', { n: nodes })
    : null;
  const newEdges = edges
    ? t('{n, plural, one {# new edge} other {# new edges}}', { n: edges })
    : null;
  const [saved, missing] =
    stage === 'changes'
      ? [t('some of the {changes}', { changes: altered }), [t('the others'), newNodes, newEdges]]
      : stage === 'nodes'
        ? [altered, [newNodes, newEdges]]
        : [list([altered, newNodes]), [newEdges]];
  return t('Partly applied. Saved: {saved}. Not saved: {missing}.', {
    saved,
    missing: list(missing),
  });
};

/**
 * The project's vocabularies as the lexicon buildLexicon makes, with the
 * vocabulary of each entry (`lexicon.vocabOf`), as `{ lexicon }`. A
 * vocabulary that cannot be read is left out. Null when the project does not
 * say which vocabularies it has.
 */
export async function readEntryLexicon(client, project) {
  const read = await readProjectVocabularies(client, project);
  if (!read) return null;
  const lexicon = buildLexicon(read);
  // The vocabulary each entry is in, which a node picked from it records
  // (`entryVocab`).
  lexicon.vocabOf = new Map(read.flatMap((v) => (v.items || []).map((it) => [it.id, v.id])));
  return { lexicon };
}

// The metadata a node records of the vocabulary entry it was picked from:
// the entry, and the vocabulary it is in when the lexicon knows. No entry
// takes back both.
const entryRecord = (entry, lexicon) => ({
  entry: entry ?? undefined,
  entryVocab: (entry && lexicon?.vocabOf?.get(entry)) || undefined,
});

/**
 * What changed in the entry a node was picked from, or null: the entry's
 * current concept (its roleset, else its headword) when that is no longer
 * the node's. A node that names no entry, or an entry the lexicon does not
 * hold, has nothing to compare.
 */
function entryChangeOf(node, lexicon) {
  const id = node?.metadata?.[UMR_NAMESPACE]?.entry;
  const entry = id && lexicon ? lexicon.byId.get(id) : null;
  if (!entry || node.constant || entry.concept === node.concept) return null;
  return { entryId: id, form: entry.form, from: node.concept, to: entry.concept };
}

// The warning an entry change is reported with: "s2v was picked from ver,
// now ver-02." An entry renamed to its own new concept (kitap to kitab) is
// named by the concept the node took from it.
const entryChangeMessage = (v, { form, from, to }) =>
  t('{v} was picked from {form}, now {to}.', { v, form: form === to ? from : form, to });

// Every string the model takes is in NFC, as the format requires of the file
// (penman.js `nfc`): a concept, variable, relation or value typed with a
// combining accent is stored as the one character, so it compares equal to
// the same text typed precomposed and exports as the file must hold it. Text
// mode's PENMAN is normalized where it is parsed.
const nfcAttrs = (attrs) =>
  (attrs || []).map((a) => ({ ...a, rel: nfc(a.rel), value: nfc(a.value) }));

// The metadata ops that write each key of `changes` into the `umr`
// namespace, an undefined value deleting its key. The namespace's other keys
// stay as they are.
const umrOps = (changes) =>
  Object.entries(changes).map(([k, v]) =>
    v === undefined
      ? { op: 'delete', path: [UMR_NAMESPACE, k] }
      : { op: 'set', path: [UMR_NAMESPACE, k], value: v },
  );

// Findings the Validation tab reports and a sentence's own badge does not.
// See problemsBySentence.
const QUIET_ON_CANVAS = new Set(['unaligned-token']);

export class UmrDocument extends DocumentModel {
  constructor({
    raw,
    client = null,
    projectId = null,
    project = null,
    user = null,
    asOf = null,
    lexicon = null,
  }) {
    super({ raw, client, projectId, project, user, asOf });
    // The project's vocabularies (readEntryLexicon), once read: what the
    // entry check compares a node picked from an entry with.
    this._lexicon = lexicon;
    this._lexiconRead = null;
    // What the last version read of each sentence, its graph, file sentence
    // and findings and its problems, kept so the next version works out
    // again only what an edit changed and hands back the rest as it was.
    this._keeper = graphKeeper();
    this._keptFindings = new WeakMap();
    this._lastProblems = null;
    // The sentences each edit waiting to be sent writes (`_resendable`).
    this._editScopes = new WeakMap();
  }

  _own() {
    return { lexicon: this._lexicon };
  }

  // ----- the vocabulary the nodes were picked from -----

  /** The project's vocabularies as a lexicon, or null until read. */
  get lexicon() {
    return this._lexicon;
  }

  /**
   * Take a lexicon read elsewhere: the entry checks are read again, and the
   * graph, whose linked morphemes go by their entries' types.
   */
  setLexicon(lexicon) {
    if (this._lexicon === lexicon) return;
    this._lexicon = lexicon;
    this._invalidate();
    this._emit();
  }

  /**
   * Read the project's vocabularies, once per document, and take them as
   * the lexicon. Resolves to readEntryLexicon's answer, or null.
   */
  loadLexicon() {
    if (!this._lexiconRead) {
      this._lexiconRead = readEntryLexicon(this._client, this._project).then((read) => {
        if (read) this.setLexicon(read.lexicon);
        return read;
      });
    }
    return this._lexiconRead;
  }

  /** What changed in the entry the node was picked from (entryChangeOf). */
  entryChange(nodeId) {
    return entryChangeOf(this.node(nodeId), this._lexicon);
  }

  // The nodes `takeEntryValue` changes: the node alone, or every node of
  // the document picked from the same entry and not reading its value.
  _entryTargets(nodeId, everywhere) {
    const change = this.entryChange(nodeId);
    if (!change) return [];
    if (!everywhere) return [this.node(nodeId)];
    return [...this.graph.nodesById.values()].filter(
      (n) =>
        n.sentence != null &&
        umrOf(n).entry === change.entryId &&
        entryChangeOf(n, this._lexicon) !== null,
    );
  }

  /**
   * How many nodes of the document take the entry's new value with
   * `takeEntryValue(nodeId, { everywhere: true })`: 0 when the node's entry
   * has not changed.
   */
  entryChangeCount(nodeId) {
    return this._entryTargets(nodeId, true).length;
  }

  /**
   * The node takes the current concept of the vocabulary entry it was picked
   * from, which changed since (see `entryChange`). With `everywhere`, every
   * node of the document picked from that entry and not reading it does.
   * A person's edit, so it carries the writer's stamp. One operation.
   * Resolves false when there was nothing to take.
   */
  takeEntryValue(nodeId, { everywhere = false } = {}) {
    const change = this.entryChange(nodeId);
    const targets = this._entryTargets(nodeId, everywhere);
    if (!change || !targets.length) return Promise.resolve(false);
    const concept = nfc(change.to);
    const under = targets.map((n) => this._newlyUnderProblem(n, concept)).find(Boolean);
    if (this._refused(conceptProblem(concept), under)) return Promise.resolve(false);
    const label = msg('Failed to change the concept');
    if (!this._canWrite(label)) return Promise.resolve(false);
    const writes = targets.map((n) => ({
      id: n.id,
      value: concept,
      ops: this._valueEditStampOps(n.metadata, n.concept !== concept),
    }));
    this._showValues(writes);
    const who = targets.length === 1 ? targets[0].var : `${targets.length} nodes`;
    return this._queueWrite(
      label,
      () =>
        this._client.batched(async (b) => {
          writes.forEach(({ id, ops }) => this._sendValue(b, 'span', settledId(id), concept, ops));
        }),
      `Take ${concept} from the entry ${change.form} for ${who}`,
    );
  }

  // The entry check, over every node: a warning where the entry a node was
  // picked from now reads something else.
  _entryProblems() {
    const lexicon = this._lexicon;
    if (!lexicon) return [];
    const out = [];
    this.graph.nodesById.forEach((node) => {
      if (node.sentence == null) return;
      const change = entryChangeOf(node, lexicon);
      if (!change) return;
      out.push({
        level: 'warning',
        code: 'entry-changed',
        sentence: node.sentence,
        var: node.var,
        message: entryChangeMessage(node.var, change),
      });
    });
    return out;
  }

  // ----- who is writing (provenance) -----
  // `contributorId` and `writer` are DocumentModel's. Every mutation below
  // reads the writer's policy: a create carries `createStamp`, an edit of a
  // value merges `valueEditStamp`, any other edit `editStamp`.
  //
  // It matters most in this app, where the Draft button writes whole
  // sentences a person then corrects node by node: without the stamp a
  // corrected graph still reads as machine output to the query language and
  // to the review sweep, and the canvas goes on tinting it.

  // The metadata ops that carry the writer's edit stamp onto a node, edge or
  // relation holding `metadata`, empty when the edit leaves who made it as it
  // was. An edit sends them beside its own changes and applies the same ops
  // to the row it shows, so the two cannot disagree.
  _editStampOps(metadata) {
    return metadataOps(this.writer.editStamp(metadata));
  }

  // The same for an edit of the VALUE (a concept, a role, a relation). When
  // it `changes` the value, a verifier's makes the item theirs, every
  // provenance key gone, and a contributor's drops the producer's provProb,
  // the probability of the value replaced (the writer's valueEditStamp).
  _valueEditStampOps(metadata, changes = true) {
    return metadataOps(this.writer.valueEditStamp(metadata, { changes }));
  }

  get layerInfo() {
    return this._derived('layerInfo', () => getUmrLayerInfo(this._raw));
  }

  // The vocabulary entries the document's words and morphemes are linked
  // to, by token id. The concept picker offers them first.
  get vocabLinks() {
    return this._derived('vocabLinks', () => vocabLinksByToken(this.layerInfo));
  }

  get body() {
    return this.layerInfo.textLayer?.text?.body ?? '';
  }

  // The whole document as graphs: sentences with words, nodes, edges and
  // triples, plus the constants. Cached per data version. A sentence an edit
  // left as it was is its object from the version before, read no further,
  // so the canvas's memoized blocks skip it (buildDocumentGraph's `keep`).
  get graph() {
    return this._derived('graph', () => {
      const info = this.layerInfo;
      const mapping = resolveIlg(readIlgConfig(this._project));
      return buildDocumentGraph(info, {
        ilg: (s) => ilgLinesFor(s, info, mapping),
        ilgKey: ilgInputs(info, mapping),
        entryTypes: this._lexicon?.entryTypes ?? null,
        keep: this._keeper,
      });
    });
  }

  get sentences() {
    return this.graph.sentences;
  }

  // The document in the .umr file format. Throws UnwritableUmrError when
  // `exportProblems` lists anything.
  toUmr() {
    return this._derived('umr', () => {
      const problems = this.exportProblems;
      if (problems.length) throw new UnwritableUmrError(problems);
      return serializeUmrFile({ sentences: toUmrSentences(this.graph) });
    });
  }

  // Each stored value the .umr file cannot hold as it is, by sentence and
  // variable: a concept with a space, a relation or value with a bracket or a
  // line break. Only the API and older writers store such a value, since every
  // editor path refuses it. The export refuses the document while any is left.
  //
  // And a variable two nodes of one sentence share, which the file would
  // write as one re-entrant node. (Two sentences sharing one read back as
  // they were, and a released corpus has them.)
  get exportProblems() {
    return this._derived('exportProblems', () => [
      ...umrFileProblems(toUmrSentences(this.graph)),
      // Named as the file's own problems are, by the number the sentence
      // goes by (`umrFileProblems` reads its `snt`).
      ...variablesSharedInSentence(this.graph).map(({ sentence, var: v, message }) => ({
        sentence: this.sentence(sentence)?.number ?? sentence,
        var: v,
        message,
      })),
    ]);
  }

  // The parts of each sentence no root reaches, which the export leaves out
  // (`unreachedByRoot`), each by the number its sentence goes by.
  get leftOutOfExport() {
    return this._derived('leftOutOfExport', () =>
      [...unreachedByRoot(this.graph), ...relationsLeftOut(this.graph)].map((p) => ({
        ...p,
        sentence: this.sentence(p.sentence)?.number ?? p.sentence,
      })),
    );
  }

  // What the official checks find, over the same sentences the export writes,
  // and the edges the export has to leave out.
  get problems() {
    return this._derived('problems', () => [
      // A sentence's findings are kept while its file sentence is the same
      // object (toUmrSentences keeps them) and the sentences before it
      // answer its checks as they did.
      ...validateDocument(toUmrSentences(this.graph), { kept: this._keptFindings }),
      ...crossSentenceEdges(this.graph),
      ...unreachedByRoot(this.graph),
      ...variablesSharedInSentence(this.graph),
      ...this._entryProblems(),
    ]);
  }

  // The same, by sentence index, MINUS the checks that are for the Validation
  // tab rather than for the canvas.
  //
  // `unaligned-token` warns about every word with no node on it, which in a
  // normally annotated sentence is every determiner, auxiliary, preposition
  // and case marker: on the walkthrough project it was eight warnings across
  // four sentences, and every warning there was this one. Beside a sentence
  // that reads as noise and buries the count of things to act on. It is a
  // real umrtools/validate.py test, so `problems` keeps it and the Validation
  // tab still answers "what would the official validator say".
  //
  // A sentence's list is the one of the version before when it reads the
  // same, as its sentence object is (see `graph`).
  get problemsBySentence() {
    return this._derived('problemsBySentence', () => {
      const map = new Map();
      this.problems.forEach((p) => {
        if (QUIET_ON_CANVAS.has(p.code)) return;
        if (!map.has(p.sentence)) map.set(p.sentence, []);
        map.get(p.sentence).push(p);
      });
      // Most findings are the very objects of the version before (see
      // `problems`), so a list is compared by its items first.
      const last = this._lastProblems;
      if (last) {
        map.forEach((list, sentence) => {
          const old = last.get(sentence);
          if (
            old &&
            ((old.length === list.length && old.every((p, i) => p === list[i])) ||
              JSON.stringify(old) === JSON.stringify(list))
          ) {
            map.set(sentence, old);
          }
        });
      }
      this._lastProblems = map;
      return map;
    });
  }

  _patchContext(next) {
    return [getUmrLayerInfo(next)];
  }

  // An edit refused because the document moved on goes again by itself
  // unless what changed meanwhile is in a sentence it writes (Luke's ruling,
  // 2026-10-03, umrRebase.js). An edit that writes no sentence's rows gets
  // plaid-ui's rule by layer. What an edit writes is read once, from the
  // document it was made on and the one it made, and where it stands is
  // read again on each check (a join or split may have moved it).
  _resendable(unsent, footprint, now) {
    if (!this._editScopes.has(unsent)) {
      const made = unsent.made;
      const base = unsent.origin ?? unsent.base;
      this._editScopes.set(unsent, made && base ? editScopes(base, made) : null);
    }
    const edit = this._editScopes.get(unsent);
    if (!edit) return super._resendable(unsent, footprint, now);
    return resendableBySentence(footprint, edit, unsent.base, now);
  }

  // ----- reconcile on open -----

  // What another app's edit left in the document (umrReconcile.js), put
  // right in ONE batch, so the audit entry names one repair. History keeps
  // what was removed.
  //
  // - A node aligned to no word: a node whose sentence token is gone is bound
  //   to the sentence it stands in, an anchor that no longer covers its
  //   sentence is put back over it, and a node left outside every sentence
  //   goes.
  // - A node whose words were deleted (in IGT) becomes an ordinary unaligned
  //   node, named in the entry.
  // - A variable whose sentence number no longer matches its sentence (IGT
  //   added or removed a sentence before it) is renumbered.
  // - A sentence's record (its file number, gloss and metadata lines, held
  //   relations) left on new text IGT split off before it moves to it, and
  //   one left over part of its sentence is put back over its share.
  // - A node over a word IGT split in two is put on one half.
  // - A node read apart from another of its sentence under the same name
  //   (an older writer or the API left the two) stores the name it is read by.
  //
  // A node picked from a vocabulary entry that is gone keeps its link (see
  // below).
  //
  // NOT stamped, deliberately: a repair that runs on open decides nothing
  // and vouches for nothing, so it leaves provenance exactly as it found it
  // (the same rule igt's morpheme heal follows).
  async _reconcile() {
    // A service holding the document's lock is part way through rewriting
    // it, and every write here would be refused (423). The document is
    // repaired the next time it is opened.
    if (await this._lockedByAService()) return { findings: [], deferred: true };
    const ruled = { findings: [] };
    const graph = this.graph;
    const { remove, rebind, resize, unanchor } = planUnalignedHeal(graph, UMR_NAMESPACE);
    const removed = new Set(remove);
    // A graph kept as text still names its variables, and a renumbered node
    // must not take one of them.
    const keptNames = keptVariables(graph);
    const renumber = planRenumber(graph, removed, keptNames);
    const recordMoves = planRecordExtents(graph);
    const wordSplits = planWordSplits(graph, UMR_NAMESPACE).filter((w) => !removed.has(w.nodeId));
    // A node the reader reads apart from another of its sentence under the
    // same name (sentenceGraph.js `readApart`) stores the name it is read by.
    const apart = [...graph.nodesById.values()].filter(
      (n) => n.storedVar && n.var !== n.storedVar && !removed.has(n.id),
    );
    // A node picked from a vocabulary entry that is gone keeps its link: the
    // vocabularies this page read may be older than the link, and every
    // reader reads a link to an entry it lacks as none.
    const nothing =
      !remove.length &&
      !rebind.length &&
      !resize.length &&
      !unanchor.length &&
      !renumber.length &&
      !recordMoves.length &&
      !wordSplits.length &&
      !apart.length;
    if (nothing) return ruled;
    const unanchored = new Set(unanchor.map((u) => u.nodeId));
    // A node that lost its word is named as it is called from now on.
    const renamed = new Map(renumber.map((r) => [r.nodeId, r.to]));
    const tally = {
      ...ruled,
      removed: remove.length,
      rebound: rebind.length,
      resized: resize.filter((r) => !unanchored.has(r.nodeId)).length,
      unanchored: unanchor.map((u) => renamed.get(u.nodeId) ?? u.var),
      renumbered: renumber.length,
      readApart: apart.filter((n) => !renamed.has(n.id)).length,
      recordsMoved: recordMoves.filter((r) => r.moved).length,
      recordsFitted: recordMoves.filter((r) => !r.moved).length,
      wordSplits: new Set(wordSplits.map((w) => w.nodeId)).size,
    };
    // The History entry takes its label from the first write, so the label
    // goes on before any: past 1000 operations the batch is several requests,
    // and a lock taken between them would otherwise leave the part already
    // written under the generic label reconcileOnOpen opened with. Only the
    // group reconcileOnOpen opened: an outer operation keeps its own label.
    const group = this._client.operationGroup;
    if (group?.depth === 1) group.message = describeUmrReconcile(tally);
    try {
      const tokenIds = remove.flatMap((id) => this.node(id).tokenIds);
      // Every metadata change of one node in one patch.
      const metaOf = new Map();
      const change = (id, changes) => metaOf.set(id, { ...metaOf.get(id), ...changes });
      rebind.forEach(({ nodeId, sentenceTokenId }) =>
        change(nodeId, { sentence: sentenceTokenId }),
      );
      // Unaligned, it records its sentence and no words.
      unanchor.forEach(({ nodeId, sentenceTokenId }) =>
        change(nodeId, {
          sentence: sentenceTokenId,
          ...(umrOf(this.node(nodeId)).words ? { words: undefined } : {}),
        }),
      );
      apart.forEach((n) => change(n.id, { var: n.var }));
      renumber.forEach(({ nodeId, to }) => change(nodeId, { var: to }));
      // A node put on one half of its word records that half from then on.
      wordSplits.forEach(({ nodeId, words }) => change(nodeId, { words }));
      const heldRenamed = this._heldRenamed(renumber, keptNames);
      await this._repairBatched(async (b) => {
        if (tokenIds.length) b.tokens.bulkDelete(tokenIds);
        recordMoves.forEach(({ id, begin, end }) => b.tokens.update(id, begin, end));
        wordSplits.forEach(({ pieceId, begin, end }) => b.tokens.update(pieceId, begin, end));
        heldRenamed.forEach(([id, held]) => b.tokens.patchMetadata(id, umrOps({ held })));
        metaOf.forEach((changes, nodeId) => b.spans.patchMetadata(nodeId, umrOps(changes)));
        resize.forEach(({ nodeId, pieceId, begin, end, extra }) => {
          b.tokens.update(pieceId, begin, end);
          if (extra) {
            // Its hold stays: it is what keeps the node if its text goes.
            b.spans.setTokens(nodeId, [pieceId, ...this.node(nodeId).holdIds]);
            b.tokens.bulkDelete(extra);
          }
        });
      });
    } catch (error) {
      // A service took the lock after the check above. The requests before
      // the refused one may have landed, so the pass counts as interrupted.
      if (error?.status === 423) return { findings: [], deferred: true, interrupted: true };
      return { findings: [], error };
    }
    // Every write has landed: the repair is whole, and only the screen is
    // behind it when the refetch fails.
    try {
      await this._reload();
    } catch (refreshError) {
      return { ...tally, refreshError };
    }
    return tally;
  }

  // Whether someone holds the document's lock, which only a service run or a
  // script takes: the editors never do.
  async _lockedByAService() {
    try {
      const lock = await this._client.documents.checkLock(this.id);
      return !!lock?.userId;
    } catch {
      return false;
    }
  }

  // The held relations (sentenceGraph `held`) that name a renumbered node,
  // with the new names: `[recordId, held]` for each record whose list
  // changes, a record waiting in a joined sentence included. A name two
  // renumbered nodes share is left as it is, and so is a name a node that
  // keeps its own still has, or a graph kept as text defines (`kept`), since
  // the relation may name that one (REV-W2B-OPENS M2). A relation naming
  // what no node has or stores, no kept graph defines and no constant is,
  // names a node that is gone (an edge's subtree, the API's delete), and is
  // dropped before a renumber can give its name to another node (REV-FIX7
  // L1, L2).
  _heldRenamed(renumber, kept = new Set()) {
    const moving = new Set(renumber.map((r) => r.nodeId));
    const stays = new Set(kept);
    const known = new Set([...kept, ...DOC_CONSTANTS]);
    this.graph.nodesById.forEach((n) => {
      [n.var, n.storedVar].forEach((v) => {
        if (!v) return;
        known.add(v);
        if (!moving.has(n.id)) stays.add(v);
      });
    });
    const to = new Map();
    renumber.forEach((r) =>
      to.set(r.from, to.has(r.from) && to.get(r.from) !== r.to ? null : r.to),
    );
    const rename = (name) => (stays.has(name) ? name : to.get(name) || name);
    const out = [];
    (this.graph.records || []).forEach(({ id, record }) => {
      const had = Array.isArray(record.held) ? record.held : [];
      if (!had.length) return;
      const held = had
        .filter((h) => known.has(h.source) && known.has(h.target))
        .map((h) => ({ ...h, source: rename(h.source), target: rename(h.target) }));
      const changed =
        held.length !== had.length ||
        held.some((h, i) => h.source !== had[i].source || h.target !== had[i].target);
      if (changed) out.push([id, held]);
    });
    return out;
  }

  describeReconcile(result) {
    return describeUmrReconcile(result);
  }

  // ----- reading helpers -----

  // Ids the canvas hands in may be pending ones the server has since
  // answered for (see the mutations below), so lookups settle them first.
  node(id) {
    return this.graph.nodesById.get(settledId(id)) || null;
  }

  sentence(index) {
    return this.graph.sentences[index - 1] || null;
  }

  edge(id) {
    const settled = settledId(id);
    for (const s of this.graph.sentences) {
      const e = s.edges.find((x) => x.id === settled);
      if (e) return e;
    }
    return null;
  }

  // Every variable in use, so a new one is unique per document: the nodes'
  // and the ones a graph kept as text defines, which a relation held for it
  // waits for. `mending` is a sentence whose own kept graph is being written
  // as nodes under its own names (keptVariables).
  takenVariables(mending = null) {
    const taken = keptVariables(this.graph, mending);
    this.graph.nodesById.forEach((n) => {
      if (n.var) taken.add(n.var);
    });
    return taken;
  }

  // Every name a new node made on the canvas keeps clear of: those in use, and
  // those a held relation uses. A sentence whose graph was kept as text frees
  // that graph's names once it has a node, so the graph can be mended under
  // them, and a new node given one would take up the relations held for it.
  _namesToAvoid() {
    const names = this.takenVariables();
    (this.graph.records || []).forEach(({ record }) => {
      if (!Array.isArray(record.held)) return;
      record.held.forEach((h) => names.add(h.source).add(h.target));
    });
    return names;
  }

  // The anchor pieces for a set of words of one sentence: one piece per run
  // of adjacent words, and the whole sentence for no words. A node aligned to
  // nothing still has to stand somewhere, and standing over its sentence is
  // what keeps it alive: an edit anywhere in the text resizes the anchor
  // instead of destroying it, and the node goes only when its sentence's text
  // does, which is when it should. It stood on a POINT at the sentence's
  // start before, and core deletes a zero-width token a deletion spans, so
  // joining two sentences by deleting across the boundary took the node with
  // it. What says the node is aligned to nothing is its sentence record, not
  // the anchor (sentenceGraph.js). A node aligned to words also gets its hold
  // (`holdFor`), the last piece, which keeps it when another app deletes its
  // words' text.
  piecesFor(sentence, wordIds) {
    const chosen = sentence.words
      .filter((w) => wordIds.includes(w.id))
      .sort((a, b) => a.index - b.index);
    if (!chosen.length) return [{ begin: sentence.begin, end: sentence.end }];
    const pieces = [];
    chosen.forEach((w) => {
      const last = pieces[pieces.length - 1];
      if (last && last.lastIndex === w.index - 1) {
        last.end = w.end;
        last.lastIndex = w.index;
      } else {
        pieces.push({ begin: w.begin, end: w.end, lastIndex: w.index });
      }
    });
    const own = pieces.map(({ begin, end }) => ({ begin, end }));
    return [...own, holdFor(own, sentence)].filter(Boolean);
  }

  // Nodes that only the edge keeps reachable from the sentence's roots: what
  // deleting it as a subtree takes with it. Empty when the target has another
  // way in.
  exclusiveDescendants(edgeId) {
    const edge = this.edge(edgeId);
    if (!edge) return [];
    const target = this.node(edge.target);
    const sentence = this.sentence(target.sentence);
    if (!sentence) return [];
    const inSentence = (id) => this.node(id)?.sentence === sentence.index;
    const reachFrom = (starts, skipEdgeId) => {
      const seen = new Set();
      const stack = [...starts];
      while (stack.length) {
        const n = stack.pop();
        if (seen.has(n.id)) continue;
        seen.add(n.id);
        n.out.forEach((e) => {
          if (e.id !== skipEdgeId && inSentence(e.target)) stack.push(this.node(e.target));
        });
      }
      return seen;
    };
    // Every root stays, the edge's own target included: the edge into a root
    // (the :quote back into a reported-speech root, an edge a sentence split
    // left crossing) takes no node with it.
    const stillReachable = reachFrom(sentence.roots, edgeId);
    const below = reachFrom([target], edgeId);
    return [...below].filter((id) => !stillReachable.has(id)).map((id) => this.node(id));
  }

  // Nodes only `nodeId` keeps reachable from the sentence's roots: what its
  // deletion takes with it, the node itself aside. Computed with the node
  // gone, so a grandchild reachable through two of its children counts.
  orphanedBy(nodeId) {
    const node = this.node(nodeId);
    const sentence = node ? this.sentence(node.sentence) : null;
    if (!sentence) return [];
    const inSentence = (id) => this.node(id)?.sentence === sentence.index;
    const reach = (starts) => {
      const seen = new Set();
      const stack = [...starts];
      while (stack.length) {
        const n = stack.pop();
        if (!n || n.id === nodeId || seen.has(n.id)) continue;
        seen.add(n.id);
        n.out.forEach((e) => {
          if (inSentence(e.target)) stack.push(this.node(e.target));
        });
      }
      return seen;
    };
    const still = reach(sentence.roots.filter((r) => r.id !== nodeId));
    const below = reach(node.out.map((e) => this.node(e.target)));
    return [...below].filter((id) => !still.has(id)).map((id) => this.node(id));
  }

  // Would an edge from `sourceId` to `targetId` close a cycle the format does
  // not allow (one through anything but a cycle role)? True when the target
  // reaches the source, a node's edge to itself included. An edge with a
  // cycle role closes none, to itself either, as Text mode and the official
  // checks read it (cycleEdges, validate.js `dominates`).
  wouldCycle(sourceId, targetId, role) {
    if (CYCLE_ROLES.has(role)) return false;
    const seen = new Set();
    const stack = [this.node(targetId)];
    while (stack.length) {
      const n = stack.pop();
      if (!n || seen.has(n.id)) continue;
      seen.add(n.id);
      if (n.id === sourceId) return true;
      n.out.forEach((e) => {
        if (!CYCLE_ROLES.has(e.role)) stack.push(this.node(e.target));
      });
    }
    return false;
  }

  // The next free position among a node's children: attributes and edges
  // share one order, the file's child order.
  nextOrder(node) {
    const orders = [...node.out.map((e) => e.order), ...node.attrs.map((a) => a.order ?? 0)];
    return Math.max(-1, ...orders) + 1;
  }

  // ----- raw patch helpers -----

  // The four lists of UMR's layers, each read from its layer when it is
  // asked for. In a patch the draft copies a list the first time it is read
  // (rawCopy.js `draftOf`), so an edit of one edge copies the edges alone
  // and leaves the tokens, the spans and the triples the document's own.
  _layers(info) {
    return {
      get tokens() {
        return (info.nodeTokenLayer.tokens ||= []);
      },
      get spans() {
        return (info.conceptLayer.spans ||= []);
      },
      get relations() {
        return (info.relationLayer.relations ||= []);
      },
      get triples() {
        return (info.documentGraphLayer.relations ||= []);
      },
    };
  }

  // Remove nodes by deleting their tokens, which a node's delete sends, and
  // show what the server's cascade takes with them on every layer
  // (annotationLoss.js `applyTokenDelete`).
  _dropSpans(info, spanIds) {
    const gone = new Set(spanIds);
    const tokenIds = this._layers(info)
      .spans.filter((s) => gone.has(s.id))
      .flatMap((s) => s.tokens || []);
    applyTokenDelete(info.textLayer?.tokenLayers || [], tokenIds);
  }

  // ----- mutations -----
  //
  // Every edit shows at once and is sent in its turn (DocumentModel's
  // `_queueWrite`): validate, `_canWrite`, patch, queue the send. What an
  // edit creates goes in under a pending id, which its create sends, so the
  // server makes the row under that id and a create sent again names the
  // same rows. `_settle` puts the server's ids in its place once it answers. A send names every id through
  // `settledId`, since an edit made while an earlier one was still queued can
  // hold that one's pending ids. Ids handed in by the canvas are settled on
  // the way in for the same reason.

  // New anchor tokens for `pieces`, under pending ids.
  _pendingPieces(pieces) {
    return pieces.map((p) => ({
      id: pendingId(),
      begin: p.begin,
      end: p.end,
      ...(p.metadata ? { metadata: p.metadata } : {}),
    }));
  }

  // Queue the creation of `tokens` (from `_pendingPieces`) on batch `b`, so a
  // later write of the same batch stands a node on them by ref. Answers the
  // refs, in the order of `tokens`, and `read(results, ids)`, which records
  // each piece's server id in `ids` from the batch's results.
  _queuePieces(b, tokens) {
    if (!tokens.length) return { refs: [], read: () => {} };
    const info = this.layerInfo;
    b.tokens.bulkCreate(
      tokens.map((t) => ({
        id: t.id,
        tokenLayerId: info.nodeTokenLayer.id,
        text: info.textLayer.text.id,
        begin: t.begin,
        end: t.end,
        ...(t.metadata ? { metadata: t.metadata } : {}),
      })),
    );
    const op = b.ref().$ref;
    return {
      refs: tokens.map((_, k) => b.ref(op, k)),
      read: (results, ids) => {
        const made = createdIds(results[op]);
        tokens.forEach((t, k) => ids.set(t.id, made[k]));
      },
    };
  }

  // Whether `sentence`, as an edit saw it, and its words `wordIds` stand in
  // `fresh` (a later read, see DocumentModel's `recheck`) as they stood: the
  // same sentence at the same place, and each word over the same text. The
  // edit measured the pieces it places from them.
  _sameWords(fresh, sentence, wordIds) {
    const now = fresh.sentence(sentence.index);
    if (
      !now ||
      settledId(now.tokenId) !== settledId(sentence.tokenId) ||
      now.begin !== sentence.begin ||
      now.end !== sentence.end
    ) {
      return false;
    }
    const at = (s, id) => s.words.find((w) => settledId(w.id) === settledId(id));
    return wordIds.every((id) => {
      const was = at(sentence, id);
      const is = at(now, id);
      return !!was && !!is && was.begin === is.begin && was.end === is.end;
    });
  }

  /**
   * A new node in a sentence: anchored to `wordIds` (none for an abstract
   * concept), under `parentId` with `role` when given. `entry` is the
   * vocabulary entry the concept was picked from, kept on the node so the
   * role picker offers that entry's arguments. `onShown` is called
   * with the node's (pending) ids the moment it is on the canvas, so focus
   * can go to it before the server answers. `onRefused` is called when the
   * server refused it after it was shown (someone changed the sentence
   * meanwhile), so the screen can offer what was typed again. Resolves to
   * `{ nodeId, edgeId }` with the server's ids once it has, or false on
   * failure.
   */
  async createNode({
    sentenceIndex,
    concept,
    wordIds = [],
    parentId = null,
    role = null,
    attrs = [],
    entry = null,
    onShown = null,
    onRefused = null,
  }) {
    concept = nfc(concept);
    role = nfc(role);
    attrs = nfcAttrs(attrs);
    const sentence = this.sentence(sentenceIndex);
    if (!sentence || !concept) return false;
    if (parentId && !role) return false;
    // Only words the sentence still has: a word another app deleted since the
    // drop leaves the node aligned to the rest, or to none.
    wordIds = wordIds.filter((id) => sentence.words.some((w) => w.id === id));
    const refused = this._refused(
      conceptProblem(concept),
      parentId
        ? this.relationProblem(role) ||
            nodeUnderAttributeProblem(role, this.node(parentId)?.concept)
        : null,
      ...attrs.map((a) => this.relationProblem(a.rel) || this.attrValueProblem(a.rel, a.value)),
    );
    if (refused) return false;
    const parent = parentId ? this.node(parentId) : null;
    const label = msg('Failed to add the node');
    if (!this._canWrite(label)) return false;
    const pieces = this._pendingPieces(this.piecesFor(sentence, wordIds));
    const variable = nextVariable(sentence.number ?? sentenceIndex, concept, this._namesToAvoid());
    const order = parent ? this.nextOrder(parent) : 0;
    // The first node of a sentence is its root. A later parentless node is a
    // fragment until it is connected, and the graph keeps its root.
    const meta = { var: variable, attrs };
    if (entry) {
      const { entryVocab } = entryRecord(entry, this._lexicon);
      meta.entry = entry;
      if (entryVocab) meta.entryVocab = entryVocab;
    }
    if (!parent && sentence.nodes.length === 0) meta.root = true;
    // A node aligned to no word records its sentence, which is what says so
    // (see _reconcile): its anchor covers the whole sentence.
    if (!wordIds.length) meta.sentence = sentence.tokenId;
    // An aligned node records its words, which tells a word split under it
    // later from words it was aligned to on purpose (planWordSplits).
    else meta.words = wordsUnder(pieces, sentence.words);
    // The node and its edge are this writer's work: their create stamp, flat
    // beside the app's own `umr` namespace (null for a verifier).
    const stamp = this.writer.createStamp;
    const spanId = pendingId();
    const edgeId = parent ? pendingId() : null;
    this._applyRawPatch((next, infoNext) => {
      const L = this._layers(infoNext);
      pieces.forEach((p) => L.tokens.push({ ...p }));
      L.spans.push({
        id: spanId,
        tokens: pieces.map((p) => p.id),
        value: concept,
        metadata: { ...stamp, [UMR_NAMESPACE]: meta },
      });
      if (edgeId) {
        L.relations.push({
          id: edgeId,
          source: parent.id,
          target: spanId,
          value: role,
          metadata: { ...stamp, [UMR_NAMESPACE]: { order } },
        });
      }
    });
    onShown?.({ nodeId: spanId, edgeId });
    const ids = new Map();
    const ok = await this._queueWrite(
      label,
      async () => {
        const info = this.layerInfo;
        // The anchor pieces, the node on them and its edge, in one batch that
        // names what it makes by ref: it lands whole or not at all, so a
        // failure or a lost answer leaves nothing to take back.
        let read = () => {};
        let spanAt = null;
        const results = await this._client.batched((b) => {
          const queued = this._queuePieces(b, pieces);
          read = queued.read;
          b.spans.create(
            info.conceptLayer.id,
            queued.refs,
            concept,
            { ...stamp, [UMR_NAMESPACE]: meta },
            undefined,
            { id: spanId },
          );
          spanAt = b.ref().$ref;
          if (parent) {
            b.relations.create(
              info.relationLayer.id,
              settledId(parent.id),
              b.ref(),
              role,
              { ...stamp, [UMR_NAMESPACE]: { order } },
              undefined,
              { id: edgeId },
            );
          }
        });
        read(results, ids);
        ids.set(spanId, createdId(results[spanAt]));
        if (parent) ids.set(edgeId, createdId(results[spanAt + 1]));
        this._settle(ids);
      },
      parent ? `Add ${role} ${concept} under ${parent.concept}` : `Add ${concept}`,
      {
        // Sent again on a later version, it must still stand where it was
        // put: the same words, a variable nobody took meanwhile, the root
        // only of a sentence still without nodes, and its parent still
        // there. An edge to a parent now in another sentence core refuses
        // (the rule on UMR relations, umrConstraints.js).
        recheck: (fresh) => {
          if (!this._sameWords(fresh, sentence, wordIds)) return false;
          if (fresh._namesToAvoid().has(variable)) return false;
          if (meta.root && fresh.sentence(sentenceIndex).nodes.length) return false;
          return !parent || !!fresh.node(parent.id);
        },
      },
    );
    if (!ok) {
      onRefused?.();
      return false;
    }
    return { nodeId: settledId(spanId), edgeId: edgeId ? settledId(edgeId) : null };
  }

  /**
   * The node's concept. `entry` is the vocabulary entry it was picked from,
   * or null for a concept typed or picked from anywhere else, which takes
   * back the entry the node had: two senses of one headword offer the same
   * concept with different arguments, so picking the other one is a change.
   * `onRefused` is called when the server refused it after it was shown.
   */
  async setConcept(nodeId, concept, { entry = null, onRefused = null } = {}) {
    concept = nfc(concept);
    const node = this.node(nodeId);
    if (!node || !concept) return false;
    const had = node.metadata?.[UMR_NAMESPACE]?.entry ?? null;
    const entryChanges = had !== entry && (node.concept !== concept || entry !== null);
    if (node.concept === concept && !entryChanges) return false;
    const refused = conceptProblem(concept) || this._newlyUnderProblem(node, concept);
    if (refused) {
      this.refuse(refused);
      return false;
    }
    const label = msg('Failed to change the concept');
    if (!this._canWrite(label)) return false;
    // A person's edit carries the writer's stamp (write-contract rule 3): a
    // verifier's new concept makes a drafted node theirs, every provenance
    // key gone, and an entry change that keeps the concept confirms it. A
    // contributor's marks it contributed. Value and stamp land in ONE
    // optimistic patch and ONE batch, as ud's cell edit does, so the tint
    // clears with the value and the document's version bumps once.
    const ops = [
      ...(entryChanges ? umrOps(entryRecord(entry, this._lexicon)) : []),
      ...this._valueEditStampOps(node.metadata, node.concept !== concept),
    ];
    // An entry change alone sends no update.
    const ok = await this._writeValue(
      'span',
      node.id,
      ops.length && node.concept === concept ? undefined : concept,
      ops,
      label,
      node.concept === concept
        ? `Change the entry of ${node.var} ${concept}` // i18n-ignore: an audit label
        : `Change ${node.var} from ${node.concept} to ${concept}`,
      {
        // Sent again on a later version: no edge another user hung under
        // the node since takes only a value under the new concept.
        recheck: (fresh) => {
          const now = fresh.node(node.id);
          return !!now && !fresh._newlyUnderProblem(now, concept);
        },
      },
    );
    if (!ok) onRefused?.();
    return ok;
  }

  // `from s1e to s1l2`, for an audit label: the relation's two ends, since a
  // role alone names one of many.
  _ends({ source, target }) {
    return `from ${this.node(source)?.var || source} to ${this.node(target)?.var || target}`;
  }

  /**
   * Why `rel` cannot be written at `at`, or null when it can: a relation the
   * file cannot hold, or one UMR does not have. `at` names the place:
   * `{ nodeId }` among that node's attributes, `{ edgeId }` as that edge's
   * role, `{ tripleId }` as that document-level relation, `{ group }` as a
   * new one of that group, and nothing for a new edge or a new node's
   * attribute. A relation already stored at that very place is kept (an
   * imported file may carry one UMR does not have), never one stored on
   * another node or edge: only a relation the write brings there is refused.
   * Every write method asks this, and so do the screens and text mode.
   */
  relationProblem(rel, { nodeId = null, edgeId = null, tripleId = null, group = null } = {}) {
    rel = nfc(rel);
    const why = relationFormProblem(rel);
    if (why) return why;
    const text = String(rel).trim();
    const r = text.startsWith(':') ? text : `:${text}`;
    const triple = tripleId ? this.triple(tripleId) : null;
    const stored = edgeId
      ? [this.edge(edgeId)?.role]
      : tripleId
        ? [triple?.rel]
        : nodeId
          ? (this.node(nodeId)?.attrs ?? []).map((a) => a.rel)
          : [];
    if (stored.includes(r)) return null;
    const g = triple ? triple.group || groupOf(triple.rel) : group;
    return g ? unknownDocRelationProblem(g, r) : unknownRelationProblem(r);
  }

  /**
   * Why `value` cannot be written as the value of `rel`, or null when it can.
   * With `{ nodeId }`, a value already stored under that very relation on
   * that node is kept, as `relationProblem` keeps a relation: an imported
   * file may carry a value no editor would take, and an edit of the node's
   * other attributes sends it back unchanged.
   */
  attrValueProblem(rel, value, { nodeId = null } = {}) {
    rel = nfc(rel);
    value = nfc(value);
    const text = String(rel ?? '').trim();
    const r = text.startsWith(':') ? text : `:${text}`;
    // What the file cannot hold, then what validate.py cannot read (the
    // owner's ruling: new input is refused with the reason, and a value an
    // import brought is only reported, by the Validation tab).
    const why = valueFormProblem(value) || valueGrammarProblem(value, r)?.message || null;
    if (!why || !nodeId) return why;
    const stored = (this.node(nodeId)?.attrs ?? []).some((a) => a.rel === r && a.value === value);
    return stored ? null : why;
  }

  // Why giving `node` the concept `concept` would put a node it points at
  // under a relation that then takes a value only (a name's `:opN`, `:ARG2`
  // of have-polarity-91), or null. An edge already in such a place under the
  // node's present concept (an import brought it) is kept.
  _newlyUnderProblem(node, concept) {
    for (const edge of node.out ?? []) {
      if (nodeUnderAttributeProblem(edge.role, node.concept)) continue;
      const why = nodeUnderAttributeProblem(edge.role, concept);
      if (why) return why;
    }
    return null;
  }

  // The first of `problems` that is not null, shown, and whether there was
  // one: a write method refuses with it.
  _refused(...problems) {
    const why = problems.find(Boolean);
    if (why) this.refuse(why);
    return !!why;
  }

  /** Why `variable` cannot name the node, or null when it can. */
  variableProblem(nodeId, variable) {
    variable = nfc(variable);
    const node = this.node(nodeId);
    if (!node || node.var === variable) return null;
    return this._newVariableProblem(variable, node.sentence);
  }

  // Why `variable` cannot name a new node of sentence `sentenceIndex`, or null
  // when it can: the canvas's rename and text mode's new nodes ask the same.
  // The name carries the number the sentence goes by (`number`), the file's
  // own in a document numbered by its file. A name in use is one a node or a
  // graph kept as text has, the kept graph of sentence `mending` aside.
  _newVariableProblem(variable, sentenceIndex, mending = null) {
    if (!VARIABLE.test(variable)) {
      return t('{v} is not a variable: s, the sentence number, letters a to z, a number.', {
        v: variable,
      });
    }
    const n = Number(variable.match(/^s([0-9]+)/)[1]);
    const number =
      sentenceIndex == null ? null : (this.sentence(sentenceIndex)?.number ?? sentenceIndex);
    if (number != null && n !== number) {
      return t('{v} names sentence {n}, and the node is in sentence {number}.', {
        v: variable,
        n,
        number,
      });
    }
    // The file names each sentence's document-level block `s<n>s0`
    // (toUmrSentences), so a node called that is a second definition of it.
    if (DOC_GRAPH_VARIABLE.test(variable))
      return t("{v} names the sentence's document graph.", { v: variable });
    if (this.takenVariables(mending).has(variable)) {
      return t('{v} is already in use.', { v: variable });
    }
    return null;
  }

  async setVariable(nodeId, variable) {
    variable = nfc(variable);
    const node = this.node(nodeId);
    if (!node || node.var === variable) return false;
    const problem = this.variableProblem(nodeId, variable);
    if (problem) {
      this.refuse(problem);
      return false;
    }
    return this._patchNodeMeta(nodeId, { var: variable }, `Rename ${node.var} to ${variable}`, {
      // Sent again on a later version: nobody gave another node the name
      // meanwhile.
      recheck: (fresh) => !fresh.variableProblem(nodeId, variable),
      // A relation held for a graph kept as text follows the node to its
      // new name.
      records: this._heldFollowing([node.id], new Map([[node.var, variable]])),
    });
  }

  // The held relations (sentenceGraph `held`) of every record after the
  // nodes `ids` are renamed (`renames`, old name to new) or deleted (the
  // others), as `[recordId, ops]` for each record whose list changes.
  _heldFollowing(ids, renames = new Map()) {
    const after = this._heldAfter(ids, renames);
    const out = [];
    (this.graph.records || []).forEach(({ id, record }) => {
      const held = after(Array.isArray(record.held) ? record.held : []);
      if (held) out.push([id, umrOps({ held: held.length ? held : undefined })]);
    });
    return out;
  }

  // What a record's held list becomes once the nodes `ids` are renamed
  // (`renames`, old name to new) or deleted (the others), or null when it
  // stays. A relation naming a deleted node goes, so a node given the name
  // later does not take it up, and one naming a renamed node follows it. A
  // name another node still has, or a graph kept as text defines, is left,
  // since the relation may name that one. `cleared` are the names of the
  // graph kept as text by sentence `clearing`, which goes with them.
  _heldAfter(ids, renames = new Map(), cleared = new Set(), clearing = null) {
    const changed = new Set(ids);
    const names = new Set(cleared);
    const still = keptVariables(this.graph, clearing);
    this.graph.nodesById.forEach((n) => {
      if (!n.var) return;
      if (changed.has(n.id)) names.add(n.var);
      else still.add(n.var);
    });
    const goes = (name) => names.has(name) && !still.has(name);
    return (had) => {
      if (!had.some((h) => goes(h.source) || goes(h.target))) return null;
      const name = (v) => (goes(v) ? renames.get(v) : v);
      return had
        .map((h) => ({ ...h, source: name(h.source), target: name(h.target) }))
        .filter((h) => h.source && h.target);
    };
  }

  // `records` as `_heldFollowing` gives them, put on the record tokens of
  // the document being patched.
  _patchRecords(infoNext, records) {
    const tokens = infoNext.nodeTokenLayer?.tokens || [];
    records.forEach(([id, ops]) => {
      const token = tokens.find((t) => t.id === id);
      if (token) token.metadata = applyMetadataOps(token.metadata, ops);
    });
  }

  // The node's attributes, whole: `[{ rel, value }]` in the order to write.
  async setAttrs(nodeId, attrs) {
    attrs = nfcAttrs(attrs);
    const node = this.node(nodeId);
    if (!node) return false;
    const refused = this._refused(
      ...attrs.map(
        (a) =>
          this.relationProblem(a.rel, { nodeId }) ||
          this.attrValueProblem(a.rel, a.value, { nodeId }),
      ),
    );
    if (refused) return false;
    // An attribute keeps its place among the node's children when one with
    // its relation was there before; a new one goes after everything.
    const free = node.attrs.map((a) => ({ rel: a.rel, order: a.order ?? 0 }));
    let tail = this.nextOrder(node);
    const next = attrs.map((a) => {
      const i = free.findIndex((f) => f.rel === a.rel);
      const order = i >= 0 ? free.splice(i, 1)[0].order : tail++;
      return { rel: a.rel, value: a.value, order };
    });
    // i18n-ignore: an audit label
    return this._patchNodeMeta(nodeId, { attrs: next }, `Set attributes of ${node.var}`);
  }

  // Every edit of a node's `umr` namespace: a rename, its attributes, its
  // root mark. The writer's edit stamp rides in the same patch, flat beside
  // the namespace, so one request both changes the node and settles it.
  // `records` are record tokens' metadata ops sent in the same batch
  // (`_heldFollowing`).
  async _patchNodeMeta(nodeId, changes, label, { recheck = null, records = [] } = {}) {
    const node = this.node(nodeId);
    if (!node) return false;
    const failed = msg('Failed to save the node');
    if (!this._canWrite(failed)) return false;
    const ops = [...umrOps(changes), ...this._editStampOps(node.metadata)];
    this._applyRawPatch((next, infoNext) => {
      const span = this._layers(infoNext).spans.find((s) => s.id === node.id);
      if (span) span.metadata = applyMetadataOps(span.metadata, ops);
      this._patchRecords(infoNext, records);
    });
    const send = records.length
      ? () =>
          this._client.batched(async (b) => {
            b.spans.patchMetadata(settledId(node.id), ops);
            records.forEach(([id, rops]) => b.tokens.patchMetadata(settledId(id), rops));
          })
      : () => this._client.spans.patchMetadata(settledId(node.id), ops);
    return this._queueWrite(failed, send, label, { recheck });
  }

  // Re-anchor a node to a set of its sentence's words (none for unaligned).
  // New pieces, the span taking them and the old ones going, in one batch.
  async setAnchor(nodeId, wordIds) {
    const info = this.layerInfo;
    const node = this.node(nodeId);
    const sentence = node ? this.sentence(node.sentence) : null;
    if (!sentence) return false;
    // Only words the sentence still has. Words asked for that are all gone
    // change nothing, rather than leave the node aligned to none.
    const asked = wordIds.length;
    wordIds = wordIds.filter((id) => sentence.words.some((w) => w.id === id));
    if (asked && !wordIds.length) return false;
    const sameAs = (ids) =>
      wordIds.length === ids.length && wordIds.every((id) => ids.includes(id));
    // The words it records (planWordSplits) differ from the words under it
    // when one was split since the last open: aligning it to both halves
    // then is a change.
    const recorded = umrOf(node).words;
    const same = sameAs(node.wordIds || []) && (!recorded || !wordIds.length || sameAs(recorded));
    if (same) return false;
    const label = msg('Failed to change the anchor');
    if (!this._canWrite(label)) return false;
    // A node made unaligned keeps standing over the text it stood on, as
    // reconcile puts an unaligned anchor (`unalignedStretch`), not over the
    // whole sentence: a split of the sentence elsewhere leaves it, and its
    // relations, on its own side. It has a hold as an aligned node does, so
    // it too outlives that text.
    const stretch = unalignedStretch(node.pieces, sentence);
    const pieces = this._pendingPieces(
      wordIds.length ? this.piecesFor(sentence, wordIds) : [stretch, holdFor([stretch], sentence)],
    );
    const oldIds = node.tokenIds;
    const words = sentence.words.filter((w) => wordIds.includes(w.id)).map((w) => w.text);
    // The sentence an unaligned node records (see _reconcile), set when it
    // loses its words and dropped when it gains some.
    const span = this._layers(info).spans.find((s) => s.id === node.id);
    const home = umrOf(span).sentence;
    const recordedSentence = wordIds.length ? undefined : sentence.tokenId;
    // The words an aligned node records (planWordSplits), gone when it has
    // none.
    const wordRecord = wordIds.length ? wordsUnder(pieces, sentence.words) : undefined;
    // Anchoring a drafted node is a person's decision about it, so it
    // carries the writer's edit stamp like any other edit. The sentence is
    // written only when it changes: dropped when words come, set when they go.
    const metaOps = [
      ...(home !== recordedSentence ? umrOps({ sentence: recordedSentence }) : []),
      ...(wordRecord || recorded ? umrOps({ words: wordRecord }) : []),
      ...this._editStampOps(node.metadata),
    ];
    const patchMeta = metaOps.length > 0;
    this._applyRawPatch((next, infoNext) => {
      const L = this._layers(infoNext);
      const old = new Set(oldIds);
      infoNext.nodeTokenLayer.tokens = L.tokens.filter((t) => !old.has(t.id));
      pieces.forEach((p) => infoNext.nodeTokenLayer.tokens.push({ ...p }));
      const s = L.spans.find((x) => x.id === node.id);
      if (s) {
        s.tokens = pieces.map((p) => p.id);
        if (patchMeta) s.metadata = applyMetadataOps(s.metadata, metaOps);
      }
    });
    // One batch that names the new pieces by ref: it lands whole or not at
    // all, so a failure or a lost answer leaves no piece to take back, and
    // nothing another user may have put on them is ever deleted with them.
    return this._queueWrite(
      label,
      async () => {
        const ids = new Map();
        const id = settledId(node.id);
        let read = () => {};
        const results = await this._client.batched((b) => {
          const queued = this._queuePieces(b, pieces);
          read = queued.read;
          b.spans.setTokens(id, queued.refs);
          if (patchMeta) b.spans.patchMetadata(id, metaOps);
          b.tokens.bulkDelete(oldIds.map(settledId));
        });
        read(results, ids);
        this._settle(ids);
      },
      words.length ? `Anchor ${node.var} to ${words.join(' ')}` : `Unanchor ${node.var}`,
      {
        // The node still stands on the pieces it had, and the words are
        // still the words it was anchored to.
        // Made unaligned, it is placed over the text its pieces stood on,
        // so they must still stand there.
        recheck: (fresh) => {
          const now = fresh.node(node.id);
          if (!now || now.sentence !== node.sentence) return false;
          const pieces = new Map(now.pieces.map((p) => [settledId(p.id), p]));
          return (
            node.pieces.every((was) => {
              const is = pieces.get(settledId(was.id));
              return !!is && (wordIds.length || (is.begin === was.begin && is.end === was.end));
            }) && this._sameWords(fresh, sentence, wordIds)
          );
        },
      },
    );
  }

  // An edge from one node to another of the same sentence. A second edge into
  // a node is a re-entrancy. Resolves to the edge id, or false.
  /** Whether an edge `role` runs from `sourceId` to `targetId`. */
  hasEdge(sourceId, targetId, role) {
    const source = this.node(sourceId);
    const target = settledId(targetId);
    return !!source?.out.some((e) => settledId(e.target) === target && e.role === role);
  }

  // Refuse an edge or a triple that is there already: the file would write it
  // twice. Either end is a node id or a constant's name. Always false.
  _refuseTwin({ source, rel, target }) {
    const name = (x) => this.node(x)?.var || x;
    this.refuse(
      t('{source} {rel} {target} is already there.', {
        source: name(source),
        rel,
        target: name(target),
      }),
    );
    return false;
  }

  // `onRefused` is called when the server refused it after it was shown.
  async createEdge(sourceId, targetId, role, { onRefused = null } = {}) {
    role = nfc(role);
    const source = this.node(sourceId);
    const target = this.node(targetId);
    if (!source || !target || !role) return false;
    if (
      this._refused(this.relationProblem(role) || nodeUnderAttributeProblem(role, source.concept))
    ) {
      return false;
    }
    if (source.sentence !== target.sentence) {
      this.refuse(t('An edge joins two nodes of one sentence.'));
      return false;
    }
    // The same edge twice, as createTriple refuses it: the file would write
    // the relation twice.
    if (this.hasEdge(source.id, target.id, role)) {
      return this._refuseTwin({ source: source.id, rel: role, target: target.id });
    }
    if (this.wouldCycle(source.id, target.id, role)) {
      this.refuse(
        t('{rel} from {source} to {target} would close a cycle.', {
          rel: role,
          source: source.var,
          target: target.var,
        }),
      );
      return false;
    }
    const label = msg('Failed to add the edge');
    if (!this._canWrite(label)) return false;
    const order = this.nextOrder(source);
    const stamp = this.writer.createStamp;
    const edgeId = pendingId();
    this._applyRawPatch((next, infoNext) => {
      this._layers(infoNext).relations.push({
        id: edgeId,
        source: source.id,
        target: target.id,
        value: role,
        metadata: { ...stamp, [UMR_NAMESPACE]: { order } },
      });
    });
    const ok = await this._queueWrite(
      label,
      async () => {
        const rel = await this._client.relations.create(
          this.layerInfo.relationLayer.id,
          settledId(source.id),
          settledId(target.id),
          role,
          { ...stamp, [UMR_NAMESPACE]: { order } },
          undefined,
          { id: edgeId },
        );
        this._settle(new Map([[edgeId, createdId(rel)]]));
      },
      `Add ${role} from ${source.var} to ${target.var}`,
      {
        // Sent again on a later version: both ends still there and no cycle
        // through what others added meanwhile. Ends now in two sentences core
        // refuses (the rule on UMR relations, umrConstraints.js).
        recheck: (fresh) => {
          const from = fresh.node(source.id);
          const to = fresh.node(target.id);
          return (
            !!from &&
            !!to &&
            !fresh.hasEdge(from.id, to.id, role) &&
            !fresh.wouldCycle(from.id, to.id, role)
          );
        },
      },
    );
    if (!ok) {
      onRefused?.();
      return false;
    }
    return settledId(edgeId);
  }

  // `onRefused` is called when the server refused it after it was shown.
  async setRole(edgeId, role, { onRefused = null } = {}) {
    role = nfc(role);
    const edge = this.edge(edgeId);
    if (!edge || !role || edge.role === role) return false;
    if (
      this._refused(
        this.relationProblem(role, { edgeId }) ||
          nodeUnderAttributeProblem(role, this.node(edge.source)?.concept),
      )
    ) {
      return false;
    }
    if (this.hasEdge(edge.source, edge.target, role)) {
      return this._refuseTwin({ source: edge.source, rel: role, target: edge.target });
    }
    // Out of a cycle role (CYCLE_ROLES) the edge may close the cycle that
    // role was allowed to, which is refused as adding it would be.
    if (CYCLE_ROLES.has(edge.role) && this.wouldCycle(edge.source, edge.target, role)) {
      const name = (id) => this.node(id)?.var;
      this.refuse(
        t('{rel} from {source} to {target} would close a cycle.', {
          rel: role,
          source: name(edge.source),
          target: name(edge.target),
        }),
      );
      return false;
    }
    const label = msg('Failed to change the relation');
    if (!this._canWrite(label)) return false;
    // Relabelling a drafted edge makes it the person's, as a new value
    // typed in a cell does in ud.
    const ok = await this._writeValue(
      'relation',
      edge.id,
      role,
      this._valueEditStampOps(edge.metadata),
      label,
      `Relabel ${edge.role} ${this._ends(edge)} as ${role}`,
    );
    if (!ok) onRefused?.();
    return ok;
  }

  // Move an edge one place earlier (dir -1) or later (+1) among its head's
  // edges, in the written order: the two swap their orders, and an
  // attribute between them stays between them. The canvas draws children by
  // anchor, so this shows on the export, in text mode, and where siblings
  // have no anchor to draw by. False at either end.
  async shiftEdge(edgeId, dir) {
    const edge = this.edge(edgeId);
    const source = edge ? this.node(edge.source) : null;
    if (!source) return false;
    const siblings = [...source.out].sort((a, b) => a.order - b.order);
    const at = siblings.findIndex((e) => e.id === edge.id);
    const other = siblings[at + dir];
    if (at < 0 || !other) return false;
    const label = msg('Failed to reorder the edge');
    if (!this._canWrite(label)) return false;
    // Two edges written with one order would not swap: give the pair
    // distinct places, keeping their neighbours where they are.
    const [lo, hi] =
      edge.order === other.order
        ? [edge.order, edge.order + 1]
        : [Math.min(edge.order, other.order), Math.max(edge.order, other.order)];
    const swapped = new Map(
      dir < 0
        ? [
            [edge.id, lo],
            [other.id, hi],
          ]
        : [
            [edge.id, hi],
            [other.id, lo],
          ],
    );
    const target = this.node(edge.target);
    const patches = [];
    this._applyRawPatch((next, infoNext) => {
      this._layers(infoNext).relations.forEach((rel) => {
        if (!swapped.has(rel.id)) return;
        // BOTH edges: the pair's written order is now this person's, not
        // the draft's, since the swap moved each of them.
        const ops = [
          ...umrOps({ order: swapped.get(rel.id) }),
          ...this._editStampOps(rel.metadata),
        ];
        rel.metadata = applyMetadataOps(rel.metadata, ops);
        patches.push([rel.id, ops]);
      });
    });
    return this._queueWrite(
      label,
      () =>
        this._client.batched(async (b) => {
          patches.forEach(([id, patch]) => b.relations.patchMetadata(settledId(id), patch));
        }),
      `Move ${edge.role} ${target?.var || ''} ${dir < 0 ? 'earlier' : 'later'} under ${source.var}`,
    );
  }

  // Delete an edge. With `subtree`, the nodes only it kept reachable go too
  // (their anchors are deleted and the server's cascade takes the rest).
  // Resolves to the number of nodes deleted, or false.
  //
  // Nothing to stamp: a deletion leaves no entity to carry provenance, and
  // history records who removed what. The same for deleteNode and
  // deleteTriple.
  async deleteEdge(edgeId, { subtree = true } = {}) {
    const edge = this.edge(edgeId);
    if (!edge) return false;
    const label = msg('Failed to delete the edge');
    if (!this._canWrite(label)) return false;
    const doomed = subtree ? this.exclusiveDescendants(edge.id) : [];
    const tokenIds = doomed.flatMap((n) => n.tokenIds);
    const spanIds = doomed.map((n) => n.id);
    // Named BEFORE the patch, which takes the doomed nodes and with them the
    // target's variable: the label printed its id. What goes with the target
    // is counted as deleteNode counts it, the target aside.
    const below = doomed.filter((n) => n.id !== edge.target).length;
    const operation = `Delete ${edge.role} ${this._ends(edge)}${below ? ` and ${below} below it` : ''}`;
    // The relations held for a graph kept as text go with them, as deleteNode's do.
    const records = this._heldFollowing(spanIds);
    this._applyRawPatch((next, infoNext) => {
      const L = this._layers(infoNext);
      infoNext.relationLayer.relations = L.relations.filter((r) => r.id !== edge.id);
      if (spanIds.length) this._dropSpans(infoNext, spanIds);
      this._patchRecords(infoNext, records);
    });
    const ok = await this._queueWrite(
      label,
      () =>
        this._client.batched(async (b) => {
          b.relations.delete(settledId(edge.id));
          if (tokenIds.length) b.tokens.bulkDelete(tokenIds.map(settledId));
          records.forEach(([id, ops]) => b.tokens.patchMetadata(settledId(id), ops));
        }),
      operation,
    );
    return ok ? doomed.length : false;
  }

  // Re-parent: the edge is deleted and remade from the new source, in one
  // batch, keeping its role.
  async moveEdge(edgeId, newSourceId) {
    const edge = this.edge(edgeId);
    const source = this.node(newSourceId);
    if (!edge || !source || edge.source === source.id) return false;
    const target = this.node(edge.target);
    if (source.sentence !== target.sentence) {
      this.refuse(t('An edge joins two nodes of one sentence.'));
      return false;
    }
    if (this.hasEdge(source.id, edge.target, edge.role)) {
      return this._refuseTwin({ source: source.id, rel: edge.role, target: edge.target });
    }
    if (this.wouldCycle(source.id, edge.target, edge.role)) {
      this.refuse(
        t('Moving {rel} under {source} would close a cycle.', {
          rel: edge.role,
          source: source.var,
        }),
      );
      return false;
    }
    // Only a move that puts the node where it may not stand: an edge an
    // import brought under an attribute keeps moving as it came.
    const was = nodeUnderAttributeProblem(edge.role, this.node(edge.source)?.concept);
    if (!was && this._refused(nodeUnderAttributeProblem(edge.role, source.concept))) return false;
    const label = msg('Failed to move the edge');
    if (!this._canWrite(label)) return false;
    const order = this.nextOrder(source);
    // The re-parented edge is a NEW relation, hung where this person put it:
    // their create stamp, not the old edge's provenance. (ud's re-pointed
    // head is written the same way.)
    const stamp = this.writer.createStamp;
    const newId = pendingId();
    this._applyRawPatch((next, infoNext) => {
      const L = this._layers(infoNext);
      infoNext.relationLayer.relations = L.relations.filter((r) => r.id !== edge.id);
      infoNext.relationLayer.relations.push({
        id: newId,
        source: source.id,
        target: edge.target,
        value: edge.role,
        metadata: { ...stamp, [UMR_NAMESPACE]: { order } },
      });
    });
    return this._queueWrite(
      label,
      async () => {
        const results = await this._client.batched(async (b) => {
          b.relations.delete(settledId(edge.id));
          b.relations.create(
            this.layerInfo.relationLayer.id,
            settledId(source.id),
            settledId(edge.target),
            edge.role,
            { ...stamp, [UMR_NAMESPACE]: { order } },
            undefined,
            { id: newId },
          );
        });
        this._settle(new Map([[newId, createdId(results.at(-1))]]));
      },
      `Move ${edge.role} ${target.var} under ${source.var}`,
      {
        // The edge still hangs where it was, and under the new source it is
        // not there twice and closes no cycle through what others added
        // meanwhile.
        recheck: (fresh) => {
          const now = fresh.edge(edge.id);
          const from = fresh.node(source.id);
          const to = now && fresh.node(now.target);
          return (
            !!from &&
            !!to &&
            settledId(now.source) === settledId(edge.source) &&
            !fresh.hasEdge(from.id, to.id, edge.role) &&
            !fresh.wouldCycle(from.id, to.id, edge.role)
          );
        },
      },
    );
  }

  // Delete a node and everything that hangs off it. Its children stay where
  // they are (as fragments) unless `subtree`.
  async deleteNode(nodeId, { subtree = true } = {}) {
    const node = this.node(nodeId);
    if (!node) return false;
    const label = msg('Failed to delete the node');
    if (!this._canWrite(label)) return false;
    const below = subtree ? this.orphanedBy(node.id) : [];
    const doomed = [node, ...below];
    const tokenIds = doomed.flatMap((n) => n.tokenIds);
    const spanIds = doomed.map((n) => n.id);
    // A relation held for a graph kept as text that names a deleted node
    // goes with it.
    const records = this._heldFollowing(spanIds);
    this._applyRawPatch((next, infoNext) => {
      this._dropSpans(infoNext, spanIds);
      this._patchRecords(infoNext, records);
    });
    const send = records.length
      ? () =>
          this._client.batched(async (b) => {
            b.tokens.bulkDelete(tokenIds.map(settledId));
            records.forEach(([id, ops]) => b.tokens.patchMetadata(settledId(id), ops));
          })
      : () => this._client.tokens.bulkDelete(tokenIds.map(settledId));
    return this._queueWrite(
      label,
      send,
      below.length ? `Delete ${node.var} and ${below.length} below it` : `Delete ${node.var}`,
    );
  }

  // Make a node its sentence's root: the mark moves from the old roots.
  async setRoot(nodeId) {
    const node = this.node(nodeId);
    const sentence = node ? this.sentence(node.sentence) : null;
    if (!sentence || node.root) return false;
    const label = msg('Failed to set the root');
    if (!this._canWrite(label)) return false;
    const old = sentence.nodes.filter((n) => n.root);
    const patches = [];
    this._applyRawPatch((next, infoNext) => {
      const spans = this._layers(infoNext).spans;
      // BOTH ends of the move: the node that loses the mark and the one
      // that takes it are each edited by this person's hand.
      old.forEach((o) => {
        const span = spans.find((s) => s.id === o.id);
        if (!span) return;
        const ops = [...umrOps({ root: undefined }), ...this._editStampOps(span.metadata)];
        span.metadata = applyMetadataOps(span.metadata, ops);
        patches.push([o.id, ops]);
      });
      const span = spans.find((s) => s.id === node.id);
      if (span) {
        const ops = [...umrOps({ root: true }), ...this._editStampOps(span.metadata)];
        span.metadata = applyMetadataOps(span.metadata, ops);
        patches.push([node.id, ops]);
      }
    });
    return this._queueWrite(
      label,
      () =>
        this._client.batched(async (b) => {
          patches.forEach(([id, patch]) => b.spans.patchMetadata(settledId(id), patch));
        }),
      `Make ${node.var} the root`,
      {
        // The roots it takes the mark from are still the sentence's roots.
        recheck: (fresh) => {
          const now = fresh.node(node.id);
          const sentence = now && fresh.sentence(now.sentence);
          if (!sentence) return false;
          const roots = sentence.nodes.filter((n) => n.root).map((n) => settledId(n.id));
          const was = old.map((o) => settledId(o.id));
          return roots.length === was.length && was.every((id) => roots.includes(id));
        },
      },
    );
  }

  // ----- review -----

  // What confirming `nodes` stamps, as `[kind, id, fragment]`: each node and
  // every in-sentence edge into it, since a node's relation to its parent is
  // read with the node, and then each of `relations`. Only what this writer may confirm (the writer
  // policy's `confirmStamp`): a verifier's machine and contributed material,
  // a contributor's machine material.
  _confirmations(nodes, relations = []) {
    const out = [];
    const seen = new Set();
    const confirm = (relation) => {
      if (seen.has(relation.id)) return;
      seen.add(relation.id);
      const stamp = this.writer.confirmStamp(relation.metadata);
      if (stamp) out.push(['relation', relation.id, stamp]);
    };
    nodes.forEach((node) => {
      const stamp = this.writer.confirmStamp(node.metadata);
      if (stamp) out.push(['span', node.id, stamp]);
      node.in.forEach((edge) => {
        if (this.node(edge.source)?.sentence === node.sentence) confirm(edge);
      });
    });
    relations.forEach(confirm);
    return out;
  }

  // The relations that are a sentence's own, which accepting its graph
  // accepts and discarding it deletes: its edges, and the document-level
  // relations no other sentence's block writes too.
  _ownRelations(sentence) {
    // By id: a sentence an edit left as it was keeps its objects from the
    // version before (see `graph`), so a triple two blocks write is not one
    // object in both.
    const others = this.sentences.filter((s) => s !== sentence);
    const triples = sentence.triples.filter(
      (t) => !others.some((s) => s.triples.some((x) => x.id === t.id)),
    );
    return [...sentence.edges, ...triples];
  }

  /** Whether confirming this node would confirm anything. */
  canConfirm(nodeId) {
    const node = this.node(nodeId);
    return !!node && !node.constant && this._confirmations([node]).length > 0;
  }

  /** Whether confirming this sentence's graph would confirm anything. */
  canConfirmSentence(sentenceIndex) {
    const sentence = this.sentence(sentenceIndex);
    if (!sentence) return false;
    return this._confirmations(sentence.nodes, this._ownRelations(sentence)).length > 0;
  }

  _confirm(nodes, label, operation, relations = []) {
    const stamps = this._confirmations(nodes, relations);
    if (!stamps.length) return Promise.resolve(false);
    if (!this._canWrite(label)) return Promise.resolve(false);
    return this._stampRows(stamps, label, operation, { kind: 'review' });
  }

  /**
   * A person looked at a drafted node and vouches for it as it stands: the
   * node and its relations to its parents are confirmed, which settles the
   * tint and keeps them from a Draft that overwrites. Resolves false when
   * there was nothing to confirm.
   */
  confirmNode(nodeId) {
    const node = this.node(nodeId);
    if (!node || node.constant) return Promise.resolve(false);
    return this._confirm([node], msg('Failed to accept the node'), `Accept ${node.var}`);
  }

  /**
   * Every node and relation of a sentence's graph, as `confirmNode` does one,
   * the document-level relations its block writes among them.
   */
  confirmSentence(sentenceIndex) {
    const sentence = this.sentence(sentenceIndex);
    if (!sentence) return Promise.resolve(false);
    return this._confirm(
      sentence.nodes,
      msg('Failed to accept the graph'),
      `Accept the graph of sentence ${sentence.number ?? sentenceIndex}`, // i18n-ignore: an audit label
      this._ownRelations(sentence),
    );
  }

  // What discarding a sentence's draft removes. Drafted means machine-made
  // and not accepted (provState MACHINE): a person's own work, a
  // contributor's, and anything accepted all stay. The sentence's drafted
  // edges and the drafted triples its block writes go. A drafted node goes
  // unless a relation that stays is on it: a person's edge or triple onto
  // it, from this sentence or another, keeps the node it needs. The
  // relations on a node that goes are then all drafted ones, another
  // sentence's included, and the server's cascade takes them with it.
  //
  // A drafted edge whose child a person made or corrected stays, still a
  // draft (the owner's ruling): editing a node stamps the node and not the
  // edge into it, and cutting that edge left the corrected node an
  // unconnected graph. Its parent then stays too, since a kept relation is
  // on it.
  _discardPlan(sentence) {
    const machine = (x) => provState(x.metadata) === PROV_STATES.MACHINE;
    const keptEdges = new Set(
      sentence.edges
        .filter((e) => {
          const child = this.node(e.target);
          return machine(e) && child && !child.constant && !machine(child);
        })
        .map((e) => e.id),
    );
    const drafted = (x) => machine(x) && !keptEdges.has(x.id);
    const ownRelations = this._ownRelations(sentence);
    const relations = new Map();
    ownRelations.filter(drafted).forEach((r) => relations.set(r.id, r));
    const nodes = sentence.nodes.filter(
      (n) =>
        !n.constant && drafted(n) && [...n.in, ...n.out, ...n.docIn, ...n.docOut].every(drafted),
    );
    const doomed = new Set(nodes.map((n) => n.id));
    nodes.forEach((n) =>
      [...n.in, ...n.out, ...n.docIn, ...n.docOut].forEach((r) => relations.set(r.id, r)),
    );
    // Deleted one by one only where both ends stay. The rest go with a node.
    const explicit = [...relations.values()].filter(
      (r) => !doomed.has(r.source) && !doomed.has(r.target),
    );
    // The relations that go and are not this sentence's own: another
    // sentence's edge or triple onto a node that goes.
    const own = new Set(ownRelations.map((r) => r.id));
    const otherRelations = [...relations.keys()].filter((id) => !own.has(id)).length;
    return { nodes, relations: [...relations.values()], explicit, otherRelations };
  }

  /**
   * What Discard graph would remove from a sentence: `{ nodes, relations,
   * otherRelations }`, where `otherRelations` counts the relations in
   * `relations` that belong to other sentences. All empty when there is
   * nothing drafted to discard.
   */
  discardPlan(sentenceIndex) {
    const sentence = this.sentence(sentenceIndex);
    if (!sentence) return { nodes: [], relations: [], otherRelations: 0 };
    const { nodes, relations, otherRelations } = this._discardPlan(sentence);
    return { nodes, relations, otherRelations };
  }

  /** Whether discarding this sentence's draft would remove anything. */
  canDiscardSentence(sentenceIndex) {
    const { nodes, relations } = this.discardPlan(sentenceIndex);
    return nodes.length > 0 || relations.length > 0;
  }

  /**
   * Remove a sentence's drafted graph, keeping what a person made or
   * accepted (see `_discardPlan`). One operation. Resolves false when there
   * was nothing to discard.
   */
  discardSentence(sentenceIndex) {
    const sentence = this.sentence(sentenceIndex);
    if (!sentence) return Promise.resolve(false);
    const { nodes, relations, explicit } = this._discardPlan(sentence);
    if (!nodes.length && !relations.length) return Promise.resolve(false);
    const label = msg('Failed to discard the drafted graph');
    if (!this._canWrite(label)) return Promise.resolve(false);
    const spanIds = nodes.map((n) => n.id);
    const tokenIds = nodes.flatMap((n) => n.tokenIds);
    const relationIds = new Set(explicit.map((r) => r.id));
    const records = this._heldFollowing(spanIds);
    this._applyRawPatch((next, infoNext) => {
      const L = this._layers(infoNext);
      infoNext.relationLayer.relations = L.relations.filter((r) => !relationIds.has(r.id));
      infoNext.documentGraphLayer.relations = L.triples.filter((r) => !relationIds.has(r.id));
      if (spanIds.length) this._dropSpans(infoNext, spanIds);
      this._patchRecords(infoNext, records);
    });
    return this._queueWrite(
      label,
      () =>
        this._client.batched(async (b) => {
          explicit.forEach((r) => b.relations.delete(settledId(r.id)));
          if (tokenIds.length) b.tokens.bulkDelete(tokenIds.map(settledId));
          records.forEach(([id, ops]) => b.tokens.patchMetadata(settledId(id), ops));
        }),
      `Discard the drafted graph of sentence ${sentence.number ?? sentenceIndex}`, // i18n-ignore: an audit label
    );
  }

  // ----- the document graph -----

  // A constant's node (`author`, `root`, `document-creation-time`, ...), or
  // null when no triple has used it yet.
  constantNode(name) {
    return this.graph.constants.find((c) => c.var === name) || null;
  }

  triple(id) {
    const settled = settledId(id);
    const rel = (this.layerInfo.documentGraphLayer?.relations || []).find((r) => r.id === settled);
    if (!rel) return null;
    const source = this.node(rel.source);
    const target = this.node(rel.target);
    return source && target
      ? {
          id: rel.id,
          source: rel.source,
          target: rel.target,
          rel: rel.value,
          group: umrOf(rel).group,
        }
      : null;
  }

  // A constant's node (`author`, `document-creation-time`, ...) for a triple
  // to hang on, the way the importer makes one: a zero-width token at the
  // text's start and a span marked constant. Shown at once under pending
  // ids; `_queueConstant` makes it on the server inside the send.
  _pendingConstant(name) {
    const stamp = this.writer.createStamp;
    return {
      name,
      token: { id: pendingId(), begin: 0, end: 0 },
      span: {
        id: pendingId(),
        value: name,
        metadata: { ...stamp, [UMR_NAMESPACE]: { var: name, constant: true } },
      },
    };
  }

  _addConstant(infoNext, c) {
    const L = this._layers(infoNext);
    L.tokens.push({ ...c.token });
    L.spans.push({ ...c.span, tokens: [c.token.id] });
  }

  // Queue the constant `c` (from `_pendingConstant`) on batch `b`: its token,
  // then its span on that token by ref. Answers the ref a later write names
  // the constant by, and `read(results, ids)`, which records its ids.
  _queueConstant(b, c) {
    const info = this.layerInfo;
    const pieces = this._queuePieces(b, [c.token]);
    b.spans.create(info.conceptLayer.id, pieces.refs, c.name, c.span.metadata, undefined, {
      id: c.span.id,
    });
    const ref = b.ref();
    return {
      ref,
      read: (results, ids) => {
        pieces.read(results, ids);
        ids.set(c.span.id, createdId(results[ref.$ref]));
      },
    };
  }

  /**
   * A document-level triple: temporal, modal or coreference. Either end is a
   * node id or a constant's name. `sentenceIndex` says whose block writes a
   * triple between two constants. Resolves to the triple's id, or false.
   */
  // `onRefused` is called when the server refused it after it was shown.
  async createTriple({
    source,
    target,
    rel,
    group = null,
    sentenceIndex = null,
    onRefused = null,
  }) {
    rel = nfc(rel);
    if (!source || !target || !rel) return false;
    const isConst = (x) => DOC_CONSTANTS.includes(x);
    const nodeOf = (x) => (isConst(x) ? this.constantNode(x) : this.node(x));
    const s = nodeOf(source);
    const tri = nodeOf(target);
    if (source === target) return false;
    if (!isConst(source) && !s) return false;
    if (!isConst(target) && !tri) return false;
    const g = group || groupOf(rel);
    if (this._refused(this.relationProblem(rel, { group: g }))) return false;
    // Already there, in this direction, or in either for a coreference.
    const same = (x, from, to) => x.rel === rel && x.target === to && x.source === from;
    const there =
      (s && tri && s.docOut.some((x) => same(x, s.id, tri.id))) ||
      (g === 'coref' && s && tri && tri.docOut.some((x) => same(x, tri.id, s.id)));
    if (there) return this._refuseTwin({ source, rel, target });
    const failed = msg('Failed to add the document-level relation');
    if (!this._canWrite(failed)) return false;
    const meta = { group: g };
    // A triple between two constants belongs to no sentence by itself: the
    // one whose block it was made from writes it, so that sentence's record
    // lists it, in the same batch. A sentence with no record yet gets one
    // over its share of the sentence (umrReconcile.js planRecordExtents).
    const constantsOnly = isConst(source) && isConst(target);
    const block = constantsOnly ? this.sentence(sentenceIndex ?? 1) : null;
    if (constantsOnly && !block) return false;
    const newRecord =
      block && !block.recordToken ? { id: pendingId(), ...this._recordShare(block) } : null;
    const recordId = block ? (block.recordToken ?? newRecord.id) : null;
    const stamp = this.writer.createStamp;
    // A constant no triple has used yet is made here, the way the importer
    // makes one: a zero-width token at the text's start and a span marked
    // constant. Made on this writer's behalf to hang their triple on, so it
    // carries their create stamp (ud's lemma span for a relation does the
    // same).
    const newSource = s ? null : this._pendingConstant(source);
    const newTarget = tri ? null : this._pendingConstant(target);
    const sourceId = s ? s.id : newSource.span.id;
    const targetId = tri ? tri.id : newTarget.span.id;
    const tripleId = pendingId();
    this._applyRawPatch((next, infoNext) => {
      if (newSource) this._addConstant(infoNext, newSource);
      if (newTarget) this._addConstant(infoNext, newTarget);
      this._layers(infoNext).triples.push({
        id: tripleId,
        source: sourceId,
        target: targetId,
        value: rel,
        metadata: { ...stamp, [UMR_NAMESPACE]: meta },
      });
      if (!block) return;
      const tokens = infoNext.nodeTokenLayer.tokens;
      const record = tokens.find((x) => x.id === recordId);
      if (record) {
        const had = umrOf(record).triples;
        const list = Array.isArray(had) ? had : [];
        if (!list.includes(tripleId)) {
          record.metadata = applyMetadataOps(
            record.metadata,
            umrOps({ triples: [...list, tripleId] }),
          );
        }
      } else if (newRecord) {
        tokens.push({
          id: newRecord.id,
          begin: newRecord.begin,
          end: newRecord.end,
          metadata: { [UMR_NAMESPACE]: { triples: [tripleId] } },
        });
      }
    });
    const ids = new Map();
    const ok = await this._queueWrite(
      failed,
      async () => {
        // A new constant and the triple on it, in one batch that names the
        // constant by ref: it lands whole or not at all.
        const reads = [];
        let tripleAt = null;
        const results = await this._client.batched((b) => {
          const end = (c, id) => {
            if (!c) return settledId(id);
            const queued = this._queueConstant(b, c);
            reads.push(queued.read);
            return queued.ref;
          };
          const from = end(newSource, sourceId);
          const to = end(newTarget, targetId);
          b.relations.create(
            this.layerInfo.documentGraphLayer.id,
            from,
            to,
            rel,
            { ...stamp, [UMR_NAMESPACE]: meta },
            undefined,
            { id: tripleId },
          );
          tripleAt = b.ref().$ref;
          if (block) this._queueRecordTriples(b, recordId, newRecord);
        });
        reads.forEach((read) => read(results, ids));
        ids.set(tripleId, createdId(results[tripleAt]));
        this._settle(ids);
      },
      `Add ${rel} from ${s?.var || source} to ${tri?.var || target}`,
      {
        // Sent again on a later version: its node ends still there, a
        // constant it makes still missing, and a sentence named by number
        // still the same sentence (a join or split before it renumbers
        // them).
        recheck: (fresh) => {
          const endHolds = (x, node) =>
            isConst(x) ? !!node === !!fresh.constantNode(x) : !!fresh.node(node.id);
          if (!endHolds(source, s) || !endHolds(target, tri)) return false;
          if (!block) return true;
          const now = fresh.sentence(block.index);
          return (
            !!now &&
            settledId(now.tokenId) === settledId(block.tokenId) &&
            now.begin === block.begin &&
            now.end === block.end &&
            settledId(now.recordToken ?? '') === settledId(block.recordToken ?? '')
          );
        },
      },
    );
    if (!ok) onRefused?.();
    return ok ? settledId(tripleId) : false;
  }

  // Where a new record of `sentence` stands: from where the sentence begins
  // up to the first record waiting in it (a sentence joined to the one
  // before), or to its end, as reconcile fits one (planRecordExtents).
  _recordShare(sentence) {
    const next = (this.graph.records || [])
      .filter((r) => r.sentence === sentence.index && r.begin > sentence.begin)
      .reduce((min, r) => Math.min(min, r.begin), sentence.end);
    return { begin: sentence.begin, end: next };
  }

  // Queue on batch `b` the triples list of record `recordId` as the screen
  // shows it now (the edit's own patch included): the whole list on a
  // record there is, or the record itself when `newRecord` makes it.
  _queueRecordTriples(b, recordId, newRecord) {
    const info = this.layerInfo;
    const record = (info.nodeTokenLayer?.tokens || []).find((x) => x.id === recordId);
    const listed = umrOf(record).triples;
    const triples = (Array.isArray(listed) ? listed : []).map(settledId);
    if (newRecord) {
      b.tokens.bulkCreate([
        {
          id: newRecord.id,
          tokenLayerId: info.nodeTokenLayer.id,
          text: info.textLayer.text.id,
          begin: newRecord.begin,
          end: newRecord.end,
          metadata: { [UMR_NAMESPACE]: { triples } },
        },
      ]);
    } else {
      b.tokens.patchMetadata(settledId(recordId), umrOps({ triples }));
    }
  }

  // `onRefused` is called when the server refused it after it was shown.
  async setTripleRelation(id, rel, { onRefused = null } = {}) {
    rel = nfc(rel);
    const tri = this.triple(id);
    if (!tri || !rel || tri.rel === rel) return false;
    if (this._refused(this.relationProblem(rel, { tripleId: id }))) return false;
    // The same pair under the same relation, as createTriple refuses it, in
    // either direction for a coreference: the node wore the tag twice and the
    // file wrote the triple twice.
    const coref = (tri.group || groupOf(rel)) === 'coref';
    const twin = [
      ...(this.node(tri.source)?.docOut || []),
      ...(coref ? this.node(tri.target)?.docOut || [] : []),
    ].some(
      (x) =>
        x.id !== tri.id &&
        x.rel === rel &&
        ((x.source === tri.source && x.target === tri.target) ||
          (coref && x.source === tri.target && x.target === tri.source)),
    );
    if (twin) return this._refuseTwin({ source: tri.source, rel, target: tri.target });
    const label = msg('Failed to change the document-level relation');
    if (!this._canWrite(label)) return false;
    const raw = this._layers(this.layerInfo).triples.find((x) => x.id === tri.id);
    const stampOps = this._valueEditStampOps(raw?.metadata);
    this._applyRawPatch((next, infoNext) => {
      const r = this._layers(infoNext).triples.find((x) => x.id === tri.id);
      if (!r) return;
      r.value = rel;
      if (stampOps.length) r.metadata = applyMetadataOps(r.metadata, stampOps);
    });
    const ok = await this._queueWrite(
      label,
      async () => {
        const serverId = settledId(tri.id);
        if (stampOps.length) {
          await this._client.batched(async (b) => {
            b.relations.update(serverId, rel);
            b.relations.patchMetadata(serverId, stampOps);
          });
        } else {
          await this._client.relations.update(serverId, rel);
        }
      },
      `Relabel ${tri.rel} ${this._ends(tri)} as ${rel}`,
    );
    if (!ok) onRefused?.();
    return ok;
  }

  async deleteTriple(id) {
    const tri = this.triple(id);
    if (!tri) return false;
    const label = msg('Failed to delete the document-level relation');
    if (!this._canWrite(label)) return false;
    this._applyRawPatch((next, infoNext) => {
      infoNext.documentGraphLayer.relations = this._layers(infoNext).triples.filter(
        (x) => x.id !== tri.id,
      );
    });
    return this._queueWrite(
      label,
      () => this._client.relations.delete(settledId(tri.id)),
      `Delete ${tri.rel} ${this._ends(tri)}`,
    );
  }

  // ----- text mode -----

  // The sentence's graph as PENMAN, the text mode's starting point: every
  // node of it, the parts the root does not reach as further graphs after
  // the root's (`sentencePenman`), so what Apply deletes is what the text
  // left out and nothing on the canvas is out of its reach.
  penmanOf(sentenceIndex) {
    const sentence = this.sentence(sentenceIndex);
    if (sentence?.nodes.length) return sentencePenman(sentence, this.graph.nodesById);
    // A graph the import could not read, kept as text: text mode opens on it
    // so it can be mended and applied, where it opened empty.
    const sent = toUmrSentences(this.graph)[sentenceIndex - 1];
    return typeof sent?.rawGraph === 'string' ? sent.rawGraph : '';
  }

  /**
   * One node renamed in the text, or null. A variable typed over is a rename
   * when exactly one goes and one arrives and they are plainly the same node:
   * the same concept, hanging under the same parents by the same relations,
   * or both the sentence's root. Anything less clear-cut stays a delete and a
   * create, which is what the status line warns about.
   */
  _renameIn(sentence, parsed, written) {
    const gone = sentence.nodes.filter((n) => written.has(n.id) && !parsed.nodes.has(n.var));
    const fresh = [...parsed.nodes.keys()].filter((v) => !sentence.nodes.some((n) => n.var === v));
    if (gone.length !== 1 || fresh.length !== 1) return null;
    const node = gone[0];
    const to = fresh[0];
    if (parsed.nodes.get(to)?.concept !== node.concept) return null;
    // A node that is its own parent (a `:quote` edge to itself) is written
    // under its own name on both sides, old and new, so it stands as one
    // placeholder that the rename does not change.
    const SELF = '(self)';
    const oldParents = new Set(
      node.in
        .filter((e) => this.node(e.source)?.sentence === sentence.index)
        .map((e) => `${e.role} ${e.source === node.id ? SELF : this.node(e.source).var}`),
    );
    const newParents = new Set();
    parsed.nodes.forEach((parent, v) => {
      parent.children.forEach((child) => {
        if (child.kind === 'node' && child.value === to) {
          newParents.add(`${child.rel} ${v === to ? SELF : v}`);
        }
      });
    });
    const same =
      oldParents.size === newParents.size && [...oldParents].every((k) => newParents.has(k));
    if (!same) return null;
    // A parentless node is the root or nothing: renaming the root is a
    // rename, renaming a loose fragment's head is a guess. An edge to itself
    // makes no node a parent.
    const parents = [...oldParents].filter((k) => !k.endsWith(` ${SELF}`));
    if (!parents.length && !(node.root && parsed.root === to)) return null;
    return { nodeId: node.id, from: node.var, to };
  }

  /**
   * What applying a PENMAN text to a sentence would change: nodes matched by
   * variable, and one variable typed over read as a rename (`_renameIn`).
   * Returns `{ errors }` when the text does not parse, else the plan.
   */
  planPenman(sentenceIndex, text) {
    const sentence = this.sentence(sentenceIndex);
    if (!sentence) return { errors: [{ message: t('No such sentence.') }] };
    const parsed = parsePenman(text, { several: true });
    if (parsed.errors.length) return { errors: parsed.errors };
    // An empty text names no node, so every node goes, as any node missing
    // from the text does (the owner's ruling). Text that is not empty and
    // holds no graph is a mistake, not a deletion.
    if (!parsed.root && String(text).trim()) {
      return { errors: [{ message: t('The text has no graph.') }] };
    }
    // The text shows every node of the sentence, so every one is its to keep
    // or delete.
    const written = new Set(sentence.nodes.map((n) => n.id));
    const rename = this._renameIn(sentence, parsed, written);
    // The renamed node answers to its new name everywhere below, so the rest
    // of the plan reads as though it had always been called that.
    const nameOf = (node) => (node && rename && node.id === rename.nodeId ? rename.to : node?.var);
    const oldByVar = new Map(sentence.nodes.map((n) => [nameOf(n), n]));
    const newVars = new Set(parsed.nodes.keys());
    const plan = {
      create: [],
      delete: [],
      concept: [],
      attrs: [],
      edgesAdd: [],
      edgesDelete: [],
      orders: [],
      rename: rename ? [rename] : [],
      root: null,
    };
    parsed.nodes.forEach((node, v) => {
      const attrs = [];
      const edges = [];
      node.children.forEach((child, order) => {
        if (child.kind === 'node') edges.push({ role: child.rel, target: child.value, order });
        else attrs.push({ rel: child.rel, value: child.value, order });
      });
      const old = oldByVar.get(v);
      if (!old) {
        plan.create.push({ var: v, concept: node.concept, attrs, edges });
        return;
      }
      if (old.concept !== node.concept)
        plan.concept.push({ nodeId: old.id, var: v, from: old.concept, concept: node.concept });
      // With their places among the children: an attribute moved past an edge
      // is a change, and was once counted as applied without being stored.
      const attrKey = (a) => `${a.rel} ${a.value} @${a.order ?? 0}`;
      const oldAttrs = old.attrs.map(attrKey).join('\n');
      const nextAttrs = attrs.map(attrKey).join('\n');
      // Edges by (role, target variable): an edge with a new target or role
      // is a new edge, and the old one goes.
      const oldEdges = old.out
        .filter((e) => this.node(e.target)?.sentence === sentenceIndex)
        .map((e) => ({
          id: e.id,
          key: `${e.role} ${nameOf(this.node(e.target))}`,
          order: e.order,
        }))
        .sort((a, b) => a.order - b.order);
      // Each stored edge is one typed line: of two alike that an import
      // brought, one can be taken out.
      const typed = new Map();
      edges.forEach((e) => {
        const key = `${e.role} ${e.target}`;
        if (!typed.has(key)) typed.set(key, []);
        typed.get(key).push(e);
      });
      // A place that changed only because a child before it went, or came,
      // is a renumber, which is no one's edit. One that changed because the
      // children kept on both sides now stand in another order is a move,
      // and the person's, as a move on the canvas is.
      const bare = (list) => list.map((a) => `${a.rel} ${a.value}`).join('\n');
      const attrWord = (a) => `attr ${a.rel} ${a.value}`;
      const oldSeq = [
        ...oldEdges.map((e) => ({ word: `edge ${e.key}`, order: e.order })),
        ...old.attrs.map((a) => ({ word: attrWord(a), order: a.order ?? 0 })),
      ].sort((a, b) => a.order - b.order);
      const nextSeq = [
        ...edges.map((e) => ({ word: `edge ${e.role} ${e.target}`, order: e.order })),
        ...attrs.map((a) => ({ word: attrWord(a), order: a.order })),
      ].sort((a, b) => a.order - b.order);
      const inBoth = (seq, other) => {
        const words = new Set(other.map((c) => c.word));
        return seq.filter((c) => words.has(c.word)).map((c) => c.word);
      };
      const keptOld = inBoth(oldSeq, nextSeq);
      const keptNext = inBoth(nextSeq, oldSeq);
      const movedChild = (word) => keptOld.indexOf(word) !== keptNext.indexOf(word);
      const attrMoved = old.attrs.some((a) => movedChild(attrWord(a)));
      if (oldAttrs !== nextAttrs) {
        plan.attrs.push({
          nodeId: old.id,
          attrs,
          renumber: bare(old.attrs) === bare(attrs) && !attrMoved,
        });
      }
      oldEdges.forEach((e) => {
        const line = typed.get(e.key)?.shift();
        if (!line) plan.edgesDelete.push(e.id);
        else if (line.order !== e.order) {
          plan.orders.push({
            edgeId: e.id,
            order: line.order,
            moved: movedChild(`edge ${e.key}`),
          });
        }
      });
      [...typed.values()].flat().forEach((e) => {
        plan.edgesAdd.push({ sourceVar: v, role: e.role, targetVar: e.target, order: e.order });
      });
    });
    // A node the text no longer names goes.
    sentence.nodes.forEach((n) => {
      if (written.has(n.id) && !newVars.has(nameOf(n))) plan.delete.push(n.id);
    });
    // An edge into or out of a deleted node goes with it (the server's
    // cascade), and a second delete would be a 404.
    const gone = new Set(plan.delete);
    plan.edgesDelete = plan.edgesDelete.filter((id) => {
      const e = this.edge(id);
      return e && !gone.has(e.source) && !gone.has(e.target);
    });
    const oldRoot = nameOf(sentence.roots[0]);
    if (parsed.root !== oldRoot) plan.root = parsed.root;

    // What the canvas refuses, text mode refuses too: a new node's variable
    // malformed or taken elsewhere in the document, a concept, relation or
    // value the file cannot hold, a relation UMR does not have, and a new
    // edge closing a cycle through anything but a quote.
    const errors = [];
    // A graph kept as text is mended under its own names, whatever sentence
    // number they carry: IGT may have added or removed a sentence before it
    // since the import, and the relations held for it wait for those names.
    // The next open renumbers them with the rest (planRenumber).
    const keptNames = new Set();
    if (!sentence.nodes.length && typeof sentence.rawGraph === 'string') {
      for (const m of sentence.rawGraph.matchAll(KEPT_VARIABLE)) keptNames.add(m[1]);
    }
    [...plan.create.map((c) => c.var), ...plan.rename.map((r) => r.to)].forEach((v) => {
      const why = this._newVariableProblem(
        v,
        keptNames.has(v) ? null : sentenceIndex,
        sentenceIndex,
      );
      if (why) errors.push({ message: why });
    });
    // A relation is judged where it is written, as the canvas judges it: one
    // already stored on that node's attributes, or on that very edge, is
    // kept (an imported file may carry one UMR does not have), and one stored
    // only elsewhere in the sentence is not.
    parsed.nodes.forEach((node, v) => {
      const why = conceptProblem(node.concept);
      if (why) errors.push({ message: t('{label}: {error}', { label: v, error: why }) });
      const old = oldByVar.get(v);
      // The same relation twice, as the canvas refuses it, save as often as
      // it is stored already.
      const lines = new Map();
      node.children.forEach((child) => {
        if (child.kind !== 'node') return;
        const key = `${child.rel} ${child.value}`;
        lines.set(key, { child, count: (lines.get(key)?.count ?? 0) + 1 });
      });
      lines.forEach(({ child, count }) => {
        const stored = (old?.out ?? []).filter(
          (e) => e.role === child.rel && nameOf(this.node(e.target)) === child.value,
        ).length;
        if (count <= Math.max(1, stored)) return;
        errors.push({
          message: t('{source} {rel} {target} is already there.', {
            source: v,
            rel: child.rel,
            target: child.value,
          }),
        });
      });
      node.children.forEach((child) => {
        const edge =
          child.kind === 'node'
            ? old?.out.find(
                (e) => e.role === child.rel && nameOf(this.node(e.target)) === child.value,
              )
            : null;
        const at = edge
          ? { edgeId: edge.id }
          : child.kind !== 'node' && old
            ? { nodeId: old.id }
            : {};
        const bad =
          this.relationProblem(child.rel, at) ||
          (child.kind !== 'node'
            ? this.attrValueProblem(child.rel, child.value, at)
            : // An edge kept where it already stood under a value-only
              // relation (an import brought it) stays. A kept edge a new
              // concept puts there is refused like a new one.
              at.edgeId && nodeUnderAttributeProblem(child.rel, old.concept)
              ? null
              : nodeUnderAttributeProblem(child.rel, node.concept));
        if (bad) errors.push({ message: t('{label}: {error}', { label: v, error: bad }) });
      });
    });
    // Judged on the graph the text writes. A new edge between two nodes an
    // edge the text drops already joined, by a relation that is no cycle
    // role, is a relabel, as setRole has it: it keeps the cycle it stood in
    // and closes none (`:experiencer` to `:actor` under an `:actor-of`).
    // Each dropped edge relabels one new edge: a second one beside it is an
    // edge added, which addEdge refuses inside a cycle.
    const closing = new Set(cycleEdges(parsed).map((e) => e.join(' ')));
    const relabelled = new Map();
    plan.edgesDelete
      .map((id) => this.edge(id))
      .filter((e) => e && !CYCLE_ROLES.has(e.role))
      .forEach((e) => {
        const pair = `${nameOf(this.node(e.source))} ${nameOf(this.node(e.target))}`;
        relabelled.set(pair, (relabelled.get(pair) ?? 0) + 1);
      });
    const added = [
      ...plan.edgesAdd,
      ...plan.create.flatMap((c) =>
        c.edges.map((e) => ({ sourceVar: c.var, role: e.role, targetVar: e.target })),
      ),
    ];
    added.forEach((e) => {
      if (!closing.has(`${e.sourceVar} ${e.role} ${e.targetVar}`)) return;
      const pair = `${e.sourceVar} ${e.targetVar}`;
      if (relabelled.get(pair) > 0) relabelled.set(pair, relabelled.get(pair) - 1);
      else {
        errors.push({
          message: t('{rel} from {source} to {target} would close a cycle.', {
            rel: e.role,
            source: e.sourceVar,
            target: e.targetVar,
          }),
        });
      }
    });
    if (errors.length) return { errors };

    // What a deletion takes that the text does not show: a node's anchor and
    // its document-level relations. A variable renamed in the text is a new
    // node, so it loses them too.
    plan.losses = plan.delete
      .map((id) => this.node(id))
      .filter((n) => n && (n.aligned || n.docOut?.length || n.docIn?.length))
      .map((n) => ({
        var: n.var,
        anchored: !!n.aligned,
        relations: (n.docOut?.length || 0) + (n.docIn?.length || 0),
      }));

    // An empty text over a graph kept as text clears it: the text was the
    // whole of that graph.
    plan.clearKept =
      !String(text).trim() && !sentence.nodes.length && typeof sentence.rawGraph === 'string';

    const changes =
      (plan.clearKept ? 1 : 0) +
      plan.create.length +
      plan.delete.length +
      plan.rename.length +
      plan.concept.length +
      plan.attrs.length +
      plan.edgesAdd.length +
      plan.edgesDelete.length +
      plan.orders.length +
      (plan.root ? 1 : 0);
    return { ...plan, changes };
  }

  // What an apply to `sentence` does to the held relations (see applyPenman):
  // `heldTriples`, the rows to create, under pending ids, and `recordOps`,
  // the metadata ops on the records that held them. `idByVar` is the
  // sentence's names after the apply, new nodes included.
  _heldResolved(sentence, plan, idByVar) {
    const fresh = new Set(plan.create.map((c) => c.var));
    const gone = new Set(plan.delete);
    const elsewhere = new Map();
    this.graph.nodesById.forEach((n) => {
      if (n.constant || n.sentence === sentence.index || gone.has(n.id)) return;
      if (n.var && !elsewhere.has(n.var)) elsewhere.set(n.var, n.id);
    });
    const idOf = (name) =>
      idByVar.get(name) || elsewhere.get(name) || this.constantNode(name)?.id || null;
    const heldTriples = [];
    const opsByToken = new Map();
    const add = (tokenId, changes) =>
      opsByToken.set(tokenId, { ...opsByToken.get(tokenId), ...changes });
    // A relation held for a graph kept as text follows a node renamed here
    // and goes with one deleted here (`_heldAfter`).
    // A graph kept as text and cleared takes its names with it.
    const cleared = new Set();
    if (plan.clearKept) {
      for (const m of sentence.rawGraph.matchAll(KEPT_VARIABLE)) cleared.add(m[1]);
    }
    const after = this._heldAfter(
      [...plan.delete, ...plan.rename.map((r) => r.nodeId)],
      new Map(plan.rename.map((r) => [r.from, r.to])),
      cleared,
      plan.clearKept ? sentence.index : null,
    );
    (this.graph.records || []).forEach(({ id, record }) => {
      const had = Array.isArray(record.held) ? record.held : [];
      const held = after(had) ?? had;
      if (!held.length) {
        if (had.length) add(id, { held: undefined });
        return;
      }
      if (fresh.size) {
        const keep = held.filter((h) => {
          const source = idOf(h.source);
          const target = idOf(h.target);
          if (!source || !target || !(fresh.has(h.source) || fresh.has(h.target))) return true;
          heldTriples.push({
            id: pendingId(),
            source,
            target,
            value: h.rel,
            metadata: { [UMR_NAMESPACE]: { group: h.group } },
          });
          return false;
        });
        if (keep.length !== had.length || held !== had) {
          add(id, { held: keep.length ? keep : undefined });
        }
      } else if (held !== had) add(id, { held });
    });
    // The graph kept as text, mended or cleared: its text is no longer what
    // is kept.
    if (
      (fresh.size || plan.clearKept) &&
      !sentence.nodes.length &&
      typeof sentence.rawGraph === 'string'
    ) {
      add(sentence.recordToken, { rawGraph: undefined, rawAlignment: undefined });
    }
    return { heldTriples, recordOps: [...opsByToken].map(([id, c]) => [id, umrOps(c)]) };
  }

  /**
   * Apply a PENMAN text to a sentence as ONE operation. The whole plan shows
   * at once, new nodes and edges under pending ids, and is sent as one batch:
   * everything that needs no id made along the way (the renames, the
   * deletions, the concept, attribute, order and root changes, and the new
   * nodes' anchors), then the new nodes on their anchors by ref, then the new
   * edges on their nodes by ref. It lands whole or not at all. Only an apply
   * past one batch's ops goes as three requests in that order, and a failure
   * after the first says what stands. A new node is unaligned until anchored
   * on the canvas. Resolves to the number of changes, or false.
   *
   * It was a round trip per node, edge and patch, in series, under the
   * write lock: a 30-node graph pasted into text mode was about 90 of them.
   */
  async applyPenman(sentenceIndex, text) {
    const info = this.layerInfo;
    const sentence = this.sentence(sentenceIndex);
    const plan = this.planPenman(sentenceIndex, text);
    if (plan.errors) {
      this.refuse(plan.errors[0].message);
      return false;
    }
    if (!plan.changes) return 0;
    const label = msg('Failed to apply the text');
    if (!this._canWrite(label)) return false;
    // The sentence the text was written over, for a send again (below).
    const seen = this.penmanOf(sentenceIndex);

    const idByVar = new Map(sentence.nodes.map((n) => [n.var, n.id]));
    const L = this._layers(info);
    // Text mode is a person writing the graph, so it stamps like the
    // canvas: what it makes carries the create stamp, what it changes
    // carries the edit stamp (write-contract rule 3).
    const stamp = this.writer.createStamp;
    const editSpan = (spanId) => this._editStampOps(L.spans.find((x) => x.id === spanId)?.metadata);
    // Each patch writes only the keys of the `umr` namespace it changes, so
    // two patches of one node (an old root's attributes and its root mark)
    // cannot undo each other. A node whose concept the text types over takes
    // its stamp from that change alone, sent after these: an edit stamp
    // before it would leave a verifier's confirmation on a value that is now
    // theirs.
    const retyped = new Set(plan.concept.map((c) => c.nodeId));
    const umrPatchFor = (spanId, changes) => [
      ...umrOps(changes),
      ...(retyped.has(spanId) ? [] : editSpan(spanId)),
    ];
    const valueSpan = (spanId) =>
      this._valueEditStampOps(L.spans.find((x) => x.id === spanId)?.metadata);
    const gone = new Set(plan.delete);

    // Every change to what is already there, as the metadata ops, value
    // updates and deletes pass 1 sends, in the order it sends them.
    const spanOps = []; // [spanId, ops]
    const spanValues = []; // [spanId, value, stamp ops]
    const relationOps = []; // [relationId, ops]
    // A variable typed over: the node keeps its anchor, its edges and its
    // document-level relations, and answers to the new name from here on.
    for (const r of plan.rename) {
      spanOps.push([r.nodeId, umrPatchFor(r.nodeId, { var: r.to })]);
      idByVar.delete(r.from);
      idByVar.set(r.to, r.nodeId);
    }
    // Deletes next, so a variable given to a new node is free.
    const deletedTokens = plan.delete.flatMap((id) => this.node(id).tokenIds);
    plan.delete.forEach((id) => {
      const n = this.node(id);
      if (n) idByVar.delete(n.var);
    });
    // The root moves: the old marks come off first, so no two nodes wear
    // one, whether the new root is made below or was there already.
    if (plan.root) {
      const renamed = new Map(plan.rename.map((r) => [r.nodeId, r.to]));
      sentence.nodes
        .filter((n) => n.root && (renamed.get(n.id) ?? n.var) !== plan.root && !gone.has(n.id))
        .forEach((o) => spanOps.push([o.id, umrPatchFor(o.id, { root: undefined })]));
    }
    // A concept typed over is no longer the one its vocabulary entry gave,
    // so the node forgets the entry, as a concept typed on the canvas does
    // (setConcept): the entry check would otherwise say the entry changed.
    for (const c of plan.concept) {
      const had = umrOf(L.spans.find((x) => x.id === c.nodeId)).entry;
      spanValues.push([
        c.nodeId,
        c.concept,
        [...(had ? umrOps(entryRecord(null)) : []), ...valueSpan(c.nodeId)],
      ]);
    }
    // A renumber moves a child's place and nothing else, so it carries no
    // stamp: an untouched machine edge or attribute stays unverified.
    for (const a of plan.attrs) {
      spanOps.push([
        a.nodeId,
        a.renumber ? umrOps({ attrs: a.attrs }) : umrPatchFor(a.nodeId, { attrs: a.attrs }),
      ]);
    }
    // An edge's place likewise: a renumber carries no stamp, a move does.
    for (const o of plan.orders) {
      const stamp = o.moved ? this._editStampOps(this.edge(o.edgeId)?.metadata) : [];
      relationOps.push([o.edgeId, [...umrOps({ order: o.order }), ...stamp]]);
    }
    // The root the text names, when it is a node that was already there: a
    // new one carries the mark in its own metadata.
    if (plan.root && !plan.create.some((c) => c.var === plan.root)) {
      const rootId = idByVar.get(plan.root);
      if (rootId) spanOps.push([rootId, umrPatchFor(rootId, { root: true })]);
    }

    // A sentence the import kept as text keeps its alignment block too.
    // Mending the graph here is the first time anything can be anchored to
    // it, and the block is written no longer once the sentence has nodes, so
    // its words would be lost with it.
    const kept = sentence.nodes.length ? null : sentence.rawAlignment;
    const keptWords = kept ? readAlignment(kept) : null;
    // The words the kept block gives a variable, as anchor pieces: none for
    // a variable it aligns to nothing (`0-0`) or does not name.
    // With them, the ids of those words, which an aligned node records
    // (planWordSplits).
    const keptPieces = (v) => {
      const ranges = keptWords?.get(v) || [];
      const pieces = [];
      ranges.forEach(([a, b]) => {
        const first = sentence.words[a - 1];
        const last = sentence.words[b - 1];
        if (first && last && a <= b) pieces.push({ begin: first.begin, end: last.end });
      });
      return { pieces, ids: wordsUnder(pieces, sentence.words) };
    };
    // The new nodes, each on its own new anchor pieces.
    const newNodes = plan.create.map((c) => {
      // Unaligned, like every node text mode makes unless the file it is
      // mending said which words it covers: only then does it record its
      // sentence (see _reconcile), since the record is what says a node is
      // aligned to nothing, whatever its anchor covers.
      const { pieces: words, ids } = keptPieces(c.var);
      const meta = { var: c.var, attrs: c.attrs };
      if (!words.length) meta.sentence = sentence.tokenId;
      else meta.words = ids;
      if (plan.root === c.var) meta.root = true;
      const node = {
        id: pendingId(),
        pieces: this._pendingPieces(
          words.length
            ? [...words, holdFor(words, sentence)].filter(Boolean)
            : this.piecesFor(sentence, []),
        ),
        value: c.concept,
        metadata: { ...stamp, [UMR_NAMESPACE]: meta },
      };
      idByVar.set(c.var, node.id);
      return node;
    });
    // The new edges, now that both ends have ids.
    const newEdges = [];
    [
      ...plan.edgesAdd,
      ...plan.create.flatMap((c) =>
        c.edges.map((e) => ({
          sourceVar: c.var,
          role: e.role,
          targetVar: e.target,
          order: e.order,
        })),
      ),
    ].forEach((e) => {
      const source = idByVar.get(e.sourceVar);
      const target = idByVar.get(e.targetVar);
      if (!source || !target) {
        console.warn('applyPenman: an edge lost its end', e);
        return;
      }
      newEdges.push({
        id: pendingId(),
        source,
        target,
        value: e.role,
        metadata: { ...stamp, [UMR_NAMESPACE]: { order: e.order } },
      });
    });

    // The relations the import held for a graph kept as text (sentenceGraph
    // `held`), made real now that this apply defines a name they wait for,
    // and taken off the sentence that held them. Stored as the import stores
    // a triple: they are the file's, not this writer's. A graph mended here
    // also stops keeping its old text, which would otherwise come back if
    // the graph were emptied.
    const { heldTriples, recordOps } = this._heldResolved(sentence, plan, idByVar);

    this._applyRawPatch((next, infoNext) => {
      const layers = this._layers(infoNext);
      heldTriples.forEach((t) => layers.triples.push({ ...t }));
      const recordTokens = infoNext.nodeTokenLayer?.tokens || [];
      recordOps.forEach(([id, ops]) => {
        const token = recordTokens.find((x) => x.id === id);
        if (token) token.metadata = applyMetadataOps(token.metadata, ops);
      });
      spanOps.forEach(([id, ops]) => {
        const span = layers.spans.find((x) => x.id === id);
        if (span) span.metadata = applyMetadataOps(span.metadata, ops);
      });
      spanValues.forEach(([id, value, stampOps]) => {
        const span = layers.spans.find((x) => x.id === id);
        if (!span) return;
        span.value = value;
        if (stampOps.length) span.metadata = applyMetadataOps(span.metadata, stampOps);
      });
      relationOps.forEach(([id, ops]) => {
        const rel = layers.relations.find((x) => x.id === id);
        if (rel) rel.metadata = applyMetadataOps(rel.metadata, ops);
      });
      const edgesGone = new Set(plan.edgesDelete);
      infoNext.relationLayer.relations = layers.relations.filter((r) => !edgesGone.has(r.id));
      if (plan.delete.length) this._dropSpans(infoNext, plan.delete);
      const after = this._layers(infoNext);
      newNodes.forEach((n) => {
        n.pieces.forEach((p) => after.tokens.push({ ...p }));
        after.spans.push({
          id: n.id,
          tokens: n.pieces.map((p) => p.id),
          value: n.value,
          metadata: n.metadata,
        });
      });
      newEdges.forEach((e) => after.relations.push({ ...e }));
    });

    const client = this._client;
    return this._queueWrite(
      label,
      async () => {
        const ids = new Map();
        const pieces = newNodes.flatMap((n) => n.pieces);
        const nodeAt = new Map(newNodes.map((n, i) => [n.id, i]));
        // What changes or removes what is there.
        const queueChanges = (b) => {
          spanOps.forEach(([id, ops]) => b.spans.patchMetadata(settledId(id), ops));
          if (deletedTokens.length) b.tokens.bulkDelete(deletedTokens.map(settledId));
          for (const edgeId of plan.edgesDelete) b.relations.delete(settledId(edgeId));
          spanValues.forEach(([id, value, stampOps]) => {
            b.spans.update(settledId(id), value);
            if (stampOps.length) b.spans.patchMetadata(settledId(id), stampOps);
          });
          relationOps.forEach(([id, ops]) => b.relations.patchMetadata(settledId(id), ops));
        };
        // The new nodes' anchors, then the nodes on them by ref, always in
        // one request: no anchor is ever stored without its node.
        const queueNodes = (b) => {
          if (!newNodes.length) return { pieceOp: null, nodeOp: null };
          b.tokens.bulkCreate(
            pieces.map((p) => ({
              id: p.id,
              tokenLayerId: info.nodeTokenLayer.id,
              text: info.textLayer.text.id,
              begin: p.begin,
              end: p.end,
              ...(p.metadata ? { metadata: p.metadata } : {}),
            })),
          );
          const pieceOp = b.ref().$ref;
          let k = 0;
          b.spans.bulkCreate(
            newNodes.map((n) => ({
              id: n.id,
              spanLayerId: info.conceptLayer.id,
              tokens: n.pieces.map(() => b.ref(pieceOp, k++)),
              value: n.value,
              metadata: n.metadata,
            })),
          );
          return { pieceOp, nodeOp: b.ref().$ref };
        };
        // The new edges, the held relations made real, and the sentences
        // that held them, together: a held relation leaves its sentence only
        // as it is made. `nodeId` names either end.
        const queueEdges = (b, nodeId) => {
          const bulk = (list, layerId) => {
            b.relations.bulkCreate(
              list.map((e) => ({
                id: e.id,
                relationLayerId: layerId,
                source: nodeId(e.source),
                target: nodeId(e.target),
                value: e.value,
                metadata: e.metadata,
              })),
            );
            return b.ref().$ref;
          };
          const at = {
            edges: newEdges.length ? bulk(newEdges, info.relationLayer.id) : null,
            triples: heldTriples.length ? bulk(heldTriples, info.documentGraphLayer.id) : null,
          };
          recordOps.forEach(([id, ops]) => b.tokens.patchMetadata(settledId(id), ops));
          return at;
        };
        // The server's ids for `list`, the rows op `at` of `results` made.
        const adopt = (results, at, list, what) => {
          if (at == null) return;
          const made = createdIds(results[at]);
          if (made.length !== list.length) {
            throw new Error(
              // i18n-ignore: an invariant error, for developers
              `The server returned ${made.length} ${what} ids for ${list.length} ${what}s.`,
            );
          }
          list.forEach((x, i) => ids.set(x.id, made[i]));
        };
        const adoptEdges = (results, at) => {
          adopt(results, at.edges, newEdges, 'edge');
          adopt(results, at.triples, heldTriples, 'relation');
        };

        // One request whenever the apply fits in one, the nodes naming their
        // pieces and the edges their nodes by ref: it lands whole or not at
        // all.
        const opCount =
          spanOps.length +
          (deletedTokens.length ? 1 : 0) +
          plan.edgesDelete.length +
          spanValues.reduce((sum, [, , stampOps]) => sum + (stampOps.length ? 2 : 1), 0) +
          relationOps.length +
          (pieces.length ? 1 : 0) +
          (newNodes.length ? 1 : 0) +
          (newEdges.length ? 1 : 0) +
          (heldTriples.length ? 1 : 0) +
          recordOps.length;
        if (opCount <= MAX_BATCH_OPS) {
          let at = {};
          const results = await client.batched((b) => {
            queueChanges(b);
            const made = queueNodes(b);
            at = {
              ...made,
              ...queueEdges(b, (id) =>
                nodeAt.has(id) ? b.ref(made.nodeOp, nodeAt.get(id)) : settledId(id),
              ),
            };
          });
          adopt(results, at.pieceOp, pieces, 'anchor');
          adopt(results, at.nodeOp, newNodes, 'node');
          adoptEdges(results, at);
          this._settle(ids);
          return;
        }

        // Past one request's ops, it goes in three, and the refs cannot
        // cross from one to the next: the changes, then the new nodes with
        // their anchors, then the edges. A failure after the first says what
        // stands.
        const serverId = (id) => ids.get(id) || settledId(id);
        let stage = 'changes';
        try {
          await client.batched((b) => queueChanges(b));
          stage = 'nodes';
          if (newNodes.length) {
            let made = {};
            const secondPass = await client.batched((b) => {
              made = queueNodes(b);
            });
            adopt(secondPass, made.pieceOp, pieces, 'anchor');
            adopt(secondPass, made.nodeOp, newNodes, 'node');
          }
          stage = 'edges';
          if (newEdges.length || heldTriples.length || recordOps.length) {
            let at = {};
            const thirdPass = await client.batched((b) => {
              at = queueEdges(b, serverId);
            });
            adoptEdges(thirdPass, at);
          }
        } catch (error) {
          const partly = stage !== 'changes' || error?.committed > 0;
          // A lost answer is sent again from the top, under the same keys: the
          // requests that landed are answered from what they stored, and the
          // rest run (DocumentModel's `_queueWrite`).
          if (!partly || isUnknownOutcome(error)) throw error;
          const deletions = plan.delete.length + plan.edgesDelete.length;
          const counts = {
            deletions,
            changes: plan.changes - deletions - plan.create.length - plan.edgesAdd.length,
            nodes: newNodes.length,
            edges: newEdges.length + heldTriples.length,
          };
          throw Object.assign(new Error(partlyApplied(stage, counts)), {
            cause: error,
          });
        }
        this._settle(ids);
      },
      // i18n-ignore: an audit label
      `Apply text to sentence ${sentence?.number ?? sentenceIndex} (${countOf(plan.changes, 'change')})`,
      {
        // The text is the whole sentence: sent again on a later version, it
        // goes only while nobody else changed the sentence's graph (a node
        // renamed to a variable the text gives a new node, an edge that the
        // text's edges would close a cycle with) or its words. Refused, the
        // text is still in the box, so the refusal asks for it applied again
        // rather than redone.
        recheck: (fresh) =>
          (fresh.penmanOf(sentenceIndex) === seen &&
            this._sameWords(
              fresh,
              sentence,
              sentence.words.map((w) => w.id),
            )) ||
          Object.assign(new Error(t('Changed elsewhere. Apply your text again.')), {
            changedElsewhere: true,
          }),
      },
    ).then((ok) => (ok ? plan.changes : false));
  }
}
