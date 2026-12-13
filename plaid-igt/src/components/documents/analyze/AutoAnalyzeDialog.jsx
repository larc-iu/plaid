import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, Info, Sparkles } from 'lucide-react';
import { TASKS, getServiceSummary } from '@larc-iu/plaid-client';
import { notifySuccess, notifyError, notifyInfo, notifyWarning } from '@/utils/feedback';
import { useServiceRequest } from '@ui/hooks/useServiceRequest.js';
import { useDisarmOnShow, useServiceSpot } from '@ui/hooks/useServiceSpot.js';
import { ServiceRunDialog } from '@ui/components/services/ServiceRunDialog.jsx';
import {
  ServiceMethodChoice,
  ServiceMethodOptions,
} from '@ui/components/services/ServiceMethodRow.jsx';
import { Button } from '@ui/components/ui/button.jsx';
import { Label } from '@ui/components/ui/label.jsx';
import { Switch } from '@ui/components/ui/switch.jsx';
import { Popover, PopoverContent, PopoverTrigger } from '@ui/components/ui/popover.jsx';
import { SafeMarkdown } from '@ui/components/shared/markdown.jsx';
import { runBuiltinAnalysis } from '@/domain/autoPass';
import { BUILTIN_LINK_PRECEDENT } from '@/domain/serviceDefaults';
import { morphemesEnabled, resolveAutoAnalysis } from '@/domain/igtConfig';
import { fieldIdsOf, fieldNamesOf, fieldRolesOf } from '@/domain/fieldInventory';
import { writeRunRecord, clearRunRecord } from '@ui/domain/runRecord.js';
import { reloadAfterRun } from '@ui/lib/runReload.js';
import { t } from '@ui/lib/i18n.js';
import { useDocumentCtx } from '../contexts/DocumentContext.jsx';
import { runHeldNotice } from '@ui/components/services/runHeld.js';
import { analyzeParts, partsNotice, translateParts } from './analyzeNotice.js';

const STEPS_STORAGE_KEY = 'plaid_igt_auto_analyze_steps';
// A whole-document model pass can take a few minutes on a large document.
const ANALYZE_TIMEOUT_MS = 20 * 60 * 1000;

// Auto-analyze: one dialog, four ordered steps, each toggleable, one Run.
// The dialog lists them in the order they run:
//   1. copy previous analyses (built-in analysis memory) — words that already
//      have an uncontested project-wide analysis get it copied, so the model
//      only sees what precedent can't answer;
//   2. propose segmentation + glosses — a service advertising the `analyze`
//      task (e.g. PolyGloss), over the whole document;
//   3. link to the lexicon — the built-in precedent-or-unique rule or a
//      `link-vocab` service, after the model so it can resolve its stems;
//   4. translate — a service advertising the `translate` task fills the
//      sentence-scope translation field, last because a translation service
//      reads the glosses (copied and proposed) for context. An analysis
//      service reads the free translation too, so the two depend on each
//      other: the analyzer gets the translation already in the document, and
//      a machine translation from this run feeds the next run's analysis.
// Every step writes provenance-stamped material that renders violet until a
// person confirms it.
//
// This is the one composite in the app: four runs under one Run button. It
// wears the same shell as the single-spot dialogs (ServiceRunDialog), and each
// step's method is drawn by the parts of the ServiceMethodRow the others use:
// the method on the step's line, its options in a collapsed Options. The dialog closes
// when the run starts, and the banner over the document shows it with its
// steps, because a four-step run that reports one percentage cannot say which
// minute of the wait you are in.
// Opened by the island's toolbar button, through AnalyzeIsland's onOpenAutoAnalyze.
const readSteps = () => {
  try {
    return JSON.parse(localStorage.getItem(STEPS_STORAGE_KEY) || '{}') || {};
  } catch {
    return {};
  }
};

export const AutoAnalyzeDialog = ({ open, onOpenChange, doc }) => {
  const project = doc?.project;
  const { client, writeLock, acquireWriteLock } = useDocumentCtx();
  const { availableServices, isDiscovering, discoverServices, requestService, cancelRequest } =
    useServiceRequest(client);
  // Set by Stop, read at every step boundary and by the built-in phases'
  // checkpoints. Cleared when a run starts.
  const stopRef = useRef(false);

  const autoCfg = resolveAutoAnalysis(project?.config);
  // With morphemes off (Settings, Annotation, Enable morphemes), nothing here
  // writes a morpheme: the built-in steps are told so, the step whose task is
  // to segment is not offered, and a linking service is not named the
  // morpheme layer.
  const morphemes = morphemesEnabled(doc?.layerInfo?.morphemeTokenLayer);
  const hasVocabs = Object.keys(doc?.vocabularies || {}).length > 0;

  // What a service's field parameters are chosen from, so none names a field
  // this project does not have.
  const fields = useMemo(() => (project ? fieldNamesOf(project) : null), [project]);
  const fieldRoles = useMemo(() => (project ? fieldRolesOf(project) : null), [project]);
  const fieldIds = useMemo(() => (project ? fieldIdsOf(project) : null), [project]);
  const translateSpot = useServiceSpot({
    task: TASKS.TRANSLATE,
    project,
    services: availableServices,
    storageId: 'translate',
    fields,
    fieldRoles,
    fieldIds,
  });
  const analyzeSpot = useServiceSpot({
    task: TASKS.ANALYZE,
    project,
    services: availableServices,
    storageId: 'analyze',
    fields,
    fieldRoles,
    fieldIds,
  });
  // The built-in method's label is shown as given, so it is said here, once.
  const linkBuiltins = useMemo(
    () => [
      {
        name: BUILTIN_LINK_PRECEDENT,
        label: t('Built-in'),
        description: t(
          'Built-in: links each form to the entry people linked it to most often, or else to the one entry of that form.',
        ),
      },
    ],
    [],
  );
  const linkSpot = useServiceSpot({
    task: TASKS.LINK_VOCAB,
    project,
    services: availableServices,
    builtins: linkBuiltins,
    storageId: 'link_vocab',
  });

  // One Stop for the whole run, the banner's, whichever kind of step is in
  // flight. Two of the four steps are built-in and have no request to cancel,
  // so a Stop wired only to the service was a dead button for the slowest part
  // of the run. The banner says "Stopping…" at once (useWriteLock).
  const stopRun = useCallback(async () => {
    stopRef.current = true;
    await cancelRequest();
  }, [cancelRequest]);

  // Step toggles: remembered per user; the copy step's default comes from the
  // project's built-in-analysis settings, the model step defaults on whenever
  // a service is online, linking defaults on when the project has a lexicon.
  const [steps, setSteps] = useState({ translate: true, copy: true, analyze: true, link: true });
  // Options starts closed each time the dialog opens.
  const [optionsOpen, setOptionsOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    setOptionsOpen(false);
    const saved = readSteps();
    setSteps({
      translate: saved.translate ?? true,
      copy: saved.copy ?? autoCfg.copyAnalyses,
      analyze: saved.analyze ?? true,
      link: saved.link ?? true,
    });
    if (project?.id) discoverServices(project.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, project?.id]);
  const toggleStep = (key, on) => {
    const next = { ...steps, [key]: on };
    setSteps(next);
    try {
      localStorage.setItem(STEPS_STORAGE_KEY, JSON.stringify(next));
    } catch {
      /* ignore */
    }
  };

  const translateOn = steps.translate && !!translateSpot.service;
  const analyzeOn = morphemes && steps.analyze && !!analyzeSpot.service;
  const linkOn = steps.link && hasVocabs;
  const nothingToRun = !translateOn && !steps.copy && !analyzeOn && !linkOn;

  // The steps this Run will actually take, in order: the same list the banner
  // ticks through, so what is promised and what is reported cannot drift.
  const plan = useMemo(() => {
    const out = [];
    if (steps.copy) out.push({ key: 'copy', label: t('Copy previous analyses') });
    if (analyzeOn) out.push({ key: 'analyze', label: t('Propose segmentation and glosses') });
    if (linkOn) out.push({ key: 'link', label: t('Link to the lexicon') });
    if (translateOn) out.push({ key: 'translate', label: t('Propose translations') });
    return out;
  }, [steps.copy, analyzeOn, linkOn, translateOn]);

  const blockingErrors = useMemo(() => {
    const out = [];
    if (translateOn) out.push(...Object.values(translateSpot.params.errors));
    if (analyzeOn) out.push(...Object.values(analyzeSpot.params.errors));
    if (linkOn && linkSpot.service) out.push(...Object.values(linkSpot.params.errors));
    return out;
  }, [translateOn, translateSpot, analyzeOn, analyzeSpot, linkOn, linkSpot]);

  const run = async () => {
    if (!doc || nothingToRun) return;
    if (blockingErrors.length) {
      notifyError(blockingErrors[0], t('Missing required option'));
      return;
    }
    stopRef.current = false;
    // The run's name, on its lock, its banner and its record.
    const runLabel = t('Auto-analyze');
    // Set when the document is left inside the app (its page unmounts). The
    // run then stops after the step in flight (Luke, 2026-11-12): a built-in
    // step at its next checkpoint, a service step left to finish on the
    // server, its record kept for the page that comes back to rejoin. No
    // later step starts. Nothing is said on the page the person went to.
    let left = false;
    const halted = () => stopRef.current || left;
    // The plan index of the step in flight, and whether it is a service step
    // whose request is out.
    let current = 0;
    let serviceOut = false;
    // What the page that comes back says when there is nothing to rejoin (a
    // built-in step, or between steps): the steps from plan index `from` on
    // did not run (REV-RUN-3). None left, no record.
    const notRunFrom = (from) => {
      const stepsAfter = plan.slice(from).map((p) => p.label);
      if (!stepsAfter.length) return clearRunRecord(doc.id);
      writeRunRecord(doc.id, { projectId: project.id, label: runLabel, stepsAfter });
    };
    // Held for the whole run: four steps of writes with a reload after each.
    // The banner over the document shows the run: its steps, the one it is
    // on and what the worker says.
    const lock = acquireWriteLock(runLabel, {
      onCancel: stopRun,
      onLeave: () => {
        left = true;
        // A service step's own record is for the page that comes back to
        // rejoin. Anywhere else, the step in flight is the last that ran.
        if (!serviceOut) notRunFrom(current + 1);
      },
      steps: plan.map((p) => p.label),
    });
    if (!lock) return;
    // Started: the banner shows it from here, and has its Stop.
    onOpenChange(false);
    const at = (key) => {
      current = plan.findIndex((p) => p.key === key);
      lock.step(current);
    };
    // A built-in step dies with its page, so a reload while it runs finds
    // this record and says which steps did not run. Cleared once it is done.
    const builtinStep = (key) => {
      at(key);
      notRunFrom(current + 1);
    };
    // What a step reports, built-in or service.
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
      });
    // A service step's request says nothing once the document has been left:
    // the page that comes back rejoins it and says how it went (REV-RUN-1).
    const quiet = () => left;
    const ask = async (...args) => {
      serviceOut = true;
      try {
        return await requestService(...args);
      } finally {
        serviceOut = false;
      }
    };
    const info = doc.layerInfo;
    let stillOut = false; // the request survived our giving up on it
    // Whether anything actually landed. A run where every sentence failed still
    // comes back `status: success` with counts of zero, and telling someone
    // their document is "shown in violet until confirmed" when nothing was
    // written is worse than saying plainly that nothing was.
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
    // A stop noticed anywhere else has nobody else to report it: a built-in
    // step's checkpoint, or between steps while a reload was in flight. A
    // run stopped by leaving is said by the page that comes back.
    const halt = () => {
      if (left) return;
      notifyInfo(t('Stopped partway. What ran before the stop is in the document.'), runLabel);
    };
    // A reload after each service step costs seconds on a large document and
    // shows nothing while it runs, so it gets its own line rather than a pause.
    const reload = async () => {
      onProgress({ percent: null, message: t('Loading results…') });
      await reloadAfterRun(() => doc.reload());
      // The step is done and collected; nothing left for a reload to rejoin.
      // Left meanwhile, the record says what did not run (onLeave).
      if (!left) clearRunRecord(doc.id);
    };
    try {
      // 1. copy previous analyses (built-in). The words it writes are the
      // model step's to leave alone, Overwrite or not: the model only sees what
      // precedent cannot answer.
      let copiedWordIds = [];
      if (steps.copy) {
        builtinStep('copy');
        const {
          copied,
          copiedWordIds: ids,
          ok,
          stopped: wasStopped,
        } = await runBuiltinAnalysis(doc, {
          link: false,
          copy: true,
          copyContents: {
            segmentation: autoCfg.copySegmentation,
            links: autoCfg.copyLinks,
            fields: autoCfg.copyFields,
          },
          // Reading precedent means fetching other documents one at a time —
          // the slowest built-in step, and the one that used to look stalled.
          onProgress,
          shouldStop: halted,
          // Hidden morphemes take nothing from a built-in step.
          morphemes,
        });
        if (!ok) return; // the domain layer toasted the failure
        if (wasStopped) return halt();
        if (!left) clearRunRecord(doc.id);
        copiedWordIds = ids || [];
        if (copied) {
          parts.push(
            t('copied previous analyses onto {n, plural, one {# word} other {# words}}', {
              n: copied,
            }),
          );
          wrote = true;
        }
      }
      if (halted()) return halt();
      // 2. propose segmentation + glosses (service)
      if (analyzeOn) {
        at('analyze');
        const service = analyzeSpot.service;
        const result = await ask(
          project.id,
          doc.id,
          service.serviceId,
          // User-controlled args first; the fixed identifiers win.
          {
            ...analyzeSpot.params.coerced(),
            ...identifiers,
            ...(copiedWordIds.length ? { skipWordIds: copiedWordIds } : {}),
          },
          {
            successTitle: t('Analysis complete'),
            successMessage: t('{name} finished.', { name: service.serviceName }),
            errorTitle: t('Failed to analyze'),
            errorMessage: t('{name} reported an error.', { name: service.serviceName }),
            stoppedTitle: runLabel,
            onRequestId: recordStep('analyze', TASKS.ANALYZE),
            quiet,
            onProgress,
            timeout: ANALYZE_TIMEOUT_MS,
          },
        );
        if (left) return;
        // What ran before the stop is in the document, and the request
        // hook's toast says so: it is read again while the lock is held.
        if (stopped(result)) return await reload();
        await reload();
        note(analyzeParts(result));
      }
      if (halted()) return halt();
      // 3. link to the lexicon
      if (linkOn) {
        if (linkSpot.isBuiltin) {
          builtinStep('link');
          const {
            linked,
            unranked,
            ok,
            stopped: wasStopped,
          } = await runBuiltinAnalysis(doc, {
            link: true,
            copy: false,
            // The words step 1 analyzed keep the links that came with them,
            // and what it left unlinked is linked now (H5-5).
            leave: copiedWordIds,
            onProgress,
            shouldStop: halted,
            morphemes,
          });
          if (!ok) return;
          if (wasStopped) return halt();
          if (linked) {
            parts.push(
              morphemes
                ? t('linked {n, plural, one {# word/morpheme} other {# words/morphemes}}', {
                    n: linked,
                  })
                : t('linked {n, plural, one {# word} other {# words}}', { n: linked }),
            );
            wrote = true;
          }
          if (unranked) {
            parts.push(
              morphemes
                ? t(
                    'did not link {n, plural, one {# word/morpheme} other {# words/morphemes}} whose form has several entries: too many links in the project to count',
                    { n: unranked },
                  )
                : t(
                    'did not link {n, plural, one {# word} other {# words}} whose form has several entries: too many links in the project to count',
                    { n: unranked },
                  ),
            );
          }
        } else {
          at('link');
          const service = linkSpot.service;
          const result = await ask(
            project.id,
            doc.id,
            service.serviceId,
            {
              ...linkSpot.params.coerced(),
              ...linkIdentifiers,
              vocabIds: Object.keys(doc.vocabularies || {}),
            },
            {
              successTitle: t('Linking complete'),
              successMessage: t('{name} finished.', { name: service.serviceName }),
              errorTitle: t('Failed to link'),
              errorMessage: t('{name} reported an error.', { name: service.serviceName }),
              stoppedTitle: runLabel,
              onRequestId: recordStep('link', TASKS.LINK_VOCAB),
              quiet,
              onProgress,
            },
          );
          if (left) return;
          if (stopped(result)) return await reload();
          await reload();
          parts.push(t('ran the linking service'));
          wrote = true;
        }
      }
      if (halted()) return halt();
      // 4. translate (service), last: it reads the glosses the steps before
      // it wrote.
      if (translateOn) {
        at('translate');
        const service = translateSpot.service;
        const result = await ask(
          project.id,
          doc.id,
          service.serviceId,
          { ...translateSpot.params.coerced(), ...identifiers },
          {
            successTitle: t('Translation complete'),
            successMessage: t('{name} finished.', { name: service.serviceName }),
            errorTitle: t('Failed to translate'),
            errorMessage: t('{name} reported an error.', { name: service.serviceName }),
            stoppedTitle: runLabel,
            onRequestId: recordStep('translate', TASKS.TRANSLATE),
            quiet,
            onProgress,
            timeout: ANALYZE_TIMEOUT_MS,
          },
        );
        // Left meanwhile: the record stays for the page that comes back, which
        // reads the document and names the steps that did not run.
        if (left) return;
        // What ran before the stop is in the document, and the request
        // hook's toast says so: it is read again while the lock is held.
        if (stopped(result)) return await reload();
        await reload();
        note(translateParts(result));
      }
      if (left) return;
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
    } finally {
      // A record a left run keeps is for the page that comes back.
      if (!stillOut && !left) clearRunRecord(doc.id);
      lock.release();
    }
  };

  const serviceHint = (spot, absent) =>
    spot.service ? null : isDiscovering ? t('Discovering services…') : absent;

  // The steps that run and whose method declares options, in run order. Their
  // options sit in Options, collapsed, and a replace switch that is on is said
  // on its step's line while Options is closed.
  const optionSteps = [
    analyzeOn && {
      key: 'analyze',
      label: t('Morphemes and glosses'),
      spot: analyzeSpot,
      replace: t('Replace analyses a person made, verified or copied'),
      replaces: t('Replaces analyses a person made, verified or copied.'),
    },
    linkOn &&
      linkSpot.service && {
        key: 'link',
        label: t('Lexicon links'),
        spot: linkSpot,
        replace: t('Replace links a person made or verified'),
        replaces: t('Replaces links a person made or verified.'),
      },
    translateOn && {
      key: 'translate',
      label: t('Translations'),
      spot: translateSpot,
      replace: t('Replace translations a person wrote or verified'),
      replaces: t('Replaces translations a person wrote or verified.'),
    },
  ].filter((o) => o && o.spot.params?.schema?.length > 0);
  const optionsOf = Object.fromEntries(optionSteps.map((o) => [o.key, o]));
  // What a step's line says about its options while Options is closed.
  const optionsFact = (key) => {
    const o = optionsOf[key];
    if (!o || optionsOpen) return null;
    if (hasReplace(o.spot) && o.spot.params.values?.overwrite === true) return o.replaces;
    if (o.spot.params.isDirty) return t('Options changed from the defaults.');
    return null;
  };

  const nSentences = doc?.sentences?.length ?? 0;
  return (
    <ServiceRunDialog
      open={open}
      onOpenChange={onOpenChange}
      title={t('Auto-analyze')}
      scope={t('{n, plural, one {# sentence} other {# sentences}}', { n: nSentences })}
      icon={Sparkles}
      className="max-w-xl"
      runLabel={
        plan.length
          ? t('Run {n, plural, one {# step} other {# steps}}', { n: plan.length })
          : t('Run')
      }
      onRun={run}
      notice={runHeldNotice(writeLock)}
      runDisabled={nothingToRun || blockingErrors.length > 0 || !!writeLock}
    >
      <div className="flex flex-col gap-1">
        <StepLine
          stepKey="copy"
          label={t('Previous analyses')}
          on={steps.copy}
          onToggle={toggleStep}
          method={<p className="text-sm">{t('Copied from this project')}</p>}
          help={
            morphemes
              ? t(
                  'Words with an uncontested analysis elsewhere in the project get it copied: segmentation, links, and field values. Only words with no analysis at all are touched.',
                )
              : t(
                  'Words with an uncontested analysis elsewhere in the project get it copied: links and field values. Only words with no analysis at all are touched.',
                )
          }
          helpLabel={t('About previous analyses')}
        />

        {morphemes && (
          <StepLine
            stepKey="analyze"
            label={t('Morphemes and glosses')}
            on={analyzeOn}
            disabled={!analyzeSpot.service}
            onToggle={toggleStep}
            spot={analyzeSpot}
            unavailable={serviceHint(analyzeSpot, t('No analysis service is online.'))}
            help={t(
              'A model analyzes every sentence. Words a person analyzed are left alone. Earlier machine proposals are refreshed.',
            )}
            helpLabel={t('About morphemes and glosses')}
            fact={optionsFact('analyze')}
          />
        )}

        <StepLine
          stepKey="link"
          label={t('Lexicon links')}
          on={linkOn}
          disabled={!hasVocabs}
          onToggle={toggleStep}
          spot={linkSpot}
          unavailable={hasVocabs ? null : t('This project has no lexicon.')}
          help={
            morphemes
              ? t(
                  'Links words and morphemes to lexicon entries. Replaces only its own unconfirmed links.',
                )
              : t('Links words to lexicon entries. Replaces only its own unconfirmed links.')
          }
          helpLabel={t('About lexicon links')}
          fact={optionsFact('link')}
        />

        <StepLine
          stepKey="translate"
          label={t('Translations')}
          on={translateOn}
          disabled={!translateSpot.service}
          onToggle={toggleStep}
          spot={translateSpot}
          unavailable={serviceHint(translateSpot, t('No translation service is online.'))}
          help={t(
            'A model drafts a free translation for every sentence, from the words and any glosses. Translations a person wrote are left alone. Earlier machine drafts are refreshed.',
          )}
          helpLabel={t('About translations')}
          fact={optionsFact('translate')}
        />
      </div>

      {optionSteps.length > 0 && (
        <section className="flex flex-col gap-3">
          <button
            type="button"
            className="flex items-center gap-1 self-start text-sm font-medium text-muted-foreground hover:text-foreground"
            aria-expanded={optionsOpen}
            onClick={() => setOptionsOpen((v) => !v)}
          >
            {optionsOpen ? (
              <ChevronDown className="h-4 w-4" />
            ) : (
              <ChevronRight className="h-4 w-4 rtl:rotate-180" />
            )}
            {t('Options')}
          </button>
          {optionsOpen &&
            optionSteps.map((o) => (
              <StepOptions
                key={o.key}
                stepKey={o.key}
                label={o.label}
                spot={o.spot}
                replace={o.replace}
              />
            ))}
        </section>
      )}
    </ServiceRunDialog>
  );
};

// Whether a method declares the shared one-run opt-in `overwrite` as a switch,
// which the dialog draws itself, labelled by what its step replaces.
const hasReplace = (spot) =>
  !!spot?.params?.schema?.some((p) => p.key === 'overwrite' && p.type === 'boolean');

// One step on one line: its checkbox and name, its method (a picker, or the
// one method stated), and a help popover with what the step does and what its
// method is. A step that cannot run says why in its method's place.
const StepLine = ({
  stepKey,
  label,
  on,
  disabled = false,
  onToggle,
  spot = null,
  method = null,
  unavailable = null,
  help,
  helpLabel,
  fact = null,
}) => {
  // The one-run opt-ins go back to their defaults each time the dialog opens.
  useDisarmOnShow(spot);
  const id = `auto-analyze-step-${stepKey}`;
  let shown = method;
  if (unavailable) shown = <p className="text-sm text-muted-foreground">{unavailable}</p>;
  else if (spot)
    shown = <ServiceMethodChoice spot={spot} disabled={!on} compact ariaLabel={t('Method')} />;
  return (
    <div role="group" aria-label={label} className="flex flex-col">
      <div className="grid min-h-9 grid-cols-[minmax(7rem,12rem)_minmax(0,1fr)_auto] items-center gap-3">
        <label htmlFor={id} className="flex items-center gap-2 text-sm font-medium">
          <input
            id={id}
            type="checkbox"
            className="h-4 w-4 accent-primary"
            checked={on}
            disabled={disabled}
            onChange={(e) => onToggle(stepKey, e.target.checked)}
            aria-label={label}
          />
          <span className={disabled ? 'text-muted-foreground' : undefined}>{label}</span>
        </label>
        <div className={`min-w-0 ${on || unavailable ? '' : 'opacity-60'}`}>{shown}</div>
        <StepHelp label={helpLabel} text={help} spot={unavailable ? null : spot} />
      </div>
      {fact && <p className="ms-6 text-xs font-medium text-foreground">{fact}</p>}
    </div>
  );
};

// What a step does, and what its chosen method is: a built-in's line, or a
// service's own summary (its author's Markdown, through the shared renderer).
const StepHelp = ({ label, text, spot }) => {
  const service = spot?.service ?? null;
  const builtin = spot?.builtin ?? null;
  const summary = service ? getServiceSummary(service) : null;
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="h-6 w-6 text-muted-foreground"
          aria-label={label}
        >
          <Info className="h-4 w-4" />
        </Button>
      </PopoverTrigger>
      {/* Never taller than the room the window leaves it, or its end is off
          screen where no scrolling reaches it. */}
      <PopoverContent
        align="end"
        collisionPadding={8}
        className="flex max-h-[min(20rem,var(--radix-popover-content-available-height))] w-96 flex-col gap-2 overflow-y-auto"
      >
        <p className="text-sm">{text}</p>
        {builtin?.description && (
          <p className="text-sm text-muted-foreground">{builtin.description}</p>
        )}
        {service && summary && (
          <div>
            {service.serviceName && (
              <p className="mb-1 text-sm font-semibold">{service.serviceName}</p>
            )}
            <SafeMarkdown className="text-sm text-muted-foreground" breaks={false}>
              {summary}
            </SafeMarkdown>
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
};

// One step's options: its replace switch, labelled by what it replaces, then
// whatever else its method declares.
const StepOptions = ({ stepKey, label, spot, replace }) => {
  const switchId = `auto-analyze-${stepKey}-overwrite`;
  return (
    <div className="flex flex-col gap-2 border-s ps-3">
      <p className="text-xs font-medium text-muted-foreground">{label}</p>
      {hasReplace(spot) && (
        <div className="flex items-center gap-2">
          <Switch
            id={switchId}
            checked={spot.params.values?.overwrite === true}
            onCheckedChange={(v) => spot.params.setParam('overwrite', v)}
          />
          <Label htmlFor={switchId} className="text-sm font-normal">
            {replace}
          </Label>
        </div>
      )}
      <ServiceMethodOptions spot={spot} omit={['overwrite']} idPrefix={`auto-analyze-${stepKey}`} />
    </div>
  );
};
