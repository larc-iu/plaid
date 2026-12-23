import { useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Input } from '@ui/components/ui/input';
import { Label } from '@ui/components/ui/label';
import { Button } from '@ui/components/ui/button';
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
} from '@ui/components/ui/select';
import { SegmentedControl } from '@ui/components/shared/SegmentedControl.jsx';
import { isEnter } from '@ui/lib/chords.js';
import { msg, t, tx } from '@ui/lib/i18n.js';
import { notifySuccess, notifyWarning } from '@/utils/feedback';
import { MODES, readingTagset, tagsetEnforces, validateValue } from '@/domain/tagsets';
import { violationText } from '@/domain/tagsetText.js';
import { scopeTextClass } from '@/domain/scopeColors';
import { fieldApplyLabel } from '@/domain/editLabels.js';
import { SearchPatternError, targetChoices } from '@/search/index.js';
import { MATCH_TYPES, searchDomains } from '../search/searchQueries.js';
import { PatternBox } from '../search/PatternBox.jsx';
import { PatternHelp } from '../search/PatternHelp.jsx';
import { SimpleForm } from '../search/SimpleForm.jsx';
import { useSimpleForm } from '../search/useSimpleForm.js';
import { blank, buildChange, CHANGE_ACTIONS } from './bulkPlan.js';
import { TooManyMatchesError, planField, applyField } from './bulkRunner.js';
import { notifyStopped, skippedNote, tagsetForTarget, useRun, useWriter } from './bulkShared.js';
import {
  ApplyBar,
  ChangeGrid,
  MatchGroups,
  PreviewDropped,
  Progress,
  SelectionSummary,
  SubstitutionFields,
} from './parts.jsx';
import { usePreviewFocus } from './usePreviewFocus.js';

// Replace in a field: a search pattern finds what to change, and the values of
// one field of it are replaced, set or cleared.

// "3 values replaced and 2 cleared in Gloss", or with `will`, "… will be
// replaced …". A clear is a row left with nothing. `field` is the field's name
// as shown.
const changeText = (action, changed, cleared, field, will = false) => {
  if (action === 'set')
    return will
      ? t('{n, plural, one {# value} other {# values}} will be set in {field}', {
          n: changed,
          field,
        })
      : t('{n, plural, one {# value} other {# values}} set in {field}', { n: changed, field });
  const replaced = changed - cleared;
  if (replaced && cleared)
    return will
      ? t(
          '{replaced, plural, one {# value} other {# values}} will be replaced and {cleared} will be cleared in {field}',
          { replaced, cleared, field },
        )
      : t(
          '{replaced, plural, one {# value} other {# values}} replaced and {cleared} cleared in {field}',
          { replaced, cleared, field },
        );
  if (cleared || action === 'clear')
    return will
      ? t('{n, plural, one {# value} other {# values}} will be cleared in {field}', {
          n: cleared,
          field,
        })
      : t('{n, plural, one {# value} other {# values}} cleared in {field}', { n: cleared, field });
  return will
    ? t('{n, plural, one {# value} other {# values}} will be replaced in {field}', {
        n: replaced,
        field,
      })
    : t('{n, plural, one {# value} other {# values}} replaced in {field}', { n: replaced, field });
};

const NAMED_UNIT = {
  s: msg('@{name} (sentence)'),
  w: msg('@{name} (word)'),
  m: msg('@{name} (morpheme)'),
};

const NO_FIELD = {
  s: msg('No sentence field in this project.'),
  w: msg('No word field in this project.'),
  m: msg('No morpheme field in this project.'),
};

const SCOPE_OF_UNIT = { s: 'sentence', w: 'word', m: 'morpheme' };

// One field match: the word (and morpheme) it sits under as context, then the
// field's before → after.
const FieldChange = ({ row, target }) => {
  const lines = [];
  if (row.word != null)
    lines.push({ label: t('Word'), cls: scopeTextClass('word'), from: row.word });
  if (row.morpheme != null)
    lines.push({ label: t('Morpheme'), cls: scopeTextClass('morpheme'), from: row.morpheme });
  const scope = target.kind === 'morpheme' ? 'morpheme' : target.scope;
  lines.push({
    label: target.kind === 'morpheme' ? t('Morpheme form') : target.field,
    cls: scopeTextClass(scope),
    from: row.old,
    to: row.new,
  });
  return (
    <>
      <ChangeGrid lines={lines} />
      {row.invalid === 'tagset' && <p className="mt-1 text-xs text-destructive">{row.why}</p>}
      {row.invalid === 'empty' && (
        <p className="mt-1 text-xs text-destructive">{t('Empty form, so it will be skipped.')}</p>
      )}
      {row.invalid === 'formless' && (
        <p className="mt-1 text-xs text-destructive">
          {t('Spelled as its word, so it will be skipped. Respell the word to change it.')}
        </p>
      )}
      {row.invalid === 'pieces' && (
        <p className="mt-1 text-xs text-destructive">
          {t('Not the same number of pieces (“_” between them), so it will be skipped.')}
        </p>
      )}
      {!row.invalid && row.kind === 'span' && blank(row.new) && (
        <p className="mt-1 text-xs text-muted-foreground">{t('Clears the value.')}</p>
      )}
    </>
  );
};

export const FieldPanel = ({ project, projectId, client, layerInfo }) => {
  const writer = useWriter(project);
  const domains = useMemo(() => searchDomains(layerInfo, []), [layerInfo]);
  // A space is text to replace, as in `go away` to `go.away`.
  const form = useSimpleForm(domains);
  // A link fills the form in: `q` the pattern, which the Search tab writes too,
  // and from Validation `in` the field, `find` the text in its value, `match`
  // how, `repl` the replacement.
  const [params] = useSearchParams();
  // How many times a change has been sent, whatever came of it.
  const [applies, setApplies] = useState(0);
  const [pattern, setPattern] = useState(() => params.get('q') || '');
  const [named, setNamed] = useState(null);
  const [fieldId, setFieldId] = useState(() => params.get('in') || '');
  const [action, setAction] = useState('replace');
  const [find, setFind] = useState(() => params.get('find') || '');
  const [matchType, setMatchType] = useState(() => {
    const asked = params.get('match');
    return MATCH_TYPES.some((m) => m.id === asked) ? asked : 'contains';
  });
  const [repl, setRepl] = useState(() => params.get('repl') || '');
  const [value, setValue] = useState('');
  const [patternError, setPatternError] = useState(null);

  // The items of the pattern that can be changed. An unfinished pattern has
  // none, and is not called wrong until a Preview is asked for.
  const choices = useMemo(() => {
    if (!pattern.trim()) return { targets: [], offers: [] };
    try {
      return targetChoices(pattern);
    } catch (error) {
      if (!(error instanceof SearchPatternError)) throw error;
      return { targets: [], offers: [], error };
    }
  }, [pattern]);
  const item =
    choices.targets.length === 1
      ? choices.targets[0]
      : (choices.targets.find((x) => x.name === named) ?? null);
  const fields = useMemo(() => {
    if (!item) return [];
    return [
      ...domains.filter((d) => d.kind === 'span' && d.scope === SCOPE_OF_UNIT[item.unit]),
      ...(item.unit === 'm'
        ? domains
            .filter((d) => d.kind === 'morpheme')
            .map((d) => ({ ...d, label: t('Morpheme form') }))
        : []),
    ];
  }, [domains, item]);
  const target = fields.length === 1 ? fields[0] : (fields.find((d) => d.id === fieldId) ?? null);
  const tagset = useMemo(
    () => tagsetForTarget(target, layerInfo, project),
    [target, layerInfo, project],
  );
  // A morpheme always has a form, so clearing one is not offered.
  const actions = CHANGE_ACTIONS.filter((a) => a.id !== 'clear' || target?.kind !== 'morpheme');
  const act = actions.some((a) => a.id === action) ? action : 'replace';
  const change = useMemo(
    () => buildChange({ action: act, find, matchType, repl, value }),
    [act, find, matchType, repl, value],
  );
  const complete =
    !!target && !change.error && (act === 'replace' ? !!find : act === 'clear' || !blank(value));

  const editPattern = (next) => {
    setPattern(next);
    setPatternError(null);
  };
  // The simple form writes the pattern, and the change of the same field.
  const write = () => {
    const next = form.written();
    if (!next) return;
    editPattern(next);
    if (form.domain.kind !== 'token') setFieldId(form.domain.id);
    setFind(form.text);
    setMatchType(form.matchType);
  };

  // All that a preview is made from.
  const inputs = JSON.stringify([
    pattern,
    item?.name,
    target?.id,
    act,
    find,
    matchType,
    repl,
    value,
  ]);
  const r = useRun(inputs);
  const { plan } = r;
  const results = usePreviewFocus(inputs);
  const ready = !r.busy && (complete || !!choices.error);
  const preview = async () => {
    if (!ready) return;
    if (choices.error) {
      r.setPlan(null);
      setPatternError(choices.error);
      return;
    }
    setPatternError(null);
    results.begin();
    const made = await r.run(
      'Preview',
      async (onProgress) => {
        try {
          return await planField(
            client,
            project,
            layerInfo,
            {
              pattern,
              name: item.name,
              target,
              change,
              // Under mixed, a gloss is read by its morpheme's type, which the
              // lexicon can give.
              entryTypes: tagset?.mode === MODES.MIXED,
            },
            onProgress,
          );
        } catch (err) {
          if (!(err instanceof SearchPatternError || err instanceof TooManyMatchesError)) throw err;
          // Shown once the run answers, which it does only for this form.
          return { patternError: err };
        }
      },
      { reset: true },
    );
    if (!made) return;
    if (made.patternError) {
      setPatternError(made.patternError);
      return;
    }
    // An enforcing tagset refuses the values this change would produce. Flag
    // rows and leave them unticked rather than blocking the whole preview: the
    // rest of the change is usually fine, and seeing WHICH values are refused
    // is how you decide whether to fix the replacement or the tagset. A value
    // left empty is cleared, which no tagset refuses.
    const rows = tagsetEnforces(tagset)
      ? made.rows.map((x) => {
          if (x.invalid || blank(x.new)) return x;
          const violations = validateValue(x.new, readingTagset(tagset, x.reading));
          return violations.length
            ? { ...x, invalid: 'tagset', why: violationText(violations, tagset) }
            : x;
        })
      : made.rows;
    r.setPlan({ ...made, rows, change: { action: act, find, repl, value }, target, tagset });
    results.shown();
    r.setSelected(new Set(rows.filter((x) => !x.invalid).map((x) => x.id)));
  };

  // What an Apply sends: the selected rows a stopped Apply has not already
  // sent or skipped (`applied`), so the count and the confirm say what is left.
  const selectedRows = plan ? plan.rows.filter((x) => r.selected.has(x.id) && !x.applied) : [];
  const selectableRow = (x) => !x.invalid && !x.applied;
  const morphemeTarget = plan?.target?.kind === 'morpheme';
  // The audit label's name for the field, which is stored and stays English.
  const targetLabel = morphemeTarget ? 'morpheme form' : plan?.target?.field; // i18n-ignore: an audit label, stored on the server
  // The same field as the person reads it.
  const targetShown = morphemeTarget ? t('morpheme form') : plan?.target?.field;
  const writableRows = selectedRows.filter((x) => !x.invalid);
  const clearing = writableRows.filter((x) => x.kind === 'span' && blank(x.new)).length;
  const willChange = changeText(
    plan?.change.action,
    writableRows.length,
    clearing,
    targetShown,
    true,
  );

  const doApply = async () => {
    // Ticking a flagged row by hand does not make it writable: the same rule
    // that stops it being typed stops it being bulk-written.
    const { change: made } = plan;
    const res = await r.run('Apply', (onProgress) =>
      applyField(
        client,
        { rows: writableRows, versions: plan.versions, replan: plan.replan },
        {
          writer,
          action: made.action,
          label: fieldApplyLabel({ ...made, repl: blank(made.repl) ? '' : made.repl }, targetLabel),
          onProgress,
        },
      ),
    );
    setApplies((n) => n + 1);
    if (!res) return;
    const skipped = skippedNote([[res.skipped, 'value']]);
    const cleared = res.cleared ?? 0;
    const done = changeText(made.action, res.changed, cleared, targetShown);
    if (res.failed) {
      // The plan stays, so Apply again sends what did not land.
      notifyStopped(res.failed, done, skipped);
      return;
    }
    if (!res.changed && skipped) notifyWarning(skipped.trim(), t('Nothing changed'));
    else
      notifySuccess(
        `${done}.${skipped}`,
        made.action === 'set'
          ? t('Values set')
          : cleared && cleared === res.changed
            ? t('Cleared')
            : t('Replaced'),
      );
    r.setPlan(null);
  };

  const refused = plan ? plan.rows.filter((x) => x.invalid === 'tagset').length : 0;
  const strong = (c) => <strong>{c}</strong>;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-4 rounded-lg border bg-card p-4">
        <SimpleForm
          form={form}
          onSubmit={write}
          submitLabel={t('Write pattern')}
          placeholder={t('Text to find')}
        />
        <PatternBox
          // The values it lists are read again once a change has landed.
          key={applies}
          value={pattern}
          onChange={editPattern}
          onRun={preview}
          since={plan}
          busy={r.busy}
          error={patternError}
          hint={t('Ctrl/Cmd+Enter to preview')}
          client={client}
          project={project}
          layerInfo={layerInfo}
          // An edit of the pattern takes the preview away.
          hitsOf={plan?.rows.length ? pattern : null}
        />
        <PatternHelp layerInfo={layerInfo} onPick={editPattern} />
      </div>
      <div className="flex flex-col gap-4 rounded-lg border bg-card p-4">
        {pattern.trim() &&
          !choices.error &&
          (!choices.targets.length || choices.offers.length > 0) && (
            <NameAnItem
              label={
                item ? t('To change an item in braces, name it:') : t('Name the item to change:')
              }
              offers={choices.offers}
              onPick={editPattern}
            />
          )}
        <div className="flex flex-wrap items-end gap-x-4 gap-y-3">
          {choices.targets.length > 1 && (
            <div className="flex flex-col gap-1">
              <Label htmlFor="bulk-item">{t('Item to change')}</Label>
              <Select value={item?.name ?? ''} onValueChange={setNamed}>
                <SelectTrigger id="bulk-item" className="w-[200px]">
                  <SelectValue placeholder={t('Choose an item')} />
                </SelectTrigger>
                <SelectContent>
                  {choices.targets.map((x) => (
                    <SelectItem key={x.name} value={x.name}>
                      {t(NAMED_UNIT[x.unit], { name: x.name })}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
          <div className="flex flex-col gap-1">
            <Label htmlFor="bulk-field">{t('Field')}</Label>
            <Select value={target?.id ?? ''} onValueChange={setFieldId} disabled={!fields.length}>
              <SelectTrigger id="bulk-field" className="w-[260px]">
                <SelectValue placeholder={t('Choose a field')} />
              </SelectTrigger>
              <SelectContent>
                {fields.map((d) => (
                  <SelectItem key={d.id} value={d.id}>
                    {d.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <SegmentedControl
            label={t('Change')}
            value={act}
            onChange={setAction}
            options={actions.map((a) => ({ value: a.id, label: t(a.label) }))}
          />
        </div>
        {item && !fields.length && (
          <p className="text-sm text-muted-foreground">{t(NO_FIELD[item.unit])}</p>
        )}
        {act === 'replace' && (
          <SubstitutionFields
            {...{ find, setFind, matchType, setMatchType, repl, setRepl }}
            onEnter={preview}
          />
        )}
        {act === 'set' && (
          <div className="flex flex-col gap-1">
            <Label htmlFor="bulk-value">{t('New value')}</Label>
            <Input
              id="bulk-value"
              compose
              dir="auto"
              value={value}
              onChange={(e) => setValue(e.target.value)}
              onKeyDown={(e) => isEnter(e) && preview()}
              spellCheck={false}
            />
            <p className="text-xs text-muted-foreground">{t('Empty values are filled in too.')}</p>
            {/* The grid shows a morpheme under such a word, but none is stored,
                so no pattern finds one. */}
            {item?.unit === 'm' && (
              <p className="text-xs text-muted-foreground">
                {t('Words with no analysis are not included.')}
              </p>
            )}
          </div>
        )}
        {change.error && (
          <p className="text-sm text-destructive">
            {t('Check your regex: {error}', { error: change.error })}
          </p>
        )}
        <div className="flex items-center gap-3">
          {r.dropped && !r.busy && <PreviewDropped />}
          <Button className="ml-auto" onClick={preview} disabled={!ready}>
            {r.previewing ? t('Searching…') : t('Preview')}
          </Button>
        </div>
      </div>
      <Progress text={r.progress} startedAt={r.startedAt} />
      {plan && (
        <>
          <ApplyBar
            focusRef={results.ref}
            count={writableRows.length}
            busy={r.busy}
            onApply={doApply}
            summary={`${willChange}.`}
          >
            <SelectionSummary
              rows={plan.rows}
              selected={r.selected}
              setSelected={r.setSelected}
              selectable={selectableRow}
            />
          </ApplyBar>
          {refused > 0 && (
            <p className="rounded-md border border-destructive/50 bg-destructive/5 px-3 py-2 text-sm text-destructive">
              {plan.tagset?.name
                ? tx(
                    '{n, plural, one {# value} other {# values}} would fall outside the <strong>{name}</strong> tagset and cannot be written. Those rows are marked and will be skipped.',
                    { n: refused, name: plan.tagset.name, strong },
                  )
                : tx(
                    '{n, plural, one {# value} other {# values}} would fall outside the <strong>field</strong> tagset and cannot be written. Those rows are marked and will be skipped.',
                    { n: refused, strong },
                  )}
            </p>
          )}
          {plan.unchanged > 0 && (
            <p className="text-sm text-muted-foreground">
              {t(
                '{n, plural, one {# match keeps its value and is not listed.} other {# matches keep their values and are not listed.}}',
                { n: plan.unchanged },
              )}
            </p>
          )}
          {plan.hidden > 0 && (
            <p className="text-sm text-muted-foreground">
              {t(
                '{n, plural, one {# match is on an ignored token and is not listed.} other {# matches are on ignored tokens and are not listed.}}',
                { n: plan.hidden },
              )}
            </p>
          )}
          {!plan.rows.length && !plan.unchanged && !plan.hidden && (
            <p className="py-6 text-center text-sm text-muted-foreground">
              {t('No matching values.')}
            </p>
          )}
          <MatchGroups
            selectable={selectableRow}
            projectId={projectId}
            rows={plan.rows}
            selected={r.selected}
            toggle={r.toggle}
            toggleMany={r.toggleMany}
            marksOf={plan.marksOf}
            renderRow={(row) => <FieldChange row={row} target={plan.target} />}
          />
        </>
      )}
    </div>
  );
};

// A pattern with no name to change an item by: each item that can take one,
// written into the pattern by a click. Items that read the same are
// told apart by the whole pattern.
const NameAnItem = ({ label, offers, onPick }) =>
  offers.length ? (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      <span>{label}</span>
      {offers.map((o) => (
        <Button key={o.pattern} variant="outline" size="sm" onClick={() => onPick(o.pattern)}>
          <span dir="ltr" className="font-mono text-xs">
            {offers.some((x) => x !== o && x.item === o.item) ? o.pattern : o.item}
          </span>
        </Button>
      ))}
    </div>
  ) : (
    <p className="text-sm text-muted-foreground">
      {t('No single item to change. A repeated or absent item cannot be changed.')}
    </p>
  );
