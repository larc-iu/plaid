import { useEffect, useMemo, useRef, useState } from 'react';
import { FieldsManager } from './FieldsManager';
import { fieldKey } from '@/domain/fieldNames';
import { notifyError } from '@/utils/feedback';
import {
  readScope,
  readTokenizeNewText,
  TOKENIZE_NEW_TEXT_KEY,
  readShowMorphemes,
  hasMorphemeFields,
  SHOW_MORPHEMES_KEY,
  IGT_NAMESPACE,
  storedIgnoredTokens,
} from '@/domain/igtConfig';
import { lexiconFieldChoices } from '@/domain/lexiconField';
import { notSetUp } from '@ui/domain/setupGuard.js';
import { t } from '@ui/lib/i18n.js';
import { tagsetRefusal } from '@/domain/igtConstraints';
import { putRulesInForce } from './putRulesInForce.js';
import { RefusedValuesNotice } from './RefusedValuesNotice.jsx';
import { storedConfig } from '@ui/domain/configCells.js';
import { extractFields, layerKey, layersOf, saveFields } from '../../../domain/fieldsSave.js';
import {
  annotatedCounts,
  annotatedWordsQueries,
  newlyIgnoredForms,
  wordFormsQuery,
} from '@/domain/ignoredChange';

// `project` and `tagsetNames` come from AnnotationSettings, which holds the
// live project, so a tagset created in the section above shows up in the
// picker immediately.
export const FieldsSettings = ({
  project,
  projectId,
  client,
  tagsetNames = [],
  violations = {},
  onProjectUpdate,
  focusLanguage = null,
}) => {
  // The entry fields of the project's vocabularies, for each field's Lexicon
  // field.
  const lexiconChoices = useMemo(() => lexiconFieldChoices(project?.vocabs), [project?.vocabs]);

  // Read off the LIVE project rather than fetched once on mount, so the table
  // re-syncs whenever the project changes under it. The case that matters:
  // renaming a tagset in the section above repoints these fields on the
  // server, and a table still holding the old name wrote it straight back on
  // its next save, undoing the rename.
  const initialData = useMemo(() => extractFields(project), [project]);

  // One save or move at a time, each after the one before has settled. A save
  // reads the layers that exist and creates the missing ones, so two at once
  // (a second field added while the first is on its way) both made the first.
  const turnRef = useRef(Promise.resolve());
  // The values in use a closed list would refuse, from the last save not
  // made for them (`refusedBySave`), or null.
  const [refused, setRefused] = useState(null);
  // The notice says which values are not in a list. Once the tagsets change
  // (a value added to one) that is no longer known, so it goes, and the field
  // still shows the tagset it has.
  const tagsetsKey = JSON.stringify(project?.config?.igt?.tagsets ?? null);
  const tagsetsSeen = useRef(tagsetsKey);
  useEffect(() => {
    if (tagsetsSeen.current === tagsetsKey) return;
    tagsetsSeen.current = tagsetsKey;
    setRefused(null);
  }, [tagsetsKey]);
  const inTurn = (fn) => {
    const run = turnRef.current.then(fn, fn);
    turnRef.current = run.catch(() => {});
    return run;
  };

  // Save changes to the API. Every write of the save, a new field's layer and
  // its rules included, is one batch, so it lands whole or not at all
  // (domain/fieldsSave.js). A refusal is thrown to the manager, which puts the
  // table back, and handleError reads the project again so the table shows
  // what landed.
  const handleSaveChanges = (data) => inTurn(() => saveNow(data));
  const saveNow = async (data) => {
    // A save that sets a field's tagset states the tagsets this page read,
    // so one changed elsewhere since refuses it.
    await client.withOperation('Change the annotation fields', () =>
      saveFields(client, projectId, data, {
        tagsetsRead: storedConfig(project, IGT_NAMESPACE, 'tagsets'),
      }),
    );
    setRefused(null);
    // Every field's rules as the settings now want them, read after the
    // save: a tagset another maintainer changed while this save was on its
    // way reaches the fields this save pointed at it.
    await putRulesInForce(client, projectId);
    // The Tagsets section above reads which fields point at which tagset off
    // the project, and that is what gates its "Add values used in this
    // project" button. Without this, pointing a field at a tagset here left
    // that button disabled until a page reload. The save has landed by now,
    // so a reload that fails is not a failed save.
    await Promise.resolve(onProjectUpdate?.()).catch((err) =>
      console.error('Failed to reload the project:', err),
    );
  };

  // Move a field one place among the fields of its scope. Order lives on the
  // server (span layers have a display order), so this is a shift of the
  // layer, and the table re-syncs from the refreshed project. The arrows
  // used to reorder only the table and nothing else; a reload undid them.
  // A shift swaps the layer with the next one stored, listed here or not (the
  // sentence links' layer is not), so it goes past those before it takes the
  // listed neighbor's place.
  const handleMoveField = (field, direction) => inTurn(() => moveNow(field, direction));
  const moveNow = async (field, direction) => {
    const layers = layersOf(await client.projects.get(projectId));
    const layer = (layers?.managed || []).find((l) => layerKey(l) === fieldKey(field));
    const siblings = [layers?.primary, layers?.sentence, layers?.morpheme]
      .map((l) => l?.spanLayers || [])
      .find((l) => l.includes(layer));
    const step = direction === 'up' ? -1 : 1;
    const from = siblings ? siblings.indexOf(layer) : -1;
    let to = from + step;
    while (siblings?.[to] && !layers.managed.includes(siblings[to])) to += step;
    if (siblings?.[to]) {
      await client.batched((b) => {
        for (let i = from; i !== to; i += step) b.spanLayers.shift(layer.id, direction);
      });
    }
    await Promise.resolve(onProjectUpdate?.()).catch((err) =>
      console.error('Failed to reload the project:', err),
    );
  };

  // Count existing annotations in a field's span layer (one aggregate query).
  // null = unknown — the delete dialog warns accordingly.
  const handleCountFieldUsage = async (field) => {
    const layer = field
      ? (layersOf(project)?.managed || []).find((l) => layerKey(l) === fieldKey(field))
      : null;
    if (!layer) return 0; // no backing layer yet -> nothing to lose
    const res = await client.query({
      where: [['span', '?s', { layer: layer.id }]],
      return: { group: [], aggregates: [['count']] },
    });
    const n = res?.results?.[0]?.[0];
    return typeof n === 'number' ? n : null;
  };

  // How many words with values a change of the ignored-tokens rule hides
  // (`before` and `after` in the shape the manager edits), in two reads
  // (domain/ignoredChange.js): the project's word forms, read once and kept
  // for a minute, then the annotated words of only the forms the change newly
  // ignores. A form's count is kept with the forms, so typing a list asks
  // about each new entry once.
  const formsRef = useRef(null);
  const handleCountHiddenWords = async (before, after) => {
    const layers = layersOf(project);
    if (!layers) return 0;
    if (!formsRef.current || Date.now() - formsRef.current.at > 60_000) {
      const read = client.query(wordFormsQuery(layers.primary.id)).then((r) => r?.results || []);
      const entry = { at: Date.now(), read, counts: new Map() };
      formsRef.current = entry;
      read.catch(() => {
        if (formsRef.current === entry) formsRef.current = null;
      });
    }
    const entry = formsRef.current;
    const forms = newlyIgnoredForms(
      await entry.read,
      storedIgnoredTokens(before),
      storedIgnoredTokens(after),
    );
    const unknown = forms.filter((f) => !entry.counts.has(f));
    if (unknown.length) {
      const ids = (layer) =>
        (layer?.spanLayers || []).filter((l) => readScope(l.config)).map((l) => l.id);
      const queries = annotatedWordsQueries(
        {
          wordLayerId: layers.primary.id,
          morphLayerId: layers.morpheme?.id ?? null,
          wordSpanLayerIds: ids(layers.primary),
          morphSpanLayerIds: ids(layers.morpheme),
        },
        unknown,
      );
      const results = [];
      for (const q of queries) results.push((await client.query(q))?.results || []);
      for (const [form, n] of annotatedCounts(unknown, results)) entry.counts.set(form, n);
    }
    return forms.reduce((n, f) => n + (entry.counts.get(f) ?? 0), 0);
  };

  // "Tokenize new text" on the word layer, written over what this page read,
  // so a change saved elsewhere since is refused (409) rather than written
  // over.
  const tokenizeNewText = readTokenizeNewText(layersOf(project)?.primary?.config);
  const handleTokenizeNewTextChange = (next) =>
    inTurn(async () => {
      const primary = layersOf(project)?.primary;
      // i18n-ignore: console only
      if (!primary) throw new Error(notSetUp('No baseline text layer found in project'));
      await client.tokenLayers.setConfig(
        primary.id,
        IGT_NAMESPACE,
        TOKENIZE_NEW_TEXT_KEY,
        next,
        next ? 'Turn on “Tokenize new text”' : 'Turn off “Tokenize new text”',
        { expected: storedConfig(primary, IGT_NAMESPACE, TOKENIZE_NEW_TEXT_KEY) },
      );
      await Promise.resolve(onProjectUpdate?.()).catch((err) =>
        console.error('Failed to reload the project:', err),
      );
    });

  // "Enable morphemes" on the morpheme layer, written over what this page
  // read, as "Tokenize new text" is. Not offered without a morpheme layer,
  // which has nothing to show or hide. A morpheme field forces it on
  // (morphemesEnabled), and nothing is written for that.
  const morphemeLayer = layersOf(project)?.morpheme ?? null;
  const showMorphemes = readShowMorphemes(morphemeLayer?.config);
  const handleShowMorphemesChange = (next) =>
    inTurn(async () => {
      const morpheme = layersOf(project)?.morpheme;
      // i18n-ignore: console only
      if (!morpheme) throw new Error(notSetUp('No morpheme token layer found in project'));
      await client.tokenLayers.setConfig(
        morpheme.id,
        IGT_NAMESPACE,
        SHOW_MORPHEMES_KEY,
        next,
        next ? 'Turn on “Enable morphemes”' : 'Turn off “Enable morphemes”',
        { expected: storedConfig(morpheme, IGT_NAMESPACE, SHOW_MORPHEMES_KEY) },
      );
      await Promise.resolve(onProjectUpdate?.()).catch((err) =>
        console.error('Failed to reload the project:', err),
      );
    });

  // A refused save or move: say why, and read the project again, so the
  // table shows what the server holds rather than what was asked for.
  const handleError = (error) => {
    if (error?.refusedValues) setRefused(error.refusedValues);
    else notifyError(tagsetRefusal(error) ?? error, t('Not saved'));
    Promise.resolve(onProjectUpdate?.()).catch((err) =>
      console.error('Failed to reload the project:', err),
    );
  };

  // The two cards (Annotation Fields + Ignored Tokens) come from the manager
  // itself, so this wrapper adds nothing but a root: no outer card.
  return (
    <div>
      {refused && <RefusedValuesNotice fields={refused} className="mb-4 text-xs" />}
      <FieldsManager
        initialData={initialData}
        onSaveChanges={handleSaveChanges}
        onError={handleError}
        onCountFieldUsage={handleCountFieldUsage}
        onCountHiddenWords={handleCountHiddenWords}
        onMoveField={handleMoveField}
        tagsetNames={tagsetNames}
        lexiconChoices={lexiconChoices}
        violations={violations}
        projectId={projectId}
        showTitle={false}
        focusLanguage={focusLanguage}
        tokenizeNewText={tokenizeNewText}
        onTokenizeNewTextChange={handleTokenizeNewTextChange}
        showMorphemes={showMorphemes}
        morphemesForced={hasMorphemeFields(morphemeLayer)}
        onShowMorphemesChange={morphemeLayer ? handleShowMorphemesChange : undefined}
      />
    </div>
  );
};
