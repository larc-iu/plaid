import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Sparkles } from 'lucide-react';
import { TASKS, coerceParamValues, getParamSchema } from '@larc-iu/plaid-client';
import { notifySuccess, notifyError, notifyInfo, notifyWarning } from '@/utils/feedback';
import { useServiceRequest } from '@ui/hooks/useServiceRequest.js';
import { useServiceSpot } from '@ui/hooks/useServiceSpot.js';
import { ServiceRunDialog } from '@ui/components/services/ServiceRunDialog.jsx';
import { ServiceSteps } from '@ui/components/services/ServiceSteps.jsx';
import { morphemesEnabled } from '@/domain/igtConfig';
import { existingFields, fieldIdsOf, fieldNamesOf, fieldRolesOf } from '@/domain/fieldInventory';
import { writeRunRecord, clearRunRecord, holdRunPage } from '@ui/domain/runRecord.js';
import { reloadAfterRun } from '@ui/lib/runReload.js';
import { t, tc, listOf } from '@ui/lib/i18n.js';
import { useDocumentCtx } from '../contexts/DocumentContext.jsx';
import { runHeldNotice } from '@ui/components/services/runHeld.js';
import { analyzeParts, partsNotice, tagParts, translateParts } from './analyzeNotice.js';
import {
  analysisSteps,
  offersGlosses,
  offersMorphemes,
  splitsAnalysis,
  tagKey,
  taggersOf,
  writesMorphemesAndGlosses,
  writesTranslation,
} from './analysisSteps.js';

const STEPS_STORAGE_KEY = 'plaid_igt_auto_analyze_steps';
// A whole-document model pass can take a few minutes on a large document.
const ANALYZE_TIMEOUT_MS = 20 * 60 * 1000;

// Auto-analyze: one dialog, ordered steps, each toggleable, one Run. The
// dialog lists them in the order they run:
//   1. translate: a service that writes the translation fills the
//      sentence-scope translation field, first because the analyzers take
//      the free translation as input.
//   2. segment and gloss: a service that writes morphemes and glosses (e.g.
//      PolyGloss), over every word of the document no person analyzed. What
//      it writes on a word takes the place of the analysis the grid
//      suggested there (Luke, 2026-12-15: a model may know an analysis the
//      project's earlier ones do not hold). While a service that writes only
//      one of the two is online, this is two steps, Segment and Gloss, and a
//      service that writes both is chosen at Gloss and holds Segment
//      (analysisSteps.js).
//   3. tag: one step for each service that fills a named field, which fills
//      only values still empty.
//   4. link to the lexicon: a `link-vocab` service, last so it can resolve
//      the model's stems. The line is there only while such a service is
//      online.
// Which service a step offers, and which steps can run together, follows
// only what each service declares it writes, needs and accepts. A service
// that declares nothing is offered at no step. Every step writes to the
// document, which is read again after each, so each step reads what the
// steps before it wrote and is handed nothing.
// The built-in rules are no steps: the Analyze grid suggests their analyses
// and links in gray (analysisSuggestions.js, suggestions.js). Every step
// writes provenance-stamped material that renders violet until a person
// confirms it. Every model reads only what is stored.
//
// This is the one composite in the app: several runs under one Run button. It
// wears the same shell as the single-spot dialogs (ServiceRunDialog), and its
// steps are drawn by ServiceSteps, as Speech-to-text's are: the method on the
// step's line, its options in a collapsed Options. The dialog closes
// when the run starts, and the banner over the document shows it with its
// steps, because a run of several steps that reports one percentage cannot say which
// minute of the wait you are in.
// Opened by the island's toolbar button, through AnalyzeIsland's onOpenAutoAnalyze.
const readSteps = () => {
  try {
    return JSON.parse(localStorage.getItem(STEPS_STORAGE_KEY) || '{}') || {};
  } catch {
    return {};
  }
};

// Whether a person or a service has segmented a word anywhere in the
// document. An unsegmented word's one morpheme is drawn, not stored.
const hasMorphemes = (doc) =>
  (doc?.sentences || []).some((s) =>
    (s.tokens || []).some((w) => (w.morphemes || []).some((m) => !m.virtual)),
  );

// A Tag step's method: its one service, with no options to set. Its request
// carries the defaults the service declares.
const tagSpot = (service) => ({
  options: [{ value: tagKey(service), label: service.serviceName || service.serviceId }],
  selection: tagKey(service),
  choose: () => {},
  service,
  builtin: null,
  isBuiltin: false,
  params: { schema: [], values: {}, errors: {} },
});

export const AutoAnalyzeDialog = ({ open, onOpenChange, doc }) => {
  const project = doc?.project;
  const { client, writeLock, acquireWriteLock } = useDocumentCtx();
  const { availableServices, isDiscovering, discoverServices, requestService, cancelRequest } =
    useServiceRequest(client);
  // Set by Stop, read at every step boundary and by the built-in phases'
  // checkpoints. Cleared when a run starts.
  const stopRef = useRef(false);

  // With morphemes off (Settings, Annotation, Enable morphemes), nothing here
  // writes a morpheme: the steps that segment and gloss are not offered, nor
  // is a Tag step for a morpheme field, and a linking service is not named
  // the morpheme layer.
  const morphemes = morphemesEnabled(doc?.layerInfo?.morphemeTokenLayer);
  const hasVocabs = Object.keys(doc?.vocabularies || {}).length > 0;

  // What a service's field parameters are chosen from, so none names a field
  // this project does not have.
  const fields = useMemo(() => (project ? fieldNamesOf(project) : null), [project]);
  const fieldRoles = useMemo(() => (project ? fieldRolesOf(project) : null), [project]);
  const fieldIds = useMemo(() => (project ? fieldIdsOf(project) : null), [project]);
  const split = splitsAnalysis(availableServices);
  const translateSpot = useServiceSpot({
    task: TASKS.TRANSLATE,
    include: writesTranslation,
    project,
    services: availableServices,
    storageId: 'translate',
    fields,
    fieldRoles,
    fieldIds,
  });
  // Segment, offered only while Segment and gloss is two steps.
  const segmentSpot = useServiceSpot({
    task: TASKS.ANALYZE,
    include: offersMorphemes,
    project,
    services: availableServices,
    storageId: 'segment',
    fields,
    fieldRoles,
    fieldIds,
  });
  // Segment and gloss, or Gloss when it is two steps.
  const analyzeSpot = useServiceSpot({
    task: TASKS.ANALYZE,
    include: split ? offersGlosses : writesMorphemesAndGlosses,
    project,
    services: availableServices,
    storageId: 'analyze',
    fields,
    fieldRoles,
    fieldIds,
  });
  const linkSpot = useServiceSpot({
    task: TASKS.LINK_VOCAB,
    project,
    services: availableServices,
    storageId: 'link_vocab',
  });
  // Each tagger whose field the project has, with that field. With
  // morphemes off, none for a morpheme field.
  const taggers = useMemo(
    () =>
      taggersOf(availableServices, project ? existingFields(project) : null).filter(
        ({ field }) => morphemes || field.scope !== 'Morpheme',
      ),
    [availableServices, project, morphemes],
  );

  // One Stop for the whole run, the banner's: it cancels the request in
  // flight and keeps the steps after it from starting. The banner says
  // "Stopping…" at once (useWriteLock).
  const stopRun = useCallback(async () => {
    stopRef.current = true;
    await cancelRequest();
  }, [cancelRequest]);

  // Step toggles: remembered per user, each on by default whenever its
  // service is online.
  const [steps, setSteps] = useState({});
  useEffect(() => {
    if (!open) return;
    setSteps(readSteps());
    if (project?.id) discoverServices(project.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, project?.id]);
  const ticked = (key) => steps[key] ?? true;
  const storeSteps = (changed) => {
    const next = { ...steps, ...changed };
    setSteps(next);
    try {
      localStorage.setItem(STEPS_STORAGE_KEY, JSON.stringify(next));
    } catch {
      /* ignore */
    }
  };

  // With morphemes off, no step segments or glosses, so a Tag step counts
  // only on the morphemes the document has.
  const analysis = analysisSteps({
    segment: morphemes && split ? segmentSpot.service : null,
    gloss: morphemes ? analyzeSpot.service : null,
    taggers: taggers.map(({ service }) => service),
    ticked,
    has: { morphemes: hasMorphemes(doc) },
  });
  // A held Segment and the Gloss holding it are one choice: unticked together,
  // from either box.
  const toggleStep = (key, on) => {
    if ((key === 'segment' || (key === 'analyze' && !on)) && analysis.morphemes.held)
      storeSteps({ segment: false, analyze: false });
    else storeSteps({ [key]: on });
  };

  const translateOn = ticked('translate') && !!translateSpot.service;
  const segmentHeld = !!analysis.morphemes.held;
  const segmentOn = morphemes && split && analysis.morphemes.on && !segmentHeld;
  const analyzeOn = morphemes && analysis.glosses.on;
  const tagsOn = taggers.filter(({ service }) => analysis.tags[tagKey(service)].on);
  // Only a service links here, and its line is drawn only while one is online.
  const linkOffered = !!linkSpot.service;
  const linkOn = linkOffered && ticked('link') && hasVocabs;

  // Each step's one name, a verb: its line in the dialog, the banner's list
  // and the messages that name a step that did not run. Gloss holding
  // Segment runs as Segment and gloss.
  const stepName = {
    translate: t('Translate'),
    segment: tc('verb', 'Segment'),
    analyze: split ? tc('verb', 'Gloss') : t('Segment and gloss'),
    link: morphemes ? t('Link to lexicon entries') : t('Link words to lexicon entries'),
  };
  // A Tag line names its field. Two lines whose fields share a name each
  // add the field's level, so they read apart. A lone line does not.
  const tagLevel = ({ service, field }) =>
    // name-ok: display only, two lines that would read the same
    taggers.some((x) => x.service !== service && x.field.name === field.name) ? field.scope : null;
  const tagName = (tagger) => {
    const field = tagger.field.name;
    const level = tagLevel(tagger);
    if (level === 'Word') return t('Tag {field} (words)', { field });
    if (level === 'Morpheme') return t('Tag {field} (morphemes)', { field });
    return t('Tag {field}', { field });
  };
  const tagHelp = (tagger) => {
    const field = tagger.field.name;
    const level = tagLevel(tagger);
    if (level === 'Word') return t('Fills empty {field} values on words.', { field });
    if (level === 'Morpheme') return t('Fills empty {field} values on morphemes.', { field });
    return t('Fills empty {field} values.', { field });
  };

  // The steps this Run will actually take, in order: the same list the banner
  // ticks through, so what is promised and what is reported cannot drift.
  const plan = [
    translateOn && { key: 'translate', label: stepName.translate },
    segmentOn && { key: 'segment', label: stepName.segment },
    analyzeOn && {
      key: 'analyze',
      label: segmentHeld ? t('Segment and gloss') : stepName.analyze,
    },
    ...tagsOn.map((tagger) => ({ key: tagKey(tagger.service), label: tagName(tagger) })),
    linkOn && { key: 'link', label: stepName.link },
  ].filter(Boolean);
  const nothingToRun = plan.length === 0;

  const blockingErrors = useMemo(() => {
    const out = [];
    if (translateOn) out.push(...Object.values(translateSpot.params.errors));
    if (segmentOn) out.push(...Object.values(segmentSpot.params.errors));
    if (analyzeOn) out.push(...Object.values(analyzeSpot.params.errors));
    if (linkOn) out.push(...Object.values(linkSpot.params.errors));
    return out;
  }, [
    translateOn,
    translateSpot,
    segmentOn,
    segmentSpot,
    analyzeOn,
    analyzeSpot,
    linkOn,
    linkSpot,
  ]);

  const run = async () => {
    if (!doc || nothingToRun) return;
    if (blockingErrors.length) {
      notifyError(blockingErrors[0], t('Missing required option'));
      return;
    }
    stopRef.current = false;
    // The run's name, on its lock, its banner and its record.
    const runLabel = t('Auto-analyze');
    // When the run began, on each step's record: a page that rejoins a later
    // step shows the time of the whole run.
    const startedAt = new Date().getTime();
    // Set when the document is left inside the app (its page unmounts). The
    // run then stops after the step in flight (Luke, 2026-11-12): a built-in
    // step at its next checkpoint, a service step left to finish on the
    // server, its record kept for whoever says how it went: the app's shell
    // on the page the person went to (useAwayRuns), or the document's page if
    // it is open again by then. No later step starts.
    let left = false;
    const halted = () => stopRef.current || left;
    // The plan index of the step in flight, and whether how it went is still
    // to be said: its request is out, or its results are being read.
    let current = 0;
    let serviceOut = false;
    // What is said of a run left between steps, with nothing to rejoin: the
    // steps from plan index `from` on did not run (REV-RUN-3). None left, no
    // record.
    const notRunFrom = (from) => {
      const stepsAfter = plan.slice(from).map((p) => p.label);
      if (!stepsAfter.length) return clearRunRecord(doc.id);
      writeRunRecord(doc.id, { projectId: project.id, label: runLabel, stepsAfter, startedAt });
    };
    // Held for the whole run: each step's writes with a reload after each.
    // The banner over the document shows the run: its steps, the one it is
    // on and what the worker says.
    let releasePage = null;
    const lock = acquireWriteLock(runLabel, {
      onCancel: stopRun,
      onLeave: () => {
        left = true;
        // A service step's own record says how it went. Anywhere else, the
        // step in flight is the last that ran.
        if (!serviceOut) notRunFrom(current + 1);
        releasePage?.();
      },
      steps: plan.map((p) => p.label),
    });
    if (!lock) return;
    // This page orders the steps: another tab on the document follows them.
    releasePage = holdRunPage(doc.id);
    // Started: the banner shows it from here, and has its Stop.
    onOpenChange(false);
    const at = (key) => {
      current = plan.findIndex((p) => p.key === key);
      lock.step(current);
    };
    // What a step reports.
    const onProgress = lock.onProgress;
    // Only the step in flight can be rejoined: the ordering happens here, in
    // the browser, so the record names the steps after it for the resume to
    // say they did not run. The step's task words its counts.
    const recordStep = (key, task) => (requestId) =>
      writeRunRecord(doc.id, {
        requestId,
        projectId: project.id,
        label: runLabel,
        task,
        step: plan.find((p) => p.key === key).label,
        stepsAfter: plan.slice(plan.findIndex((p) => p.key === key) + 1).map((p) => p.label),
        startedAt,
      });
    // A service step's request says nothing itself once the document has been
    // left (REV-RUN-1).
    const quiet = () => left;
    const ask = async (...args) => {
      serviceOut = true;
      try {
        const result = await requestService(...args);
        // A stop is said by the request hook.
        if (stopped(result)) serviceOut = false;
        return result;
      } catch (error) {
        serviceOut = false;
        throw error;
      }
    };
    const info = doc.layerInfo;
    let stillOut = false; // the request survived our giving up on it
    // Whether anything actually landed. A run where every sentence failed still
    // comes back `status: success` with counts of zero, and a success toast
    // when nothing was written is worse than saying plainly that nothing was.
    let wrote = false;
    const parts = [];
    // A service step's words for its counts (analyzeNotice.js).
    const note = (step) => {
      parts.push(...step.parts);
      wrote = wrote || step.wrote;
    };
    const identifiers = {
      documentId: doc.id,
      projectId: project.id,
      wordTokenLayerId: info.primaryTokenLayer?.id,
      morphemeTokenLayerId: info.morphemeTokenLayer?.id,
      sentenceTokenLayerId: info.sentenceTokenLayer?.id,
    };
    // A linking service may link what it is named, so with morphemes off it
    // is not named the morpheme layer. The translate step keeps it: its
    // service reads glosses there for context and writes only sentences.
    const { morphemeTokenLayerId: _morphemeLayer, ...wordIdentifiers } = identifiers;
    const linkIdentifiers = morphemes ? identifiers : wordIdentifiers;
    // A stopped step ends the RUN, not just the step: the person asked for it
    // to stop, so the steps after it must not quietly go ahead. The request
    // hook has already said so, hence no toast of our own.
    const stopped = (result) => result?.stopped === true;
    // A stop noticed anywhere else has nobody else to report it: between
    // steps while a reload was in flight. A run stopped by leaving is said
    // from its record.
    const halt = () => {
      if (left) return;
      notifyInfo(t('Stopped partway. Earlier results are in the document.'), runLabel);
    };
    // A reload after each service step costs seconds on a large document and
    // shows nothing while it runs, so it gets its own line rather than a pause.
    const reload = async () => {
      onProgress({ percent: null, message: t('Loading results…') });
      await reloadAfterRun(() => doc.reload());
      // The step is done and collected: nothing left for a reload to rejoin,
      // only the steps after it to name. Left meanwhile, onLeave wrote that.
      if (left) return;
      serviceOut = false;
      notRunFrom(current + 1);
    };
    // Each service step: its service, what it is sent (user-controlled args
    // first, the fixed identifiers win), its toasts' titles, the task its
    // record is worded by, and its counts.
    // The switch that replaces what a step left alone, by its line's label.
    const replaceSwitch = (key, spot) =>
      spot.params.schema.some((p) => p.key === 'overwrite')
        ? stepLines.find((line) => line.stepKey === key).replace
        : null;
    const analyzeData = (spot) => () => ({ ...spot.params.coerced(), ...identifiers });
    const runSteps = [
      translateOn && {
        key: 'translate',
        service: translateSpot.service,
        data: () => ({ ...translateSpot.params.coerced(), ...identifiers }),
        successTitle: t('Translation complete'),
        errorTitle: t('Failed to translate'),
        task: TASKS.TRANSLATE,
        timeout: ANALYZE_TIMEOUT_MS,
        parts: (result) => translateParts(result, replaceSwitch('translate', translateSpot)),
      },
      segmentOn && {
        key: 'segment',
        service: segmentSpot.service,
        data: analyzeData(segmentSpot),
        successTitle: t('Segmentation complete'),
        errorTitle: t('Failed to segment'),
        task: TASKS.ANALYZE,
        timeout: ANALYZE_TIMEOUT_MS,
        parts: (result) => analyzeParts(result, replaceSwitch('segment', segmentSpot)),
      },
      analyzeOn && {
        key: 'analyze',
        service: analyzeSpot.service,
        data: analyzeData(analyzeSpot),
        successTitle: t('Analysis complete'),
        errorTitle: t('Failed to analyze'),
        task: TASKS.ANALYZE,
        timeout: ANALYZE_TIMEOUT_MS,
        parts: (result) => analyzeParts(result, replaceSwitch('analyze', analyzeSpot)),
      },
      ...tagsOn.map((tagger) => ({
        key: tagKey(tagger.service),
        service: tagger.service,
        data: () => ({
          ...coerceParamValues(getParamSchema(tagger.service), {}).values,
          ...identifiers,
        }),
        successTitle: t('Tagging complete'),
        errorTitle: t('Failed to tag'),
        task: TASKS.TAG,
        timeout: ANALYZE_TIMEOUT_MS,
        parts: (result) => tagParts(result, tagger.field.name, tagLevel(tagger)),
      })),
      linkOn && {
        key: 'link',
        service: linkSpot.service,
        data: () => ({
          ...linkSpot.params.coerced(),
          ...linkIdentifiers,
          vocabIds: Object.keys(doc.vocabularies || {}),
        }),
        successTitle: t('Linking complete'),
        errorTitle: t('Failed to link'),
        task: TASKS.LINK_VOCAB,
        timeout: null,
        parts: () => ({ parts: [t('ran the linking service')], wrote: true }),
      },
    ].filter(Boolean);
    try {
      for (const [i, step] of runSteps.entries()) {
        if (i > 0 && halted()) return halt();
        at(step.key);
        const { service } = step;
        const result = await ask(project.id, doc.id, service.serviceId, step.data(), {
          successTitle: step.successTitle,
          // Said once for every step, from their counts, at the end.
          successMessage: null,
          errorTitle: step.errorTitle,
          errorMessage: t('{name} reported an error.', { name: service.serviceName }),
          stoppedTitle: runLabel,
          // A stop says whether the document changed while nothing of this
          // run is in it. Once a step wrote, its results are.
          runName: wrote ? undefined : runLabel,
          onRequestId: recordStep(step.key, step.task),
          quiet,
          onProgress,
          ...(step.timeout ? { timeout: step.timeout } : {}),
        });
        // Left meanwhile: the record stays, and names the steps that did not
        // run.
        if (left) return;
        // What ran before the stop is in the document, and the request
        // hook's toast says so: it is read again while the lock is held.
        if (stopped(result)) return await reload();
        await reload();
        note(step.parts(result));
      }
      // A stop pressed while the last step's results were read.
      if (halted()) return halt();
      const { level, title, message } = partsNotice({ parts, wrote });
      (level === 'success' ? notifySuccess : notifyWarning)(message, title);
    } catch (err) {
      // Service failures are toasted by the request hook; anything else here.
      console.error('Auto-analyze failed:', err);
      // `pending` means the request is still out there. The client stopped
      // waiting, the service did not stop working, so keep the record and let a
      // reload rejoin it instead of losing the run.
      stillOut = err?.pending === true;
      // A run that failed may still have written (its answer lost, or stopped
      // partway), so the document is read again while the lock is held. Not
      // while it is still out: its results are read when it finishes.
      if (!stillOut && !left) {
        await doc
          .reload()
          .catch((e) =>
            console.error('Reading the document after the failed Auto-analyze failed:', e),
          );
      }
      // Only what the request hook has NOT already reported. This used to read
      // `isProcessing`, which the closure fixes at false for the whole run, so
      // every service failure was toasted twice: once by its own name, and
      // again as "Auto-analyze failed".
      if (!err?.reported && !left) notifyError(t('Try again.'), t('Failed to run Auto-analyze'));
      // A step still out is not over, so the reload that rejoins it says this.
      const notRun = plan.slice(current + 1).map((p) => p.label);
      if (notRun.length && !stillOut && !left) {
        notifyWarning(t('{steps} did not run.', { steps: listOf(notRun) }), runLabel);
      }
    } finally {
      // A record a left run keeps is what says how it went.
      if (!stillOut && !left) clearRunRecord(doc.id);
      releasePage();
      lock.release();
    }
  };

  const serviceHint = (spot, absent) =>
    spot.service ? null : isDiscovering ? t('Discovering services…') : absent;
  // Why a step that needs morphemes cannot run. It names the step to tick
  // only while that step is drawn and has a service.
  const needsMorphemes =
    morphemes && split && segmentSpot.service
      ? t('Works only on segmented words. Tick Segment.')
      : morphemes && !split && analyzeSpot.service
        ? t('Works only on segmented words. Tick Segment and gloss.')
        : t('Works only on segmented words.');

  // The analysis lines: Segment and gloss as one line, or Segment and Gloss.
  const analysisHelp = t(
    'A model analyzes every sentence. Words a person analyzed are left alone. Earlier machine proposals are refreshed.',
  );
  const analysisReplace = {
    replace: t('Replace analyses a person made, verified or copied'),
    replaces: t('Replaces analyses a person made, verified or copied.'),
  };
  const segmentLine = () => {
    const base = {
      stepKey: 'segment',
      label: stepName.segment,
      help: t(
        'A model splits words into morphemes. Words a person analyzed are left alone. Earlier machine proposals are refreshed.',
      ),
    };
    if (segmentHeld)
      return {
        ...base,
        on: analysis.morphemes.on,
        disabled: !analysis.morphemes.on,
        unavailable: t('By the same method as Gloss.'),
      };
    return {
      ...base,
      ...analysisReplace,
      on: segmentOn,
      disabled: !segmentSpot.service,
      spot: segmentSpot,
      unavailable: serviceHint(segmentSpot, t('No segmentation service is online.')),
    };
  };
  const analyzeLine = () => {
    const base = {
      stepKey: 'analyze',
      label: stepName.analyze,
      spot: analyzeSpot,
      help: split
        ? t(
            'A model glosses morphemes. Glosses a person wrote are left alone. Earlier machine glosses are refreshed.',
          )
        : analysisHelp,
    };
    const unavailable = serviceHint(
      analyzeSpot,
      split ? t('No glossing service is online.') : t('No analysis service is online.'),
    );
    // Its picker stays, so a method that can run may be chosen.
    if (!unavailable && analysis.glosses.missing)
      return { ...base, on: false, disabled: true, note: needsMorphemes };
    const replace =
      !split || writesMorphemesAndGlosses(analyzeSpot.service)
        ? analysisReplace
        : {
            replace: t('Replace glosses a person wrote or verified'),
            replaces: t('Replaces glosses a person wrote or verified.'),
          };
    return { ...base, ...replace, on: analyzeOn, disabled: !analyzeSpot.service, unavailable };
  };

  // The steps, in the order they run. Each is one line, and the dialog draws
  // every line the same way from these, so a new step is a new entry here.
  // `replace` labels the shared one-run opt-in `overwrite` by what the step
  // replaces, `replaces` says it while its options are closed.
  const stepLines = [
    {
      stepKey: 'translate',
      label: stepName.translate,
      on: translateOn,
      disabled: !translateSpot.service,
      spot: translateSpot,
      unavailable: serviceHint(translateSpot, t('No translation service is online.')),
      help: t(
        'A model drafts a free translation for every sentence, from the words and any glosses. Translations a person wrote are left alone. Earlier machine drafts are refreshed.',
      ),
      replace: t('Replace translations a person wrote or verified'),
      replaces: t('Replaces translations a person wrote or verified.'),
    },
    morphemes && split && segmentLine(),
    morphemes && analyzeLine(),
    ...taggers.map((tagger) => {
      const { service } = tagger;
      const state = analysis.tags[tagKey(service)];
      return {
        stepKey: tagKey(service),
        label: tagName(tagger),
        on: state.on,
        disabled: !!state.missing,
        spot: tagSpot(service),
        note: state.missing ? needsMorphemes : null,
        help: tagHelp(tagger),
      };
    }),
    linkOffered && {
      stepKey: 'link',
      label: stepName.link,
      on: linkOn,
      disabled: !hasVocabs,
      spot: linkSpot,
      unavailable: hasVocabs ? null : t('This project has no lexicon.'),
      help: morphemes
        ? t(
            'Links words and morphemes to lexicon entries. Links a person made or verified are left alone.',
          )
        : t('Links words to lexicon entries. Links a person made or verified are left alone.'),
      replace: t('Replace links a person made or verified'),
      replaces: t('Replaces links a person made or verified.'),
    },
  ].filter(Boolean);

  const nSentences = doc?.sentences?.length ?? 0;
  return (
    <ServiceRunDialog
      open={open}
      onOpenChange={onOpenChange}
      title={t('Auto-analyze')}
      scope={t('{n, plural, one {# sentence} other {# sentences}}', { n: nSentences })}
      icon={Sparkles}
      className="max-w-3xl"
      runLabel={
        plan.length
          ? t('Run {n, plural, one {# step} other {# steps}}', { n: plan.length })
          : t('Run')
      }
      onRun={run}
      notice={runHeldNotice(writeLock)}
      runDisabled={nothingToRun || blockingErrors.length > 0 || !!writeLock}
    >
      <ServiceSteps lines={stepLines} onToggle={toggleStep} idPrefix="auto-analyze" />
    </ServiceRunDialog>
  );
};
