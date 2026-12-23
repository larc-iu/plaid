// Mutation mixin: whole-word analysis copies (see domain/analysisMemory.js).
// Applies [{ wordTokenId, analysis }] proposals: the word's single default
// morpheme becomes the analysis's first slot, further slots are created, and
// vocab links + annotation spans are written for every slot, all with the
// stamp the caller gives: unconfirmed machine work for "Accept suggestions"
// (acceptSuggestions), an adopted guess for one word's accept
// (adoptWordAnalysis).
//
// One batch per chunk of words: the morphemes a copy makes, the patches, and
// the links and fields, the links and fields naming a morpheme made in the
// same batch by the batch's reference to its id. A chunk lands whole or not
// at all, so a refusal never leaves a word with its segmentation and without
// its glosses. What is written shows at once (_showAnalysesApply).

import {
  applyMetadataOps,
  isMachine,
  stampInferred,
  mergeMetadata,
  metadataOps,
  PROV,
  PROVENANCE_KEYS,
  createdId,
  createdIds,
} from '@larc-iu/plaid-client';
import { pendingId, settledId } from '@ui/domain/pendingIds.js';
import { analysisFor, personsForm, extractAnalysis, analysisSignature } from '../analysisMemory.js';
import { isVirtualMorphemeId } from '../virtualMorpheme.js';
import { shownWordLink } from '../wordLink.js';
import { EQUALS_BEFORE_KEY, EQUALS_TYPE_KEY } from './equalsRule.js';
import { PIECE_GAPS_KEY, pieceGapsOf } from '@ui/domain/pieces.js';
import { gapChangesOf } from './morphemeRows.js';
import { entryMorphTypesOf } from '../vocabLookup.js';
import { notSetUp } from '@ui/domain/setupGuard.js';
import { t, msg } from '@ui/lib/i18n.js';
import { writeLabel } from '../writeLabel.js';

// Entities per chunk. A chunk is one atomic batch, and the writes inside it go
// to the BULK endpoints, so its op count is a handful (one per entity kind,
// plus one per span layer) however many words it carries — what the budget
// bounds is the entities in one server transaction, and so how long it holds
// the single SQLite write lock against other writers.
const ANALYSIS_BATCH_BUDGET = 800;

// The "=" records a slot of an analysis writes with it (R47): the key of a
// "=" before it, and the rule's record while it names the type written.
const equalsWritten = (slot) => {
  const eq = slot.equals || {};
  return {
    ...(eq[EQUALS_BEFORE_KEY] ? { [EQUALS_BEFORE_KEY]: true } : {}),
    ...(eq[EQUALS_TYPE_KEY] != null && eq[EQUALS_TYPE_KEY] === slot.morphType
      ? { [EQUALS_TYPE_KEY]: eq[EQUALS_TYPE_KEY] }
      : {}),
  };
};

// The gap list a slot in several pieces writes with its form.
const gapsWritten = (slot) => (slot.gaps ? { [PIECE_GAPS_KEY]: slot.gaps } : {});

// The metadata ops that return a surviving default morpheme to a bare slot:
// no form, no gap list, no type, no provenance.
const RESET_MORPHEME_OPS = [
  'form',
  PIECE_GAPS_KEY,
  'morphType',
  EQUALS_TYPE_KEY,
  EQUALS_BEFORE_KEY,
  ...PROVENANCE_KEYS,
].map((key) => ({
  op: 'delete',
  path: [key],
}));

// Entities one word's copy writes: the default-morpheme patch, a create per
// extra morpheme, and a link + fields for every slot and the word. Words are
// packed into chunks by this, and a chunk boundary never falls inside a word.
const opsForWord = (p) => {
  const a = p.analysis || {};
  const slots = a.morphemes || [];
  let n = 1; // token patch for the default morpheme
  for (const s of slots) n += 1 + Object.keys(s.fields || {}).length; // link + fields per slot
  n += Math.max(0, slots.length - 1); // one create per extra morpheme
  n += 1 + Object.keys(a.word?.fields || {}).length; // word link + fields
  return n;
};

// Entities per atomic batch when stripping analyses (bulkReplaceAnalyses) is
// the ordinary bulk chunk: a chunk is at most five ops — a bulk delete per
// entity kind, one bulk metadata update, and the rare precedence fix — so
// what bounds it is the write-lock hold and not plaid-core's op cap.

// The vocabulary an entry is in, and the shape a document read gives a link's
// entry (id, layer, form), by item id (null when no loaded vocabulary has
// it), built once, and each vocabulary's entry types (entryMorphTypesOf)
// built when first asked.
// A whole document's plan looks up through these, never by a scan per word
// (Accept suggestions plans every word before anything shows).
const vocabHomes = (vocabularies) => {
  const homes = new Map();
  for (const vocab of Object.values(vocabularies || {})) {
    for (const item of vocab.items || []) {
      if (!homes.has(item.id)) {
        homes.set(item.id, {
          vocabId: vocab.id,
          snapshot: { id: item.id, layer: vocab.id, form: item.form },
        });
      }
    }
  }
  const types = new Map();
  return {
    home: (id) => (id ? (homes.get(id) ?? null) : null),
    typeOf: (vocabId, id) => {
      if (!types.has(vocabId))
        types.set(vocabId, entryMorphTypesOf(vocabularies[vocabId]?.items || []));
      return types.get(vocabId).get(id);
    },
  };
};

// What stripping a word's analysis deletes and resets, by kind. Deleting a
// morpheme cascades its own spans and links server-side, so only the word's
// and the surviving first morpheme's are collected (a double delete fails the
// batch). An unanalyzed word's morpheme is derived, with nothing stored to
// strip and an id the server has never seen, which sent refused the batch.
// `stored(id)` is the precedence a morpheme stores, null for none: derive
// numbers one storing none after the rest, so the derived number cannot tell
// whether a write is needed.
const storedPrecedences = (info) => {
  const byId = new Map(
    (info.morphemeTokenLayer?.tokens || []).map((m) => [m.id, m.precedence ?? null]),
  );
  return (id) => byId.get(id) ?? null;
};

const stripOf = (token, stored) => {
  const strip = { links: [], spans: [], morphs: [], patches: [], renumber: [], size: 0 };
  const collectAttached = (tok) => {
    if (tok.vocabItem?.linkId) strip.links.push(tok.vocabItem.linkId);
    for (const span of Object.values(tok.annotations || {})) {
      if (span?.id) strip.spans.push(span.id);
    }
  };
  collectAttached(token);
  const morphs = [...(token.morphemes || [])].sort(
    (a, b) => (a.precedence ?? 0) - (b.precedence ?? 0),
  );
  morphs.forEach((m, i) => {
    if (i > 0) {
      strip.morphs.push(m.id);
      return;
    }
    if (isVirtualMorphemeId(m.id)) return;
    collectAttached(m);
    strip.patches.push({ id: m.id, metadata: RESET_MORPHEME_OPS });
    // The apply path numbers created morphemes from 2, so the survivor must
    // sit at 1.
    if (stored(m.id) !== 1) strip.renumber.push(m.id);
  });
  strip.size =
    strip.links.length +
    strip.spans.length +
    strip.morphs.length +
    strip.patches.length +
    strip.renumber.length;
  return strip;
};

// Queue `strips` on batch `b`: one bulk delete per kind and one bulk
// metadata update, however many words. Order does not matter: what is
// collected hangs off the word and its surviving morpheme, never off a
// morpheme being deleted, so nothing is deleted twice.
const queueStrip = (b, strips) => {
  const all = (k) => strips.flatMap((w) => w[k]).map(settledId);
  const links = all('links');
  const spans = all('spans');
  const morphs = all('morphs');
  const patches = strips.flatMap((w) => w.patches).map((p) => ({ ...p, id: settledId(p.id) }));
  if (links.length) b.vocabLinks.bulkDelete(links);
  if (spans.length) b.spans.bulkDelete(spans);
  if (morphs.length) b.tokens.bulkDelete(morphs);
  if (patches.length) b.tokens.bulkUpdate(patches);
  // Precedence is a column, not metadata, and the bulk token update carries
  // metadata only, so the rare survivor that is not already first gets an op
  // of its own.
  all('renumber').forEach((id) => b.tokens.update(id, undefined, undefined, 1));
};

export const analysisCopyMutations = {
  // A person accepts the analysis the grid suggests for one word (Enter in
  // one of its gray cells, or the word's Ctrl/Cmd+Enter): written whole, with
  // the stamp an adopted guess gets (`stamp`, the writer's adoptStamp), in
  // one batch. What the word holds that this writer reviews (a tokenizer's
  // mark on the word token) is confirmed in the same batch, as the word's
  // accept confirms it. A word analyzed since the suggestion was drawn is
  // left alone. Returns true when written or nothing was left to write,
  // false on failure.
  async adoptWordAnalysis(wordTokenId, analysis, stamp, options = {}) {
    const todo = this._planAnalysisApply([{ wordTokenId, analysis }]);
    if (todo === false) return false;
    if (!todo.length) return true;
    const label = msg('Failed to accept word analysis');
    if (!this._canWrite(label)) return false;
    const confirm = this.writer.confirmFragment();
    const plan = this._planAnalysesApply(todo, stamp);
    // Its morpheme's own mark, unless the plan writes over it, and the
    // expressions the word is in, as the word's accept does.
    const patched = new Set(plan.words.filter((w) => w.patch).map((w) => w.m0Id));
    const { tokenIds } = this._reviewableIdsOf([todo[0].token], options);
    const reviewed = tokenIds.filter((id) => !patched.has(id));
    const links = this._reviewableMweLinkIdsOf(todo[0].token);
    this._showAnalysesApply(plan);
    if (reviewed.length || links.length) {
      const tokenSet = new Set(reviewed);
      const linkSet = new Set(links);
      this._applyRawPatch((next, info, vocabs) => {
        for (const layer of [info.primaryTokenLayer, info.morphemeTokenLayer]) {
          (layer?.tokens || []).forEach((tok) => {
            if (tokenSet.has(tok.id)) tok.metadata = mergeMetadata(tok.metadata, confirm);
          });
        }
        Object.values(vocabs || {}).forEach((v) =>
          (v.vocabLinks || []).forEach((l) => {
            if (linkSet.has(l.id)) l.metadata = mergeMetadata(l.metadata, confirm);
          }),
        );
      });
    }
    return this._queueWrite(
      label,
      async () => {
        const ids = new Map();
        await this._sendAnalysesChunk(plan.words, ids, (b) => {
          reviewed.forEach((id) => b.tokens.patchMetadata(settledId(id), metadataOps(confirm)));
          links.forEach((id) => b.vocabLinks.patchMetadata(settledId(id), metadataOps(confirm)));
        });
        this._settle(ids);
      },
      undefined,
      { kind: 'guess-adoption' },
    );
  },

  // The toolbar's "Accept suggestions": every analysis suggestion and every
  // link suggestion in the document, written as unconfirmed machine work in
  // one operation, the analyses as Auto-analyze's copy step wrote them, then
  // the links. `analyses` are [{ wordTokenId, analysis }], `links` [{
  // tokenId, vocabItemId }], each with its rule's source and provDetail. The
  // operation is a service run naming the copy rule when it writes any
  // analysis, else the link rule. Returns { analyses, links }, the counts
  // written, or false on failure. Nothing left to write opens no operation.
  async acceptSuggestions({ analyses = [], links = [], analysisRule, linkRule }) {
    const todo = this._planAnalysisApply(analyses);
    if (todo === false) return false;
    const linkStamp = stampInferred(linkRule.source, { detail: linkRule.detail });
    // A link whose entry is gone or whose token is linked by now takes none
    // (_planLinks).
    const wantedLinks = links;
    if (!todo.length && !wantedLinks.length) return { analyses: 0, links: 0 };
    const label = msg('Failed to accept suggestions');
    if (!this._canWrite(label)) return false;
    const plan = todo.length
      ? this._planAnalysesApply(
          todo,
          stampInferred(analysisRule.source, { detail: analysisRule.detail }),
        )
      : { words: [] };
    const { ids: planned, creates } = this._planMorphemes(
      wantedLinks.map((l) => l.tokenId),
      undefined,
      { stamp: linkStamp },
    );
    const linkPlan = this._planLinks(
      wantedLinks.map((l, i) => ({
        tokenId: planned[i],
        vocabItemId: l.vocabItemId,
        metadata: linkStamp,
      })),
      creates,
    );
    if (!plan.words.length && !linkPlan.links.length) return { analyses: 0, links: 0 };
    this._showAnalysesApply(plan);
    if (linkPlan.links.length) {
      this._applyRawPatch((next, info, vocabs) => this._showLinks(info, vocabs, linkPlan));
    }
    const ok = await this._queueWrite(
      label,
      async () => {
        await this._sendAnalysesApply(plan);
        if (!linkPlan.links.length) return;
        const got = new Map();
        let morphemes;
        let readLinks;
        const results = await this._client.batched(async (b) => {
          morphemes = this._queueMorphemes(b, linkPlan.creates);
          readLinks = this._queueLinks(b, linkPlan, morphemes.tokenRef);
        });
        morphemes.read(results, got);
        readLinks(results, got);
        this._settle(got);
      },
      undefined,
      {
        kind: 'service-run',
        ref: plan.words.length ? analysisRule.ref : linkRule.ref,
      },
    );
    return ok ? { analyses: plan.words.length, links: linkPlan.links.length } : false;
  },

  // "Analyze every ‹again› in this text like this", from the popover: one
  // word's analysis onto other words nobody has analyzed. A person pointed at
  // the analysis and asked for it, so it lands as their work (the writer's
  // create stamp: nothing for a verifier), as a re-analyze does. Words that
  // stopped being unanalyzed since the row was drawn are skipped. `confirm`
  // names the words the analysis came from: asking for it to be spread is
  // endorsing it, so they stop reading as somebody else's guess while their
  // copies read as this person's work. Returns the number of words written
  // (false on failure). `morphemes` false confirms nothing on a morpheme,
  // for an editor that hides them (the analysis then carries none either).
  async applyAnalysisToWords(wordTokenIds, analysis, { confirm = [], morphemes = true } = {}) {
    const todo = this._planAnalysisApply(
      (wordTokenIds || []).map((wordTokenId) => ({ wordTokenId, analysis })),
    );
    if (todo === false) return false;
    if (!todo.length) return 0;
    const label = msg('Failed to analyze words');
    if (!this._canWrite(label)) return false;
    const plan = this._planAnalysesApply(todo, this.createStamp || {});
    this._showAnalysesApply(plan);
    const confirmed = this._showConfirm(confirm, { morphemes });
    const ok = await this._queueWrite(label, async () => {
      await this._sendAnalysesApply(plan);
      if (confirmed) {
        await this._client.batched(async (b) => {
          this._sendConfirm(b, confirmed);
        });
      }
    });
    return ok ? todo.length : false;
  },

  // Bulk Edit's "re-analyze every occurrence": REPLACE each target word's
  // analysis with `analysis` (same shape as extractAnalysis), whatever it
  // carries now. Two phases under one operation: strip every link, span and
  // extra morpheme off the word (first morpheme reset to the healed default),
  // resync, then run the same apply path as a copy. A person chose this
  // analysis deliberately, so it lands as their work (the writer's create
  // stamp: nothing for a verifier), not as an unverified guess. Words already
  // carrying exactly the target analysis are skipped. Returns the number of
  // words changed (false on failure). `onLanded` is called with the ids of the
  // words of each batch once it is stored, so a caller answered false can tell
  // the words written before the refusal.
  async bulkReplaceAnalyses(proposals, { onLanded } = {}) {
    const targetSig = new Map();
    const targets = [];
    const already = [];
    for (const p of proposals || []) {
      const token = this.tokenLookup.get(p.wordTokenId);
      if (!token || !p.analysis) continue;
      let sig = targetSig.get(p.analysis);
      if (!sig) targetSig.set(p.analysis, (sig = analysisSignature(p.analysis)));
      const current = extractAnalysis(token);
      // Already carrying it: nothing to write, but this is one of the words
      // the person pointed at, so it stops reading as somebody else's guess.
      // An emptied form reads as the word's there, but it is still to be written.
      const emptied = token.morphemes.length === 1 && token.morphemes[0].metadata?.form === '';
      if (current && !emptied && analysisSignature(current) === sig) {
        already.push(p.wordTokenId);
        continue;
      }
      targets.push({ wordTokenId: p.wordTokenId, analysis: p.analysis, token });
    }
    if (!targets.length) return 0;

    // Chunks of words, each ONE batch holding their strip and their new
    // analysis, so a word is never left stripped and not re-analyzed. A
    // refusal stops the run where it is: the chunks before it landed whole,
    // and the caller re-plans the rest from a fresh read (bulkRunner.js).
    const chunks = [];
    let cur = [];
    let curSize = 0;
    const stored = storedPrecedences(this.layerInfo);
    for (const tok of targets) {
      const size = stripOf(tok.token, stored).size + opsForWord(tok);
      if (cur.length && curSize + size > ANALYSIS_BATCH_BUDGET) {
        chunks.push(cur);
        cur = [];
        curSize = 0;
      }
      cur.push(tok);
      curSize += size;
    }
    if (cur.length) chunks.push(cur);

    // What each chunk writes, and what is confirmed after them, planned and
    // shown at its first try: a send whose answer was lost is sent again as the
    // same request.
    const prepared = new Map();
    let confirmed;
    const prepare = (chunk) => {
      if (!prepared.has(chunk)) {
        // Planned on the document as it stands now, after the chunks before.
        const storedNow = storedPrecedences(this.layerInfo);
        const strips = chunk
          .map(({ wordTokenId }) => this.tokenLookup.get(wordTokenId))
          .filter(Boolean)
          .map((token) => stripOf(token, storedNow));
        this._showStrip(strips);
        // The words are now unanalyzed single-morpheme words, and take the
        // target as a copy would. No provenance stamp: human work.
        const todo = this._planAnalysisApply(
          chunk.map(({ wordTokenId, analysis }) => ({ wordTokenId, analysis })),
        );
        if (todo === false) throw new Error(notSetUp('Morpheme layer not configured'));
        const plan = this._planAnalysesApply(todo, this.createStamp || {});
        this._showAnalysesApply(plan);
        prepared.set(chunk, { strips, words: plan.words });
      }
      return prepared.get(chunk);
    };

    return (await this._queueWrite(msg('Failed to re-analyze words'), async () => {
      for (const chunk of chunks) {
        const { strips, words } = prepare(chunk);
        const ids = new Map();
        await this._sendAnalysesChunk(words, ids, (b) => queueStrip(b, strips));
        this._settle(ids);
        onLanded?.(chunk.map((c) => c.wordTokenId));
      }
      // The occurrences that already carried this analysis are what the
      // person chose it from: they are confirmed with the rest.
      if (already.length) {
        if (confirmed === undefined) confirmed = this._showConfirm(already);
        if (confirmed) await this._client.batched(async (b) => this._sendConfirm(b, confirmed));
        await this._reloadLanded();
      }
    }))
      ? targets.length
      : false;
  },

  // Revalidate copy proposals against the CURRENT derived state — proposals
  // may be stale (computed before an edit landed). Only still-unanalyzed
  // single-morpheme words proceed. Returns the todo list, or false (with the
  // error set) when the document has no morpheme layer to write into.
  _planAnalysisApply(proposals) {
    const info = this.layerInfo;
    if (!info.morphemeTokenLayer?.id || !info.primaryTextLayer?.text?.id) {
      this.refuse(notSetUp('Morpheme layer not configured'));
      return false;
    }
    const todo = [];
    for (const p of proposals || []) {
      const token = this.tokenLookup.get(p.wordTokenId);
      const analysis = token && p.analysis ? analysisFor(token, p.analysis) : null;
      if (!analysis || !(token.morphemes?.length === 1)) continue;
      todo.push({ ...p, analysis, token, m0: token.morphemes[0] });
    }
    return todo;
  },

  // A copy in three parts, so a person's "analyze every ‹x› like this" shows at
  // once: the plan (every piece under a pending id), the patch, and the send.
  // `_applyAnalysesImpl` runs all three, for the callers already inside a
  // send. `stamp` is the metadata merged into every created/patched piece
  // ({} for none).
  async _applyAnalysesImpl(todo, stamp) {
    const plan = this._planAnalysesApply(todo, stamp);
    this._showAnalysesApply(plan);
    await this._sendAnalysesApply(plan);
  },

  _planAnalysesApply(todo, stamp) {
    const info = this.layerInfo;
    const wordLayersByName = new Map((info.spanLayers?.word || []).map((l) => [l.name, l]));
    const morphLayersByName = new Map((info.spanLayers?.morpheme || []).map((l) => [l.name, l]));

    // Prediction extras (provenance convention): when the pieces carry a
    // provenance stamp (machine, or a contributor's), each copied span also
    // records the value it was given as provDetail.value and each copied
    // morpheme its segment as provDetail.form, what a contributor's later
    // edit is measured against. A verifier's correction clears it with every
    // other provenance key. A verifier's replace (empty stamp) records
    // nothing.
    // Links need nothing: the item id is the guess.
    const machine = !!stamp?.[PROV.key];
    const withDetail = (detail) =>
      machine ? { ...stamp, [PROV.detailKey]: { ...stamp[PROV.detailKey], ...detail } } : stamp;
    const stampValue = (value) => withDetail({ value });
    const stampForm = (form) => (form == null ? stamp : withDetail({ form }));
    const vocab = vocabHomes(this._vocabularies);

    // Every word here is unanalyzed by definition, so its first morpheme is
    // usually the one derive synthesized rather than a stored token: it is
    // made along with the rest, carrying the first slot's patch. Only where
    // the copy puts something on it, though: a precedent whose first slot
    // carries nothing (its analysis is all on the word) would otherwise store
    // a morpheme with every field derivable.
    const firstCarries = ({ token, analysis }) => {
      const slots = analysis.morphemes || [];
      const s0 = slots[0];
      if (slots.length > 1) return true;
      if (!s0) return false;
      return (
        (s0.form != null && s0.form !== token.content) ||
        s0.morphType != null ||
        !!vocab.home(s0.vocabItemId) ||
        Object.keys(s0.fields || {}).some((name) => morphLayersByName.has(name))
      );
    };
    const carries = todo.map(firstCarries);
    // The first morpheme is the copy's, so it carries the copy's stamp (a
    // machine copy makes a machine morpheme), never the requester's.
    const { ids: firstIds, creates: firstCreates } = this._planMorphemes(
      todo.map((p, i) => (carries[i] ? p.m0.id : null)),
      undefined,
      { stamp },
    );
    const createdFirst = new Map(firstCreates.map((c) => [c.id, c]));
    const stored = storedPrecedences(info);
    const words = [];
    todo.forEach((p, i) => {
      const m0Id = firstIds[i];
      if (carries[i] && !m0Id) return;
      const { token, analysis } = p;
      const word = {
        m0Id,
        create: createdFirst.get(m0Id) || null,
        patch: null,
        extra: [],
        renumber: false,
      };
      word.links = [];
      word.spans = [];
      // Empty values stored under a field the copy fills: a field holds one
      // value, so they go first, in the same batch.
      word.drop = [];
      const linkTo = (tokenId, vocabItemId, into) => {
        const found = vocab.home(vocabItemId);
        if (found) into.links.push({ id: pendingId(), tokenId, ...found, metadata: stamp });
      };
      // R2: a morpheme the copy links to an entry that goes by a type stores
      // none, so its slot is written without one (nor the "=" rule's record
      // of one). Linked to an untyped entry it keeps the "=" rule's type, as
      // a link does (mutations/vocab.js), and no other.
      const asWritten = (slot) => {
        if (!slot.vocabItemId || slot.morphType == null) return slot;
        const home = vocab.home(slot.vocabItemId);
        if (!home) return slot;
        const entryType = vocab.typeOf(home.vocabId, slot.vocabItemId);
        const fromEquals = slot.equals?.[EQUALS_TYPE_KEY] === slot.morphType;
        return entryType || !fromEquals ? { ...slot, morphType: null } : slot;
      };
      const spansOn = (tokenId, fields, layersByName, into, held = null) => {
        for (const [name, value] of Object.entries(fields || {})) {
          const layer = layersByName.get(name);
          if (!layer) continue;
          if (held?.[name]) word.drop.push(held[name].id);
          into.spans.push({
            id: pendingId(),
            layerId: layer.id,
            tokenId,
            value,
            metadata: stampValue(value),
          });
        }
      };
      const slots = analysis.morphemes || [];
      const s0 = carries[i] && slots[0] ? asWritten(slots[0]) : null;
      // First slot reuses the default morpheme. Only stamp the token when the
      // copy actually changes its segmentation-tier data (form/morphType):
      // links/spans carry their own provenance.
      if (s0) {
        const patch = {};
        // An emptied form stands for the word's own, and is written back as it.
        const own = p.m0.metadata?.form ?? token.content;
        if (s0.form != null && s0.form !== own) patch.form = s0.form;
        // A form a person typed keeps its own provenance, which covers the
        // type too: a machine's copy leaves the type out, since its mark would
        // let the next machine respell the form. A person's stamps it as a
        // type set by hand does (setMorphemeType).
        const typed = !!personsForm(p.m0.metadata);
        if (!typed) {
          if (s0.gaps) Object.assign(patch, gapsWritten(s0));
          else if (pieceGapsOf(p.m0.metadata)) patch[PIECE_GAPS_KEY] = null;
        }
        if (!typed || !isMachine(stamp)) {
          if (s0.morphType != null) patch.morphType = s0.morphType;
          Object.assign(patch, equalsWritten(s0));
        }
        const mark = !typed
          ? stampForm(s0.form)
          : Object.keys(patch).length
            ? this.editStamp(p.m0.metadata)
            : null;
        const merged = { ...patch, ...mark };
        if (Object.keys(merged).length && (Object.keys(patch).length || slots.length > 1)) {
          if (word.create) word.create.metadata = { ...word.create.metadata, ...merged };
          else word.patch = merged;
        }
        linkTo(m0Id, s0.vocabItemId, word);
        spansOn(m0Id, s0.fields, morphLayersByName, word, p.m0.annotations);
      }
      // A stored first morpheme storing anything but 1 reads after the slots
      // made from 2, or ties with one (none reads last, R4-1-2), so it takes
      // slot 1 in the same batch.
      word.renumber = slots.length > 1 && !word.create && stored(m0Id) !== 1;
      // Remaining slots: new morphemes, with their own links and fields.
      slots
        .slice(1)
        .map(asWritten)
        .forEach((slot, j) => {
          const m = {
            id: pendingId(),
            begin: token.begin,
            end: token.end,
            precedence: j + 2,
            metadata: {
              ...(slot.form != null ? { form: slot.form } : {}),
              ...gapsWritten(slot),
              ...(slot.morphType != null ? { morphType: slot.morphType } : {}),
              ...equalsWritten(slot),
              ...stampForm(slot.form),
            },
            links: [],
            spans: [],
          };
          linkTo(m.id, slot.vocabItemId, m);
          spansOn(m.id, slot.fields, morphLayersByName, m);
          word.extra.push(m);
        });
      // Word-level link + fields.
      linkTo(token.id, analysis.word?.vocabItemId, word);
      spansOn(token.id, analysis.word?.fields, wordLayersByName, word, token.annotations);
      word.ops = opsForWord(p) + (word.renumber ? 1 : 0) + word.drop.length;
      words.push(word);
    });
    return { words };
  },

  _showAnalysesApply({ words }) {
    const textId = this.layerInfo.primaryTextLayer?.text?.id;
    this._applyRawPatch((next, info, vocabs) => {
      this._showMorphemes(info, words.map((w) => w.create).filter(Boolean));
      const layer = info.morphemeTokenLayer;
      const byId = new Map((layer.tokens || []).map((x) => [x.id, x]));
      const spanLayers = new Map(
        [...(info.spanLayers?.word || []), ...(info.spanLayers?.morpheme || [])].map((x) => [
          x.id,
          x,
        ]),
      );
      const dropped = new Set(words.flatMap((w) => w.drop));
      if (dropped.size) {
        spanLayers.forEach((sl) => {
          if (sl.spans) sl.spans = sl.spans.filter((s) => !dropped.has(s.id));
        });
      }
      words.forEach((w) => {
        if (w.patch || w.renumber) {
          const m = byId.get(w.m0Id);
          if (m && w.patch) m.metadata = mergeMetadata(m.metadata, w.patch);
          if (m && w.renumber) m.precedence = 1;
        }
        w.extra.forEach((m) =>
          layer.tokens.push({
            id: m.id,
            text: textId,
            begin: m.begin,
            end: m.end,
            precedence: m.precedence,
            metadata: m.metadata,
          }),
        );
        for (const owner of [w, ...w.extra]) {
          owner.links.forEach((l) => {
            const v = vocabs[l.vocabId];
            if (!v) return;
            if (!Array.isArray(v.vocabLinks)) v.vocabLinks = [];
            v.vocabLinks.push({
              id: l.id,
              tokens: [l.tokenId],
              vocabItem: l.snapshot,
              ...(Object.keys(l.metadata || {}).length ? { metadata: l.metadata } : {}),
            });
          });
          owner.spans.forEach((s) => {
            const sl = spanLayers.get(s.layerId);
            if (!sl) return;
            if (!Array.isArray(sl.spans)) sl.spans = [];
            sl.spans.push({
              id: s.id,
              tokens: [s.tokenId],
              value: s.value,
              ...(Object.keys(s.metadata || {}).length ? { metadata: s.metadata } : {}),
            });
          });
        }
      });
    });
  },

  // Show `strips` (stripOf) taken off the document: what the server does
  // with them, its cascades included.
  _showStrip(strips) {
    const gone = (k) => new Set(strips.flatMap((w) => w[k]));
    const links = gone('links');
    const spans = gone('spans');
    const morphs = gone('morphs');
    const reset = gone('patches').size
      ? new Set(strips.flatMap((w) => w.patches.map((p) => p.id)))
      : new Set();
    const renumber = gone('renumber');
    this._applyRawPatch((next, info, vocabs) => {
      const hangsOff = (tokens) => (tokens || []).some((tok) => morphs.has(tok));
      Object.values(vocabs || {}).forEach((v) => {
        if (!Array.isArray(v.vocabLinks)) return;
        v.vocabLinks = v.vocabLinks.filter((l) => !links.has(l.id) && !hangsOff(l.tokens));
      });
      for (const layer of [
        ...(info.spanLayers?.word || []),
        ...(info.spanLayers?.morpheme || []),
      ]) {
        if (!Array.isArray(layer.spans)) continue;
        layer.spans = layer.spans.filter((sp) => !spans.has(sp.id) && !hangsOff(sp.tokens));
      }
      const layer = info.morphemeTokenLayer;
      if (!layer || !Array.isArray(layer.tokens)) return;
      layer.tokens = layer.tokens.filter((m) => !morphs.has(m.id));
      layer.tokens.forEach((m) => {
        if (reset.has(m.id)) m.metadata = applyMetadataOps(m.metadata || {}, RESET_MORPHEME_OPS);
        if (renumber.has(m.id)) m.precedence = 1;
      });
    });
  },

  // A large unanalyzed document can emit far more than one batch's worth of
  // ops (this runs unattended from the auto-analysis pass). Words are packed
  // into chunks under the server cap; each chunk runs its own writes
  // atomically. Partial progress across chunks is fine: a copied word is no
  // longer unanalyzed, so it won't be silently re-targeted, and it keeps a
  // too-big copy from failing forever and re-triggering the pass on reload.
  async _sendAnalysesApply({ words }) {
    const ids = new Map();
    const chunks = [];
    let cur = [];
    let curOps = 0;
    for (const w of words) {
      if (cur.length && curOps + w.ops > ANALYSIS_BATCH_BUDGET) {
        chunks.push(cur);
        cur = [];
        curOps = 0;
      }
      cur.push(w);
      curOps += w.ops;
    }
    if (cur.length) chunks.push(cur);

    for (const chunk of chunks) await this._sendAnalysesChunk(chunk, ids);
    this._settle(ids);
  },

  // One chunk of a copy (`_planAnalysesApply`'s words) in one batch, after
  // whatever `before(b)` queues first: the default morphemes nobody had
  // stored, the new morphemes, the first morphemes' patches, then every link
  // and field, which name a morpheme made here by the batch's reference to
  // its id. A batch is one op per KIND, not per entity (spans one per layer,
  // since a bulk span create takes one layer), so a chunk of a hundred words
  // costs the same handful of server dispatches as a chunk of one. Records
  // the new ids in `ids`.
  async _sendAnalysesChunk(chunk, ids, before = null) {
    const info = this.layerInfo;
    const morphemeLayer = info.morphemeTokenLayer;
    const textId = info.primaryTextLayer?.text?.id;
    const extra = chunk.flatMap((w) => w.extra);
    const patches = chunk.filter((w) => w.patch);
    const owners = [...chunk, ...extra];
    const links = owners.flatMap((o) => o.links);
    const spans = owners.flatMap((o) => o.spans);
    const byLayer = new Map();
    spans.forEach((s) => {
      if (!byLayer.has(s.layerId)) byLayer.set(s.layerId, []);
      byLayer.get(s.layerId).push(s);
    });
    let first;
    let extraAt = null;
    let linksAt = null;
    const spansAt = [];
    const results = await this._client.batched(async (b) => {
      before?.(b);
      const drop = chunk.flatMap((w) => w.drop);
      if (drop.length) b.spans.bulkDelete(drop.map(settledId));
      first = this._queueMorphemes(b, chunk.map((w) => w.create).filter(Boolean));
      const extraRefs = new Map();
      if (extra.length) {
        b.tokens.bulkCreate(
          extra.map((m) => ({
            id: m.id,
            tokenLayerId: morphemeLayer.id,
            text: textId,
            begin: m.begin,
            end: m.end,
            precedence: m.precedence,
            metadata: m.metadata,
          })),
        );
        extraAt = b.ref().$ref;
        extra.forEach((m, k) => extraRefs.set(m.id, b.ref(extraAt, k)));
      }
      const tokenRef = (id) => extraRefs.get(id) ?? first.tokenRef(id);
      if (patches.length) {
        b.tokens.bulkUpdate(
          patches.map((w) => ({ id: settledId(w.m0Id), metadata: metadataOps(w.patch) })),
        );
      }
      // Precedence is a column the bulk update does not carry.
      chunk
        .filter((w) => w.renumber)
        .forEach((w) => b.tokens.update(settledId(w.m0Id), undefined, undefined, 1));
      if (links.length) {
        b.vocabLinks.bulkCreate(
          links.map((l) => ({
            id: l.id,
            vocabItem: settledId(l.snapshot.id),
            tokens: [tokenRef(l.tokenId)],
            metadata: l.metadata,
          })),
        );
        linksAt = b.ref().$ref;
      }
      for (const [layerId, specs] of byLayer) {
        b.spans.bulkCreate(
          specs.map((s) => ({
            id: s.id,
            spanLayerId: layerId,
            tokens: [tokenRef(s.tokenId)],
            value: s.value,
            metadata: s.metadata,
          })),
        );
        spansAt.push(b.ref().$ref);
      }
    });
    first.read(results, ids);
    if (extraAt != null) {
      const newIds = createdIds(results[extraAt]);
      extra.forEach((m, i) => ids.set(m.id, newIds[i]));
    }
    if (linksAt != null) {
      const linkIds = createdIds(results[linksAt]);
      links.forEach((l, i) => ids.set(l.id, linkIds[i]));
    }
    [...byLayer.values()].forEach((specs, j) => {
      const spanIds = createdIds(results[spansAt[j]]);
      specs.forEach((s, i) => ids.set(s.id, spanIds[i]));
    });
  },

  // Whether discardWordAnalysis would change anything on this word.
  canDiscardWord(wordTokenId, { morphemes = true, leave } = {}) {
    const token = this.tokenLookup.get(wordTokenId);
    return !!token && !!this._discardPlan(token, { morphemes, leave });
  },

  // Whether a morpheme holds a link or a value this writer does not review:
  // a person's work, which goes with the morpheme if the morpheme goes.
  _holdsKeptWork(m) {
    return (
      (!!m.vocabItem && !this.reviewableState(m.vocabItem.prov)) ||
      Object.values(m.annotations || {}).some((span) => span && !this.reviewable(span.metadata))
    );
  },

  // What discarding the word's proposal deletes, resets and renumbers, or
  // null for nothing. `leave` as in _reviewableIdsOf.
  _discardPlan(token, { morphemes, leave = new Set() }) {
    const linkIds = [];
    const spanIds = [];
    const morphIds = [];
    let resetFirst = null;
    const proposed = (m) => this.reviewable(m.metadata) && !leave.has(m.id);
    const collectAttached = (tok) => {
      if (this.reviewableState(tok.vocabItem?.prov) && !leave.has(`link:${tok.id}`))
        linkIds.push(tok.vocabItem.linkId);
      for (const span of Object.values(tok.annotations || {})) {
        if (span && this.reviewable(span.metadata) && !leave.has(span.id)) spanIds.push(span.id);
      }
    };
    collectAttached(token);
    linkIds.push(...this._reviewableMweLinkIdsOf(token));
    // Hidden, the link the word's chip shows from its only morpheme goes
    // with the word's own (shownWordLink), and the morpheme holding it is
    // reset as a proposed first morpheme is with morphemes shown. Its spans
    // stay: they are not shown.
    const shown = shownWordLink(token, morphemes);
    if (shown.tokenId !== token.id) {
      if (this.reviewableState(shown.vocabItem?.prov)) linkIds.push(shown.vocabItem.linkId);
      if (this.reviewable(token.morphemes[0].metadata)) resetFirst = shown.tokenId;
    }
    const morphs = [...(morphemes ? token.morphemes || [] : [])].sort(
      (a, b) => (a.precedence ?? 0) - (b.precedence ?? 0),
    );
    const survivors = [];
    morphs.forEach((m, i) => {
      if (i > 0 && proposed(m) && !this._holdsKeptWork(m)) {
        morphIds.push(m.id); // spans/links cascade with the token
        return;
      }
      survivors.push(m);
      collectAttached(m);
    });
    // Beside a machine morpheme that stays, a first one keeps its form.
    const [first, ...later] = survivors;
    if (first && proposed(first) && !later.some((m) => this.reviewable(m.metadata)))
      resetFirst = first.id;
    // From what each stores: one storing none reads in place but is numbered.
    const stored = storedPrecedences(this.layerInfo);
    const renumber = survivors
      .map((m, i) => ({ id: m.id, precedence: i + 1 }))
      .filter(({ id, precedence }) => !isVirtualMorphemeId(id) && stored(id) !== precedence);

    if (!linkIds.length && !spanIds.length && !morphIds.length && !resetFirst) return null;
    // A gap one of the deleted stood in is that much smaller.
    const gone = new Set(morphIds);
    const gaps = gapChangesOf(
      morphs.map((m) => ({ id: m.id, form: m.metadata?.form ?? '', metadata: m.metadata })),
      (id, piece) => !gone.has(id) && !(id === resetFirst && piece > 0),
    ).filter(({ id }) => id !== resetFirst);
    // A morpheme that stays keeps the type its entry gave it, as unlinking it
    // alone does (ruling Q1).
    const goneLinks = new Set(linkIds);
    const keepTypes = (token.morphemes || [])
      .filter(
        (m) =>
          m.vocabItem &&
          goneLinks.has(m.vocabItem.linkId) &&
          m.id !== resetFirst &&
          !morphIds.includes(m.id),
      )
      .map((m) => ({ id: m.id, type: this._morphemeEntryType(m) }))
      .filter((k) => k.type);
    return { linkIds, spanIds, morphIds, resetFirst, renumber, keepTypes, gaps };
  },

  // Discard every machine-unverified piece of one word's analysis at once —
  // the mirror of confirmWordAnalysis for a proposal that is wrong wholesale
  // (Ctrl/Cmd+Backspace in the editor). Machine links and spans on the word
  // and its surviving morphemes are deleted; machine morphemes after the
  // first are deleted outright (their spans/links cascade server-side, so
  // they are NOT queued separately — a double delete would fail the batch).
  // One that holds a person's link or value stays, with only its machine
  // links and values removed, and the first then keeps its form beside it.
  // Otherwise a proposed first morpheme is reset to the healed default state
  // (form, morphType and prov keys dropped). "Proposed" is what this writer
  // reviews (doc.reviewable: machine and contributed material for a
  // verifier, machine only for a contributor); everything else is left
  // alone, so a mixed word keeps its vouched-for parts; survivors are
  // renumbered so precedence stays gap-free. Ends with a reload (several
  // entity families change at once). No-op (true) when nothing is proposed.
  // `morphemes` false leaves every morpheme and what hangs off it alone, for
  // an editor that hides them: nothing is discarded that cannot be seen. The
  // one exception is the link the word's chip shows from its only morpheme
  // (shownWordLink), which is seen: it goes, and the morpheme that holds it is
  // reset as this discard resets a first morpheme with morphemes shown.
  async discardWordAnalysis(wordTokenId, { morphemes = true, leave } = {}) {
    const token = this.tokenLookup.get(wordTokenId);
    if (!token) {
      this.refuse(t('Word not found'));
      return false;
    }
    const plan = this._discardPlan(token, { morphemes, leave });
    if (!plan) return true;
    const { linkIds, spanIds, morphIds, resetFirst, renumber, keepTypes, gaps } = plan;
    const label = msg('Failed to discard word analysis');
    if (!this._canWrite(label)) return false;

    // The whole discard shows at once, the server's cascade included: a
    // deleted morpheme takes its spans and links with it.
    const goneTokens = new Set(morphIds);
    const goneSpans = new Set(spanIds);
    const goneLinks = new Set(linkIds);
    const precedenceOf = new Map(renumber.map((r) => [r.id, r.precedence]));
    const typeOf = new Map(keepTypes.map((k) => [k.id, k.type]));
    const gapsOf = new Map(gaps.map((g) => [g.id, g.change]));
    this._applyRawPatch((next, info, vocabs) => {
      const layer = info.morphemeTokenLayer;
      if (layer && Array.isArray(layer.tokens)) {
        layer.tokens = layer.tokens.filter((m) => !goneTokens.has(m.id));
        layer.tokens.forEach((m) => {
          if (m.id === resetFirst)
            m.metadata = applyMetadataOps(m.metadata || {}, RESET_MORPHEME_OPS);
          if (precedenceOf.has(m.id)) m.precedence = precedenceOf.get(m.id);
          if (typeOf.has(m.id)) m.metadata = { ...(m.metadata || {}), morphType: typeOf.get(m.id) };
          if (gapsOf.has(m.id)) m.metadata = mergeMetadata(m.metadata, gapsOf.get(m.id));
        });
      }
      for (const scope of ['word', 'morpheme']) {
        (info.spanLayers?.[scope] || []).forEach((sl) => {
          if (!Array.isArray(sl.spans)) return;
          sl.spans = sl.spans.filter(
            (s) => !goneSpans.has(s.id) && !(s.tokens || []).some((tok) => goneTokens.has(tok)),
          );
        });
      }
      Object.values(vocabs || {}).forEach((vocab) => {
        if (!Array.isArray(vocab.vocabLinks)) return;
        vocab.vocabLinks = vocab.vocabLinks.filter(
          (l) => !goneLinks.has(l.id) && !(l.tokens || []).some((tok) => goneTokens.has(tok)),
        );
      });
    });

    return this._queueWrite(label, () =>
      this._client.batched(async (b) => {
        linkIds.forEach((id) => b.vocabLinks.delete(settledId(id)));
        spanIds.forEach((id) => b.spans.delete(settledId(id)));
        morphIds.forEach((id) => b.tokens.delete(settledId(id)));
        if (resetFirst) {
          b.tokens.patchMetadata(settledId(resetFirst), RESET_MORPHEME_OPS);
        }
        keepTypes.forEach(({ id, type }) =>
          b.tokens.patchMetadata(settledId(id), [{ op: 'set', path: ['morphType'], value: type }]),
        );
        gaps.forEach(({ id, change }) =>
          b.tokens.patchMetadata(settledId(id), metadataOps(change)),
        );
        renumber.forEach(({ id, precedence }) =>
          b.tokens.update(settledId(id), undefined, undefined, precedence),
        );
      }),
    );
  },

  // Accept everything proposed on one word at once — the deliberate "this whole
  // word looks right" gesture (Ctrl/Cmd+Enter in the editor). Two kinds of
  // proposal, one gesture, because on screen they are both marked and the
  // annotator is vouching for the word either way:
  //   - material already stored that this writer reviews (the word's link +
  //     spans, each morpheme's token metadata, link and spans) merges the
  //     writer's confirm stamp: provConfirmed for a verifier, the contributed
  //     stamp for a contributor accepting a machine proposal;
  //   - `adoptions` are cells showing a guess, which is NOT stored at all (it
  //     is a placeholder computed from the linked entry or project precedent —
  //     see domain/glossGuess.js), so each becomes a new span written exactly
  //     as the single-cell adoption on plain Enter writes it. What a guess is
  //     stays the editor's business: an adoption is just
  //     { targetId, field, value, metadata }, where targetId is this word or
  //     one of its morphemes.
  // No-op (true) when there is nothing to confirm and nothing to adopt.
  // What this writer can confirm on `words` and their morphemes: the links,
  // the annotation spans and the tokens that are somebody else's unconfirmed
  // work. Morpheme tokens (a copied segmentation) AND the word token itself
  // (a tokenizer service stamps prov on word tokens) confirm together.
  // The multi-word expressions `word` is a member of (drawn in its sentence)
  // whose link this writer reviews: a word's review keys (accept and discard)
  // cover them as they cover the word's own link. Nothing else that confirms
  // a word does: an expression is no part of the word's analysis, so
  // spreading that analysis vouches for none (REV-HFV-2).
  _reviewableMweLinkIdsOf(word) {
    return (word?.mwePieces || [])
      .filter((p) => p && p.piece !== 'pass' && this.reviewableState(p.mwe?.prov))
      .map((p) => p.mwe.linkId);
  },

  // `morphemes` false leaves the words' morphemes out, all but the link a
  // word's chip shows from its only morpheme (shownWordLink) and that
  // morpheme's own provenance, which the link vouches for. `leave` names what
  // a minimized row holds, which is left out too: value and morpheme ids, and
  // `link:` with a token's id for its link.
  _reviewableIdsOf(words, { morphemes = true, leave = new Set() } = {}) {
    const spanIds = [];
    const tokenIds = [];
    const linkIds = [];
    const collectShownLink = (word) => {
      const shown = shownWordLink(word, false);
      if (shown.tokenId === word.id) return;
      if (this.reviewableState(shown.vocabItem?.prov)) linkIds.push(shown.vocabItem.linkId);
      if (this.reviewable(word.morphemes[0].metadata)) tokenIds.push(shown.tokenId);
    };
    const collect = (tok) => {
      if (this.reviewableState(tok.vocabItem?.prov) && !leave.has(`link:${tok.id}`))
        linkIds.push(tok.vocabItem.linkId);
      for (const span of Object.values(tok.annotations || {})) {
        if (span && this.reviewable(span.metadata) && !leave.has(span.id)) spanIds.push(span.id);
      }
      if (this.reviewable(tok.metadata) && !leave.has(tok.id)) tokenIds.push(tok.id);
    };
    for (const token of words) {
      if (!token) continue;
      collect(token);
      if (morphemes) for (const m of token.morphemes || []) collect(m);
      else collectShownLink(token);
    }
    return { spanIds, tokenIds, linkIds };
  },

  // Confirm what `wordTokenIds` carry of somebody else's unconfirmed work,
  // shown at once. Spreading an analysis is endorsing it, so the word it was
  // copied from stops reading as a guess while its copies read as this
  // person's own work. Answers what `_sendConfirm` sends, or null when there
  // is nothing to confirm.
  _showConfirm(wordTokenIds, options) {
    const words = (wordTokenIds || []).map((id) => this.tokenLookup.get(id)).filter(Boolean);
    if (!words.length) return null;
    const { spanIds, tokenIds, linkIds } = this._reviewableIdsOf(words, options);
    if (!spanIds.length && !tokenIds.length && !linkIds.length) return null;
    const confirm = this.writer.confirmFragment();
    const spanSet = new Set(spanIds);
    const tokenSet = new Set(tokenIds);
    const linkSet = new Set(linkIds);
    this._applyRawPatch((next, infoNext, vocabs) => {
      for (const layer of [infoNext.primaryTokenLayer, infoNext.morphemeTokenLayer]) {
        (layer?.tokens || []).forEach((tok) => {
          if (tokenSet.has(tok.id)) tok.metadata = mergeMetadata(tok.metadata, confirm);
        });
      }
      for (const scope of ['word', 'morpheme']) {
        (infoNext.spanLayers?.[scope] || []).forEach((sl) => {
          (sl.spans || []).forEach((s) => {
            if (spanSet.has(s.id)) s.metadata = mergeMetadata(s.metadata, confirm);
          });
        });
      }
      Object.values(vocabs || {}).forEach((vocab) => {
        (vocab.vocabLinks || []).forEach((l) => {
          if (linkSet.has(l.id)) l.metadata = mergeMetadata(l.metadata, confirm);
        });
      });
    });
    return { spanIds, tokenIds, linkIds, ops: metadataOps(confirm) };
  },

  _sendConfirm(b, { spanIds, tokenIds, linkIds, ops }) {
    tokenIds.forEach((id) => b.tokens.patchMetadata(settledId(id), ops));
    linkIds.forEach((id) => b.vocabLinks.patchMetadata(settledId(id), ops));
    spanIds.forEach((id) => b.spans.patchMetadata(settledId(id), ops));
  },

  // The adoptions an accept of this word writes now, resolved against the word
  // itself: the scope follows the target, a target outside the word or a
  // field with no layer writes nothing, and a cell that gained a value between
  // the render and the keypress is skipped rather than written over. A stored
  // EMPTY value is no value (the cell draws empty, with the guess in it, and
  // Enter there writes the guess over it), so the guess goes onto that span.
  // Each write carries the adoption it came from. `morphemes` false takes
  // none whose target is a morpheme.
  _wordAdoptionWrites(token, adoptions, { morphemes = true } = {}) {
    const writes = [];
    for (const adoption of adoptions) {
      const { targetId, field, value, metadata } = adoption;
      const target =
        targetId === token.id
          ? token
          : morphemes
            ? (token.morphemes || []).find((m) => m.id === targetId)
            : null;
      if (!target || !value) continue;
      const stored = target.annotations?.[field];
      if (stored?.id && (stored.value ?? '') !== '') continue;
      const scope = target === token ? 'word' : 'morpheme';
      const layer = (this.layerInfo.spanLayers?.[scope] || []).find((sl) => sl.name === field);
      if (!layer) continue;
      const spanId = stored?.id ?? null;
      writes.push({ layerId: layer.id, scope, targetId, value, metadata, spanId, adoption });
    }
    return writes;
  },

  // Which of `adoptions` confirmWordAnalysis(wordTokenId, adoptions) would
  // write now: what a caller that reports the answers counts as taken.
  wordAdoptionsWritten(wordTokenId, adoptions = [], options) {
    const token = this.tokenLookup.get(wordTokenId);
    if (!token) return [];
    const writes = this._wordAdoptionWrites(token, adoptions, options);
    const { ids } = this._planMorphemes(writes.map((w) => w.targetId));
    return writes.filter((w, i) => ids[i]).map((w) => w.adoption);
  },

  // `morphemes` false confirms and adopts nothing on a morpheme, for an
  // editor that hides them: the accept vouches only for what was shown.
  // `links` are link suggestions the word shows (autoLink.js), written in the
  // same batch: [{ targetId, vocabItemId, metadata }], the word or one of its
  // morphemes, each written only where there is still no link.
  async confirmWordAnalysis(wordTokenId, adoptions = [], options = {}) {
    const token = this.tokenLookup.get(wordTokenId);
    if (!token) {
      this.refuse(t('Word not found'));
      return false;
    }
    // One writer, one stamp: what it merges does not depend on the entity.
    const confirm = this.writer.confirmFragment();
    const confirmOps = metadataOps(confirm);
    const { spanIds, tokenIds, linkIds: own } = this._reviewableIdsOf([token], options);
    const linkIds = [...new Set([...own, ...this._reviewableMweLinkIdsOf(token)])];

    const writes = this._wordAdoptionWrites(token, adoptions, options);
    const suggested = this._wordLinkTargets(token, options);

    if (
      !spanIds.length &&
      !tokenIds.length &&
      !linkIds.length &&
      !writes.length &&
      !suggested.length
    )
      return true;
    const label = msg('Failed to accept word analysis');
    if (!this._canWrite(label)) return false;

    // An adoption can target the morpheme derive synthesized for a word
    // nobody has segmented, which is the ordinary case for a guessed gloss:
    // that morpheme is made too, once, for a gloss and a link alike. Each
    // adopted guess is a new span, or goes onto the stored empty one, and all
    // of it shows at once.
    const { ids: planned, creates } = this._planMorphemes([
      ...writes.map((w) => w.targetId),
      ...suggested.map((l) => l.targetId),
    ]);
    const targets = planned.slice(0, writes.length);
    const linkPlan = this._planLinks(
      suggested.map((l, i) => ({ ...l, tokenId: planned[writes.length + i] })),
    );
    const live = writes
      .map((w, i) => ({ ...w, targetId: targets[i], id: w.spanId ?? pendingId() }))
      .filter((w) => w.targetId);
    // A guess over a stored empty value is written onto that span, the rest
    // are new spans.
    const over = live.filter((w) => w.spanId);
    const fresh = live.filter((w) => !w.spanId);

    const spanSet = new Set(spanIds);
    const tokenSet = new Set(tokenIds);
    const linkSet = new Set(linkIds);
    this._applyRawPatch((next, infoNext, vocabs) => {
      this._showMorphemes(infoNext, creates);
      this._showLinks(infoNext, vocabs, linkPlan);
      for (const layer of [infoNext.primaryTokenLayer, infoNext.morphemeTokenLayer]) {
        (layer?.tokens || []).forEach((tok) => {
          if (tokenSet.has(tok.id)) tok.metadata = mergeMetadata(tok.metadata, confirm);
        });
      }
      for (const scope of ['word', 'morpheme']) {
        (infoNext.spanLayers?.[scope] || []).forEach((sl) => {
          (sl.spans || []).forEach((s) => {
            if (spanSet.has(s.id)) s.metadata = mergeMetadata(s.metadata, confirm);
          });
          over
            .filter((w) => w.layerId === sl.id)
            .forEach((w) => {
              const s = (sl.spans || []).find((x) => x.id === w.spanId);
              if (!s) return;
              s.value = w.value;
              if (w.metadata) s.metadata = mergeMetadata(s.metadata, w.metadata);
            });
          fresh
            .filter((w) => w.layerId === sl.id)
            .forEach((w) => {
              if (!Array.isArray(sl.spans)) sl.spans = [];
              sl.spans.push({
                id: w.id,
                tokens: [w.targetId],
                value: w.value,
                ...(w.metadata ? { metadata: w.metadata } : {}),
              });
            });
        });
      }
      Object.values(vocabs || {}).forEach((vocab) => {
        (vocab.vocabLinks || []).forEach((l) => {
          if (linkSet.has(l.id)) l.metadata = mergeMetadata(l.metadata, confirm);
        });
      });
    });

    // An accept that adopts a guess is a guess adoption in the audit log. One
    // that only confirms what is stored is a review.
    return this._queueWrite(
      label,
      async () => {
        // One batch: the morphemes an adopted guess needs, and the spans on
        // them, which name them by the batch's reference to their ids.
        const ids = new Map();
        let morphemes;
        let readLinks;
        const results = await this._client.batched(async (b) => {
          morphemes = this._queueMorphemes(b, creates);
          readLinks = this._queueLinks(b, linkPlan, morphemes.tokenRef);
          tokenIds.forEach((id) => b.tokens.patchMetadata(settledId(id), confirmOps));
          linkIds.forEach((id) => b.vocabLinks.patchMetadata(settledId(id), confirmOps));
          spanIds.forEach((id) => b.spans.patchMetadata(settledId(id), confirmOps));
          over.forEach((w) => {
            b.spans.update(settledId(w.spanId), w.value);
            if (w.metadata) b.spans.patchMetadata(settledId(w.spanId), metadataOps(w.metadata));
          });
          fresh.forEach((w) =>
            b.spans.create(
              w.layerId,
              [morphemes.tokenRef(w.targetId)],
              w.value,
              w.metadata || undefined,
              undefined,
              { id: w.id },
            ),
          );
        });
        morphemes.read(results, ids);
        readLinks(results, ids);
        // The span creates are the batch's last ops, in the order queued.
        const offset = results.length - fresh.length;
        fresh.forEach((w, i) => ids.set(w.id, createdId(results[offset + i])));
        this._settle(ids);
      },
      undefined,
      { kind: live.length || linkPlan.links.length ? 'guess-adoption' : 'review' },
    );
  },

  // The link suggestions a word's accept writes: those on the word itself or
  // on one of its morphemes (only on the word with morphemes hidden).
  _wordLinkTargets(token, { links = [], morphemes = true } = {}) {
    const own = new Set([token.id, ...(morphemes ? (token.morphemes || []).map((m) => m.id) : [])]);
    return links.filter((l) => own.has(l.targetId));
  },

  // Confirm ONE cell of a word as it is (plain Enter on it), the one-cell
  // counterpart of confirmWordAnalysis. `spanId` names a field's span in
  // `scope` ('word' or 'morpheme'), `morphemeId` a morpheme's form, whose
  // provenance is the morpheme token's own. The value stays and this writer's confirm stamp is
  // merged over it, by the same policy as the word accept (confirmStamp).
  // Nothing else on the word is touched. No-op (true) when the cell holds
  // nothing this writer reviews.
  async confirmWordCell({ scope = null, spanId = null, morphemeId = null } = {}) {
    const findSpan = (info) => {
      for (const sl of info.spanLayers?.[scope] || []) {
        const s = (sl.spans || []).find((x) => x.id === spanId);
        if (s) return { span: s, field: sl.name };
      }
      return null;
    };
    const findMorpheme = (info) =>
      (info.morphemeTokenLayer?.tokens || []).find((x) => x.id === morphemeId) ?? null;
    const found = spanId ? findSpan(this.layerInfo) : null;
    const entity = spanId ? found?.span : morphemeId ? findMorpheme(this.layerInfo) : null;
    const confirm = entity ? this.confirmStamp(entity.metadata) : null;
    if (!confirm) return true;
    const label = spanId
      ? writeLabel(msg('Failed to accept {field}'), { field: found.field })
      : msg('Failed to accept morpheme form');
    if (!this._canWrite(label)) return false;
    this._applyRawPatch((next, infoNext) => {
      const target = spanId ? findSpan(infoNext)?.span : findMorpheme(infoNext);
      if (target) target.metadata = mergeMetadata(target.metadata, confirm);
    });
    const ops = metadataOps(confirm);
    return this._queueWrite(
      label,
      () =>
        spanId
          ? this._client.spans.patchMetadata(settledId(spanId), ops)
          : this._client.tokens.patchMetadata(settledId(morphemeId), ops),
      undefined,
      { kind: 'review' },
    );
  },
};
