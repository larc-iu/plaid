// The screen of the ELAN, TextGrid and subtitle import once the files are
// read, with no server behind it: on the left the tiers, one tab for each
// structure of tiers in the upload, gone through one by one, each holding
// the structure's drawing with each tier's setting at the end of its line,
// In Plaid under it (ElanStructure), and the foot button. On the right a
// slot for a chat, then the action card: its counts, the tiers unassigned,
// the changes on import, and a slot for the action itself.
//
// Two shells mount it. The app's (ElanImport.jsx) adds the project, the
// assistant, the recordings, the vocabulary and the import run. The
// converter's page (src/convertPage/) adds the output format, Convert and
// the download. Each host passes its words for what it does with the files
// (hostWords.js). Nothing here reads a project, a client or a server: every
// number comes from the outcomes of `tbl` (useElanImport).

import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight, Check, Loader2 } from 'lucide-react';
import { Link, useLocation } from 'react-router-dom';
import { Button } from '@ui/components/ui/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@ui/components/ui/tabs';
import { useTabParam } from '@ui/hooks/useTabParam.js';
import { cn } from '@ui/lib/utils';
import { TYPE } from '@ui/lib/typeScale.js';
import { listOf, t } from '@ui/lib/i18n.js';
import { BECOMES, ONCE, closedChoices, keyGroups, tierKeys } from '@/import/elan/settings';
import { namedFiles } from '@/import/elan/counts';
import { elanCounts } from '@/import/elan/preview.js';
import { ElanStructure } from './ElanStructure.jsx';
import { screenReady } from './screenState.js';
import { BECOMES_GROUPS, becomesHelp, becomesLabel } from './becomesLabels.js';
import { tierLabels } from './tierLabels.js';
import { ChangesOnImport } from './ElanChanges.jsx';
import { ElanLost } from './ElanLost.jsx';
import { ValueListButton } from './ValueListButton.jsx';
import { lostValues } from './lostValues.js';
import { CARD } from './screenState.js';
import { HostWords, IMPORT_WORDS, useHostWords } from './hostWords.js';

/** The keys of structure `st` with no setting in `settings`. */
const unsetKeys = (st, settings) =>
  new Set(st.files.flatMap((f) => [...tierKeys(f).values()].filter((k) => !settings.has(k))));

/**
 * More information: each setting of the menu, by its heading, with one
 * line, then the speaker box, then what gray values in the drawing mean.
 */
const ChoicesHelp = () => {
  const words = useHostWords();
  return (
    <details className="-mt-2 text-xs" data-choices-help>
      <summary className="w-fit cursor-pointer text-muted-foreground hover:text-foreground">
        {t('More information')}
      </summary>
      <div className="mt-2 flex flex-col gap-2 rounded-md border bg-muted/30 px-3 py-2">
        {[...BECOMES_GROUPS.map((g) => [t(g.label), g.choices]), [null, [BECOMES.OUT]]].map(
          ([heading, choices]) => (
            <section key={heading ?? 'out'} aria-label={heading ?? undefined}>
              {heading && <h3 className="mb-0.5 font-semibold">{heading}</h3>}
              <dl className="grid grid-cols-[minmax(8rem,max-content)_1fr] gap-x-3 gap-y-0.5">
                {choices.map((b) => (
                  <div key={b} className="contents" data-choice-help={b}>
                    <dt className="font-medium">{becomesLabel(b)}</dt>
                    <dd className="text-muted-foreground">
                      {b === BECOMES.OUT ? t(words.leaveOutHelp) : becomesHelp(b)}
                    </dd>
                  </div>
                ))}
              </dl>
            </section>
          ),
        )}
        <p className="text-muted-foreground" data-speaker-help>
          {t(
            'Speaker: from the tier’s name, as in tx@Ana, else from the file. A new name renames that speaker on every tier, and an empty box restores the file’s name. A tier’s values go on its own speaker’s sentences, words and morphemes.',
          )}
        </p>
        <p className="text-muted-foreground" data-gray-help>
          {t(words.grayHelp)}
        </p>
      </div>
    </details>
  );
};

const NO_VIEW = Object.freeze({ file: null, index: null, mark: null });

/**
 * @param tbl  useElanImport's state, with files read
 * @param options  `{fields, entryFields, glossField}`, the names a field's box offers
 * @param editable  whether the settings may change
 * @param frozen  whether the action card is off
 * @param links  whether the tabs and the foot's "Go to pattern" are links of
 *   the address (the app), or buttons that keep the tab in memory (a page
 *   with no address of its own)
 * @param title  the action card's heading
 * @param changes  useImportChanges(tbl)
 * @param chat  a function of the labels of a list of tier keys giving the
 *   chat's card content, or null for no chat
 * @param action  what the action card holds under its counts
 * @param words  the host's words (hostWords.js): IMPORT_WORDS in the app,
 *   CONVERT_WORDS on the converter's page
 */
export const ElanScreen = ({
  tbl,
  options,
  editable,
  frozen = false,
  links = true,
  title,
  changes,
  chat = null,
  action = null,
  words = IMPORT_WORDS,
}) => {
  const tableRef = useRef(null);
  const location = useLocation();

  // Each structure's view, by its key: the file drawn, its sentence, and a
  // value Show one points at (ElanStructure).
  const [views, setViews] = useState(() => new Map());
  const viewOf = (key) => views.get(key) ?? NO_VIEW;
  const setView = (key, v) => setViews((m) => new Map(m).set(key, v));
  const { structures, setPreviewFiles } = tbl;
  // How many tiers of each structure are not chosen yet: a tier set in one
  // structure is set in every structure that has it.
  const left = useMemo(
    () => structures.map((st) => unsetKeys(st, tbl.settings).size),
    [structures, tbl.settings],
  );
  // The settings of ONCE closed to each tier while another tier of one of
  // its patterns has them and the two clash (closedChoices).
  const closed = useMemo(
    () => closedChoices(keyGroups(tbl.files), tbl.settings),
    [tbl.files, tbl.settings],
  );
  // The structure shown, by its number, in the address (`?structure=2`).
  const numbers = useMemo(() => structures.map((_, i) => String(i + 1)), [structures]);
  const [tab, setTab, tabHref] = useTabParam(numbers, '1', { param: 'structure' });
  const shown = Math.max(0, numbers.indexOf(tab));
  // The next structure after the one shown with tiers to choose, in order
  // and round to the first, or -1.
  const nextAfter = (i, open) => {
    for (let k = 1; k < structures.length; k += 1) {
      const j = (i + k) % structures.length;
      if (open(j)) return j;
    }
    return -1;
  };
  const nextOpen = nextAfter(shown, (j) => left[j] > 0);
  // The patterns with two tiers of Glosses or of Morpheme Type that clash,
  // which refuse the action (twiceOnce): never Done.
  const twiceIn = new Set(tbl.twice.map((x) => x.group));
  // The patterns with no tier on Sentences, which refuse the action too.
  const noSentencesIn = (i) =>
    !structures[i].files.some((f) =>
      [...tierKeys(f).values()].some((k) => tbl.settings.get(k)?.becomes === BECOMES.SENTENCES),
    );
  const shownFile = structures.length
    ? (
        structures[shown].files.find((f) => f.fileName === viewOf(structures[shown].key).file) ??
        structures[shown].files[0]
      ).fileName
    : null;
  useEffect(() => setPreviewFiles(shownFile ? [shownFile] : []), [shownFile, setPreviewFiles]);

  // Show one: the file of an outcome in its structure's drawing, which opens
  // the sentence that shows the value, marked (ElanStructure). `seek` is the
  // value until its drawing has scrolled to it (ElanDrawing).
  const seek = useRef(null);
  const showOutcome = (o) => {
    const i = structures.findIndex((st) => st.files.some((x) => x.fileName === o.file));
    if (i < 0) return;
    seek.current = o.ann;
    setView(structures[i].key, {
      file: o.file,
      index: null,
      mark: o.ann,
      tier: o.tier,
      lost: !o.to,
    });
    if (i !== shown) setTab(String(i + 1));
    else
      tableRef.current
        ?.querySelector(`[data-structure="${i + 1}"]`)
        ?.scrollIntoView?.({ block: 'nearest' });
  };

  // The values not imported, which the card steps through as Show one shows
  // one, its reason beside it while the focus is on the card's buttons.
  const lost = useMemo(
    () => (tbl.build ? lostValues(structures, tbl.build.outcomes) : []),
    [structures, tbl.build],
  );
  const [stepping, setStepping] = useState(false);
  const { mark } = structures.length ? viewOf(structures[shown].key) : NO_VIEW;

  // A row not chosen once chosen with the pointer hands the focus to the
  // next row not chosen below it, so the few picks of a batch go one after
  // another. A choice by a key keeps the focus where it is: a closed menu
  // changes on every arrow and letter, and the next key must not land on
  // another tier's menu.
  const chosenFrom = useRef(null);
  const byPointer = useRef(false);
  const onSet = (key, value) => {
    if (!tbl.settings.has(key) && byPointer.current) {
      chosenFrom.current = document.activeElement?.closest?.('[data-row-key]') ?? null;
    }
    tbl.setTier(key, value);
  };
  useEffect(() => {
    const from = chosenFrom.current;
    if (!from) return;
    chosenFrom.current = null;
    const els = [...(tableRef.current?.querySelectorAll('[data-row-key]') ?? [])];
    const i = els.indexOf(from);
    if (i < 0) return;
    els
      .slice(i + 1)
      .map((el) => el.querySelector('select[data-becomes]'))
      .find((sel) => sel && !sel.disabled && sel.value === '')
      ?.focus();
  }, [tbl.settings]);
  // The first tier not chosen, in the first structure with one: its tab
  // shown, then its menu given the focus.
  const focusUnchosen = useRef(false);
  const focusFirstUnchosen = () =>
    tableRef.current?.querySelector('[data-unchosen] select[data-becomes]')?.focus();
  const toFirstUnchosen = () => {
    const i = left.findIndex((n) => n > 0);
    if (i < 0) return;
    if (i === shown) focusFirstUnchosen();
    else {
      focusUnchosen.current = true;
      setTab(String(i + 1));
    }
  };
  // The foot's move to another structure hands the focus to its tab.
  const focusTab = useRef(false);
  const toStructure = (j) => {
    focusTab.current = true;
    setTab(numbers[j]);
  };
  // The foot's last button, with no structure after it, hands the focus to
  // the host's action (`data-screen-action`) once it is on, else to the tab
  // shown (the tiers where there are no tabs), once the build has caught up.
  // Not where the person has gone on to another control meanwhile. `focusAction`
  // holds what had the focus as the button was pressed.
  const focusAction = useRef(null);
  useEffect(() => {
    if (!focusAction.current || tbl.building) return;
    const { from } = focusAction.current;
    focusAction.current = null;
    const ready = screenReady(tbl);
    // After the host's own effects, which turn its action on.
    setTimeout(() => {
      const now = document.activeElement;
      if (now && now !== document.body && now !== from) return;
      const action = document.querySelector('[data-screen-action]');
      if (ready && action && !action.disabled) action.focus();
      else
        (
          tableRef.current?.querySelector('[role="tab"][data-state="active"]') ?? tableRef.current
        )?.focus();
    }, 0);
  });
  useEffect(() => {
    if (focusTab.current) {
      focusTab.current = false;
      tableRef.current?.querySelector('[role="tab"][data-state="active"]')?.focus();
    }
    if (!focusUnchosen.current) return;
    focusUnchosen.current = false;
    focusFirstUnchosen();
  }, [tab]);

  // Files given but no build: a breach of the outcomes' invariant.
  const broken = !!tbl.files.length && !tbl.build && !tbl.building;
  // Each tier on screen by its label, never its key (tierLabels.js). With no
  // list, the whole upload's.
  const allLabels = useMemo(() => tierLabels(tbl.summary), [tbl.summary]);
  const labelsOf = (keys) => (keys ? tierLabels(tbl.summary, keys) : allLabels);

  // One structure's drawing and In Plaid.
  const structureView = (i) => {
    const st = structures[i];
    return (
      <ElanStructure
        key={st.key}
        structure={st}
        number={i + 1}
        count={structures.length}
        view={viewOf(st.key)}
        onView={(v) => setView(st.key, v)}
        preview={tbl.previews.get(shownFile) ?? null}
        settings={tbl.settings}
        chosen={tbl.chosen}
        by={tbl.by}
        counts={tbl.counts}
        total={tbl.files.length}
        options={options}
        disabled={!editable}
        busy={tbl.building}
        onSet={onSet}
        onSpeaker={tbl.setSpeaker}
        onShow={showOutcome}
        seek={seek}
        saysWhy={stepping}
        labelsOf={labelsOf}
        closed={closed}
      />
    );
  };
  // The foot of structure i, one button: while it has tiers unassigned, it
  // leaves out exactly those (a tier of the same key elsewhere is the same
  // setting) and goes to the next structure still open, if any. Otherwise it
  // goes to the next structure open. Nothing open anywhere, no button.
  const foot = (i) => {
    if (left[i]) {
      const gone = unsetKeys(structures[i], tbl.settings);
      const after = nextAfter(i, (j) =>
        [...unsetKeys(structures[j], tbl.settings)].some((k) => !gone.has(k)),
      );
      const off = !editable || !tbl.hasSentences;
      return (
        <div className="flex flex-wrap items-baseline justify-end gap-x-3 gap-y-2">
          {editable && !tbl.hasSentences && (
            <span className="text-xs text-muted-foreground" data-leave-out-hint>
              {t('Assign a tier to Sentences first.')}
            </span>
          )}
          <Button
            type="button"
            variant="outline"
            data-leave-out
            disabled={off}
            onClick={() => {
              tbl.leaveOut(structures[i].files);
              if (after >= 0) toStructure(after);
              else focusAction.current = { from: document.activeElement };
            }}
          >
            {after >= 0
              ? t('Leave out {n} unassigned, go to pattern {i}', { n: left[i], i: after + 1 })
              : t('Leave out {n} unassigned', { n: left[i] })}
            {after >= 0 && <ArrowRight className="h-4 w-4" aria-hidden />}
          </Button>
        </div>
      );
    }
    if (nextOpen < 0) return null;
    const words = (
      <>
        {t('Go to pattern {i}', { i: nextOpen + 1 })}
        <ArrowRight className="h-4 w-4" aria-hidden />
      </>
    );
    return (
      <div className="flex justify-end">
        {links ? (
          <Button asChild data-next-structure>
            <Link
              to={tabHref(location.pathname, numbers[nextOpen])}
              onClick={() => (focusTab.current = true)}
            >
              {words}
            </Link>
          </Button>
        ) : (
          <Button type="button" data-next-structure onClick={() => toStructure(nextOpen)}>
            {words}
          </Button>
        )}
      </div>
    );
  };
  return (
    // Left, the tiers over In Plaid. Right, the chat and the action card. One
    // column below lg.
    <HostWords.Provider value={words}>
      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(18rem,22rem)]">
        <div className="flex min-w-0 flex-col gap-4">
          <fieldset disabled={!editable} className="contents">
            <section
              ref={tableRef}
              tabIndex={-1}
              onPointerDownCapture={() => (byPointer.current = true)}
              onKeyDownCapture={() => (byPointer.current = false)}
              className="flex min-w-0 flex-col gap-4 outline-none"
              aria-label={t('Tiers')}
            >
              <p className="text-xs text-muted-foreground">
                {t(structures.length > 1 ? words.intro : words.introOne)}
              </p>
              <ChoicesHelp />
              {structures.length > 1 ? (
                <Tabs value={tab} onValueChange={setTab}>
                  <TabsList aria-label={t('Patterns')}>
                    {structures.map((st, i) => (
                      <TabsTrigger
                        key={st.key}
                        value={numbers[i]}
                        to={links ? tabHref(location.pathname, numbers[i]) : undefined}
                        data-left={left[i]}
                      >
                        {t('Pattern {i}', { i: i + 1 })}
                        <span className="text-xs tabular-nums text-muted-foreground">
                          {t('{n, plural, one {# file} other {# files}}', { n: st.files.length })}
                        </span>
                        {left[i] ? (
                          <span className="text-xs tabular-nums text-muted-foreground">
                            {t('{n} unassigned', { n: left[i] })}
                          </span>
                        ) : twiceIn.has(i) ? (
                          <span className="text-xs text-muted-foreground" data-twice-tab>
                            {ONCE.map((b) => [
                              b,
                              new Set(
                                tbl.twice
                                  .filter((x) => x.group === i && x.becomes === b)
                                  .flatMap((x) => x.keys),
                              ).size,
                            ])
                              .filter(([, n]) => n)
                              .map(([b, n]) =>
                                t('{choice} on {n} tiers', { choice: becomesLabel(b), n }),
                              )
                              .join(', ')}
                          </span>
                        ) : noSentencesIn(i) ? (
                          <span className="text-xs text-muted-foreground" data-no-sentences-tab>
                            {t('No tier on Sentences')}
                          </span>
                        ) : (
                          <span className="flex items-center gap-0.5 text-xs text-muted-foreground">
                            <Check className="h-3.5 w-3.5" aria-hidden />
                            {t('Done')}
                          </span>
                        )}
                      </TabsTrigger>
                    ))}
                  </TabsList>
                  <TabsContent value={tab} className="mt-3 flex flex-col gap-3">
                    {structureView(shown)}
                    {foot(shown)}
                  </TabsContent>
                </Tabs>
              ) : (
                structures.length > 0 && (
                  <>
                    {structureView(0)}
                    {foot(0)}
                  </>
                )
              )}
            </section>
          </fieldset>
        </div>
        <aside className="flex min-w-0 flex-col gap-4 lg:sticky lg:top-[4.5rem] lg:self-start">
          {chat && <section className={CARD}>{chat(labelsOf)}</section>}
          <fieldset disabled={frozen} className="contents">
            <section className={CARD} aria-labelledby="import-card">
              <h2 id="import-card" className={TYPE.card}>
                {title}
              </h2>
              <p className="text-sm text-muted-foreground" aria-busy={tbl.building || undefined}>
                {tbl.building && (
                  <span className="me-1.5 inline-flex items-center gap-1" data-building>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
                    {t('Updating')}
                  </span>
                )}
                <span className={cn(tbl.building && 'opacity-50')}>{elanCounts(tbl.build)}</span>
              </p>
              {tbl.unchosen.length > 0 && (
                <p className="mt-2 text-sm">
                  <button
                    type="button"
                    className="underline underline-offset-2 hover:text-foreground"
                    onClick={toFirstUnchosen}
                  >
                    {t('{n, plural, one {# tier unassigned} other {# tiers unassigned}}', {
                      n: tbl.unchosen.length,
                    })}
                  </button>
                </p>
              )}
              {tbl.withoutSentences.length > 0 && (
                <p className="mt-2 text-sm" data-without-sentences>
                  {t(
                    '{n, plural, one {No tier is assigned to Sentences in {files}.} other {No tier is assigned to Sentences in # files: {files}.}}',
                    { n: tbl.withoutSentences.length, files: namedFiles(tbl.withoutSentences) },
                  )}
                  {tbl.wordsUnder?.length > 0 && (
                    <>
                      {' '}
                      <span data-words-under>
                        {t(
                          '{n, plural, one {The words are under {tiers}. Assign it to Sentences.} other {The words are under {tiers}. Assign them to Sentences.}}',
                          {
                            n: tbl.wordsUnder.length,
                            tiers: listOf(tbl.wordsUnder.map((k) => allLabels.get(k) ?? k)),
                          },
                        )}
                      </span>
                    </>
                  )}
                </p>
              )}
              {tbl.twice.map((x) => {
                const v = {
                  n: x.keys.length,
                  i: x.group + 1,
                  choice: becomesLabel(x.becomes),
                  tiers: [...labelsOf(x.keys).values()].join(', '),
                  under: x.under ? (allLabels.get(x.under) ?? x.under) : '',
                  loose: listOf(x.loose.map((k) => allLabels.get(k) ?? k)),
                };
                const many = structures.length > 1;
                return (
                  <p key={`${x.group} ${x.becomes} ${x.under}`} className="mt-2 text-sm" data-twice>
                    {x.under
                      ? many
                        ? t(
                            '{n, plural, =2 {Pattern {i}: 2 tiers under {under} assigned to {choice} ({tiers}). Assign one elsewhere.} other {Pattern {i}: # tiers under {under} assigned to {choice} ({tiers}). Assign all but one elsewhere.}}',
                            v,
                          )
                        : t(
                            '{n, plural, =2 {2 tiers under {under} assigned to {choice} ({tiers}). Assign one elsewhere.} other {# tiers under {under} assigned to {choice} ({tiers}). Assign all but one elsewhere.}}',
                            v,
                          )
                      : x.keys.length > 2 && x.loose.length < x.keys.length
                        ? many
                          ? t(
                              'Pattern {i}: {n} tiers assigned to {choice} ({tiers}), {loose} under no tier on Morphemes. Assign {loose} elsewhere.',
                              v,
                            )
                          : t(
                              '{n} tiers assigned to {choice} ({tiers}), {loose} under no tier on Morphemes. Assign {loose} elsewhere.',
                              v,
                            )
                        : many
                          ? t(
                              '{n, plural, =2 {Pattern {i}: 2 tiers assigned to {choice} ({tiers}), {loose} under no tier on Morphemes. Assign one elsewhere.} other {Pattern {i}: # tiers assigned to {choice} ({tiers}), {loose} under no tier on Morphemes. Assign all but one elsewhere.}}',
                              v,
                            )
                          : t(
                              '{n, plural, =2 {2 tiers assigned to {choice} ({tiers}), {loose} under no tier on Morphemes. Assign one elsewhere.} other {# tiers assigned to {choice} ({tiers}), {loose} under no tier on Morphemes. Assign all but one elsewhere.}}',
                              v,
                            )}
                  </p>
                );
              })}
              {tbl.doubled?.map((x) => (
                <p key={`${x.key} ${x.over}`} className="mt-2 text-sm" data-doubled>
                  {t(x.over.length > 1 ? words.repeated : words.doubled, {
                    tier: allLabels.get(x.key) ?? x.key,
                    over: listOf(x.over.map((k) => allLabels.get(k) ?? k)),
                    n: x.over.length + 1,
                  })}
                </p>
              ))}
              {broken && (
                <p className="mt-2 text-sm text-destructive">
                  {t('Plaid could not prepare these files.')}
                </p>
              )}
              <ElanLost
                lost={lost}
                shown={mark ? { file: shownFile, ann: mark } : null}
                busy={tbl.building}
                onStep={(o) => {
                  showOutcome(o);
                  setStepping(true);
                }}
                onLeave={() => setStepping(false)}
              />
              <ChangesOnImport changes={changes} className="mt-3" />
              {tbl.build && <ValueListButton tbl={tbl} />}
              {action}
            </section>
          </fieldset>
        </aside>
      </div>
    </HostWords.Provider>
  );
};
