// The part of an importer that is not about its format.
//
// Four importers make a project from a file (FLEx, CLDF, ELAN, the archive).
// Around their own readers each one does the same three things, and each one
// used to do them in its own words:
//
//   setupDataFor        what it read, as the setup wizard's input, so the
//                       normal project setup makes the layers and vocabularies
//   resolveIgtTargets   the layers setup made, as the ids the engine writes to
//                       (those two, and the planners of new fields and
//                       orthographies, are in projectSetup.js)
//   createDocumentShell the document row, its baseline text, and the sentence
//                       partition over it
//   writeDocumentLayers its words, morphemes and annotations (FLEx), and
//   finishDocument      its recording
//
// They live here so a project-level fact learned by one importer is learned by
// all four, and so the rules under them — what `lang` means on a field, what
// "setup incomplete" reads like, why the sentence partition cannot be chunked
// — have one home. The format-shaped work (reading the file, naming fields,
// glosses, lexicons, media) stays in each importer.

import { createdIds, uuidv7, metadataOps } from '@larc-iu/plaid-client';
import { msg, t } from '@ui/lib/i18n.js';
import { bulkInChunks, withMintedIds } from '../domain/bulk.js';
import { convertedNote, prepareRecording } from '../domain/media/playableRecording.js';
import { mediaFailedNote, mediaUploadFailure } from './mediaUpload.js';
import { CHANNEL_SPEAKERS_KEY } from '../domain/media/channelSpeakers.js';

/**
 * One document's shell: the document row, its baseline text, and the sentence
 * partition over it. Everything else a document holds hangs off what this
 * returns (`{documentId, textId, sentenceIds}`); a document with an empty
 * body gets no text and no sentences, unless `keepEmptyText` asks for the text
 * row anyway (the archive does, for a document whose text was cleared: the
 * row is still there and may hold metadata and comments).
 *
 * `metadata` is the caller's. As a function it is given the id the document
 * is created under, which an import's mark names (stamps.js). `textMetadata` is the baseline
 * text's, if the source carries one; as a function it is called once the
 * document exists, which is what an engine that resolves references against
 * the new document needs. `onDocument` is told the new id as soon as there is
 * one, before anything is written under it, and is awaited.
 * `createTokens(specs)` answers the new ids and lets an engine route the call
 * through its own writer (the archive import rewrites references in metadata
 * as it goes); without it the partition is written straight. `onText` is told the new text's id before
 * anything is written on it. `tokenEdges`, where the tokens to come begin and
 * end, go with the text (plaid-client `texts.create`), for a body a token edge
 * keeps decomposed.
 */
export async function createDocumentShell({
  client,
  projectId,
  targets,
  name,
  metadata,
  body,
  tokenEdges = null,
  sentences,
  textMetadata = undefined,
  keepEmptyText = false,
  onDocument = null,
  onText = null,
  createTokens = null,
  progress = () => {},
  check = () => {},
}) {
  progress(msg('Creating document'));
  const id = uuidv7();
  // Names are unique in a project: a name another document holds becomes the
  // first free "Name (2)", which the server picks.
  const created = await client.documents.create(
    projectId,
    name,
    typeof metadata === 'function' ? metadata(id) : metadata,
    undefined,
    { id, freeName: true },
  );
  const documentId = created.id ?? created;
  await onDocument?.(documentId);
  if (!body?.length && !keepEmptyText) return { documentId, textId: null, sentenceIds: [] };

  check();
  progress(msg('Creating text'));
  const text = await client.texts.create(
    targets.textLayerId,
    documentId,
    body ?? '',
    typeof textMetadata === 'function' ? textMetadata() : textMetadata,
    undefined,
    { id: uuidv7(), ...(tokenEdges?.length ? { tokenEdges } : {}) },
  );
  const textId = text.id ?? text;
  onText?.(textId);

  check();
  progress(msg('Creating sentences'));
  // The sentence layer PARTITIONS the text, and the server checks that the
  // tokens tile the whole extent on every bulk call. So this one cannot be
  // chunked: a first chunk ending mid-text is rejected with "Partition must
  // end at the extent's end". A long text therefore holds the write lock for
  // one big transaction, which is the cost of the invariant.
  const specs = withMintedIds(
    sentences.map((s) => ({
      tokenLayerId: targets.sentenceLayerId,
      text: textId,
      begin: s.begin,
      end: s.end,
      ...(s.precedence != null ? { precedence: s.precedence } : {}),
      ...(s.metadata && Object.keys(s.metadata).length ? { metadata: s.metadata } : {}),
    })),
  );
  const sentenceIds = !specs.length
    ? []
    : createTokens
      ? await createTokens(specs)
      : createdIds(await client.tokens.bulkCreate(specs));
  return { documentId, textId, sentenceIds };
}

/**
 * A document's words, morphemes and annotations, under the text and sentences
 * `createDocumentShell` made. The importer hands them over in its own reading,
 * already normalized:
 *
 * - `words`: `{begin, end, metadata, spans, morphemes}`, where each morpheme is
 *   `{metadata, spans}`. A morpheme spans its whole word with a 1-based
 *   precedence. A word the source never segmented has no morphemes and gets NO
 *   row: its morpheme is the word, which derive synthesizes without storing it
 *   (domain/virtualMorpheme.js).
 * - `sentenceSpans[i]`: the spans on the i-th sentence.
 * - a span is `{layerId, value, metadata}`. One without a layer is not written.
 *
 * Empty metadata is not sent. Answers `{wordIds, morphemeIds}`, where
 * `morphemeIds[w][m]` is word w's m-th morpheme.
 */
export async function writeDocumentLayers({
  client,
  targets,
  textId,
  sentenceIds,
  sentenceSpans = [],
  words,
  check = () => {},
  progress = () => {},
}) {
  const withMetadata = (spec, metadata) =>
    metadata && Object.keys(metadata).length ? { ...spec, metadata } : spec;
  const createTokens = (specs) =>
    bulkInChunks(withMintedIds(specs), check, (part) => client.tokens.bulkCreate(part));

  check();
  progress(msg('Creating words'));
  const wordIds = await createTokens(
    words.map((w) =>
      withMetadata(
        { tokenLayerId: targets.wordLayerId, text: textId, begin: w.begin, end: w.end },
        w.metadata,
      ),
    ),
  );

  check();
  progress(msg('Creating morphemes'));
  const morphemes = words.flatMap((w, wi) =>
    (w.morphemes || []).map((m, mi) => ({ word: w, wi, mi, morpheme: m })),
  );
  const flatIds = await createTokens(
    morphemes.map(({ word, mi, morpheme }) =>
      withMetadata(
        {
          tokenLayerId: targets.morphemeLayerId,
          text: textId,
          begin: word.begin,
          end: word.end,
          precedence: mi + 1,
        },
        morpheme.metadata,
      ),
    ),
  );
  const morphemeIds = words.map(() => []);
  morphemes.forEach(({ wi, mi }, i) => {
    morphemeIds[wi][mi] = flatIds[i];
  });

  check();
  progress(msg('Creating annotations'));
  // The bulk endpoint requires every span in one call to share a layer.
  const byLayer = new Map();
  const add = (tokenId, spans) => {
    for (const { layerId, value, metadata } of spans || []) {
      if (!layerId || !tokenId) continue;
      if (!byLayer.has(layerId)) byLayer.set(layerId, []);
      byLayer
        .get(layerId)
        .push(withMetadata({ spanLayerId: layerId, tokens: [tokenId], value }, metadata));
    }
  };
  sentenceSpans.forEach((spans, si) => add(sentenceIds[si], spans));
  words.forEach((w, wi) => add(wordIds[wi], w.spans));
  morphemes.forEach(({ wi, mi, morpheme }) => add(morphemeIds[wi][mi], morpheme.spans));
  for (const specs of byLayer.values()) {
    await bulkInChunks(withMintedIds(specs), check, (part) => client.spans.bulkCreate(part));
  }
  return { wordIds, morphemeIds };
}

/**
 * A document's last write: its recording, if the person supplied one. A
 * failed upload is a warning that sends the person to the Media tab.
 *
 * `prepare` converts a recording no browser plays before it goes up (an ADPCM
 * WAV goes up as PCM), and refuses one it cannot convert.
 *
 * `tracks` (`[{file, offset, speaker}]`, two or more) are several recordings,
 * one per speaker, mixed by `mix` into one WAV with a channel each
 * (domain/media/mixRecordings.js) at `mixQuality`, uploaded, and followed by
 * `channelSpeakers` on the document, one entry per channel. Answers whether
 * a recording was uploaded.
 */
export async function finishDocument({
  client,
  documentId,
  name,
  media = null,
  tracks = null,
  mix = null,
  mixQuality = 'full',
  prepare = false,
  onProgress,
  progress = () => {},
  check = () => {},
  warnings,
  // Where a recording that did not go up is said, `warnings` if none.
  failures = warnings,
}) {
  const mixing = tracks?.length >= 2 && mix ? tracks : null;
  if (!media && !mixing) return false;
  check();
  try {
    let recording = { file: media, speakers: null };
    if (mixing) {
      recording = await mixedRecording(mixing, { mix, quality: mixQuality, progress });
    } else if (prepare) {
      const ready = await prepareRecording(media);
      if (ready.convertedFrom) {
        warnings?.push(convertedNote([{ name: ready.file.name, from: ready.convertedFrom }]));
      }
      if (ready.refused) {
        failures?.push(t('"{name}": {reason} Not uploaded.', { name, reason: ready.refused }));
      }
      recording.file = ready.refused ? null : ready.file;
    }
    if (!recording.file) return false;
    progress(msg('Uploading media'));
    await uploadRecording(client, documentId, name, { ...recording, onProgress });
    return true;
  } catch (err) {
    failures?.push(mediaFailedNote(name, await mediaUploadFailure(client, err)));
    return false;
  }
}

/**
 * Several recordings (`[{file, offset, speaker}]`) as the one to upload:
 * `{ file, speakers }`, the mix `mix` makes at `quality` and the speaker on
 * each of its channels. `progress(step)` is told what is happening.
 */
export async function mixedRecording(tracks, { mix, quality = 'full', progress = () => {} }) {
  progress(msg('Mixing recordings'));
  const file = await mix(
    tracks.map((t) => ({ file: t.file, offset: t.offset || 0 })),
    { quality, onProgress: progress },
  );
  return { file, speakers: tracks.map((t) => t.speaker || '') };
}

/**
 * Upload `file` as the document's recording, then `speakers` (the speaker on
 * each channel of a mix) as its channelSpeakers. The list comes after the
 * upload, so a failed upload leaves none behind.
 */
export async function uploadRecording(client, documentId, name, { file, speakers, onProgress }) {
  const audit = `Import media for ${name}`; // i18n-ignore: an audit message, stored on the server
  await client.documents.uploadMedia(documentId, file, audit, {
    onProgress: (bytes) =>
      onProgress?.({ phase: 'document', doc: name, step: msg('Uploading media'), bytes }),
  });
  if (speakers) {
    await client.documents.patchMetadata(
      documentId,
      metadataOps({ [CHANNEL_SPEAKERS_KEY]: speakers }),
      `Import speakers per channel for ${name}`, // i18n-ignore: an audit message, stored on the server
    );
  }
}
