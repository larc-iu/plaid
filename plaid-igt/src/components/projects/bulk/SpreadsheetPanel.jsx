import { useMemo, useRef, useState } from 'react';
import { FileText, X } from 'lucide-react';
import { Button } from '@ui/components/ui/button';
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
} from '@ui/components/ui/select';
import { NotUtf8FileError, readTextFile } from '@ui/lib/textFile.js';
import { notifyError, notifySuccess, notifyWarning } from '@/utils/feedback';
import { scopeTextClass } from '@/domain/scopeColors';
import { delimiterName, SPREADSHEET_FILE } from '@/import/vocabBulk';
import { t, tm } from '@ui/lib/i18n.js';
import { searchDomains } from '../search/searchQueries.js';
import { readSheet, SHEET_REFUSALS, SKIP_REASONS, sheetApplyLabel } from './sheetPlan.js';
import { planSheet, applySheet } from './bulkRunner.js';
import { notifyStopped, skippedNote, tagsetForTarget, useRun, useWriter } from './bulkShared.js';
import { ApplyBar, ChangeGrid, MatchGroups, Progress, SelectionSummary } from './parts.jsx';
import { usePreviewFocus } from './usePreviewFocus.js';

// A row a stopped Apply has not already sent or skipped.
const notApplied = (x) => !x.applied;

// Update from a spreadsheet: a hits file downloaded from Search, read back.
// Every column starts as Leave out, and only the columns mapped to a field
// write. The rows are found by their ids, a blank cell changes nothing, and a
// row whose word changed since the download is skipped (sheetPlan.js).

const LEAVE_OUT = '__leave-out__';

const separatorShown = (d) => {
  const name = delimiterName(d);
  if (name === 'tab-separated') return t('tab-separated');
  if (name === 'semicolon-separated') return t('semicolon-separated');
  return t('comma-separated');
};

// A skip's reason as the preview says it.
const reasonText = (s) =>
  s.reason === 'level'
    ? t(SKIP_REASONS.level, { level: s.level })
    : s.reason === 'tagset'
      ? t(SKIP_REASONS.tagset, { name: s.name })
      : t(SKIP_REASONS[s.reason]);

// "380 values in 12 documents", what an apply wrote or will write.
const writtenText = (n, docs) =>
  t(
    '{n, plural, one {# value} other {# values}} written in {docs, plural, one {# document} other {# documents}}',
    { n, docs },
  );

// The skipped rows and cells by reason, each with the lines of the file it
// took. Lines, because the file is what the person goes back to.
const SkipList = ({ skips }) => {
  const groups = useMemo(() => {
    const by = new Map();
    for (const s of skips) {
      const key = `${s.reason}|${s.level ?? ''}|${s.name ?? ''}`;
      if (!by.has(key)) by.set(key, { sample: s, lines: [] });
      by.get(key).lines.push(s.line);
    }
    return [...by.values()].sort((a, b) => b.lines.length - a.lines.length);
  }, [skips]);
  if (!groups.length) return null;
  return (
    <div className="flex flex-col gap-1 rounded-lg border bg-card p-3 text-sm">
      <p className="font-medium">
        {t('{n, plural, one {# skipped} other {# skipped}}', { n: skips.length })}
      </p>
      {groups.map(({ sample, lines }) => (
        <details key={`${sample.reason}|${sample.level ?? ''}|${sample.name ?? ''}`}>
          <summary className="cursor-pointer">
            {t('{reason}: {n}', { reason: reasonText(sample), n: lines.length })}
          </summary>
          <p className="mt-1 text-xs text-muted-foreground">
            {t('Lines {lines}', { lines: [...new Set(lines)].sort((a, b) => a - b).join(', ') })}
          </p>
        </details>
      ))}
    </div>
  );
};

// One change: the word (and morpheme) it sits under, then the field's
// before and after. A field with no value yet reads ∅ before.
const SheetChange = ({ row }) => {
  const lines = [];
  if (row.word != null)
    lines.push({ label: t('Word'), cls: scopeTextClass('word'), from: row.word });
  if (row.morpheme != null)
    lines.push({ label: t('Morpheme'), cls: scopeTextClass('morpheme'), from: row.morpheme });
  lines.push({ label: row.field, cls: scopeTextClass(row.scope), from: row.old, to: row.new });
  return <ChangeGrid lines={lines} />;
};

export const SpreadsheetPanel = ({ project, projectId, client, layerInfo }) => {
  const writer = useWriter(project);
  const fields = useMemo(
    () => searchDomains(layerInfo, []).filter((d) => d.kind === 'span'),
    [layerInfo],
  );
  const inputRef = useRef(null);
  const [file, setFile] = useState(null);
  const [mapping, setMapping] = useState({});
  const inputs = useMemo(() => JSON.stringify([file, mapping]), [file, mapping]);
  const r = useRun(inputs);
  const sheet = useMemo(() => (file ? readSheet(file.text) : null), [file]);
  const results = usePreviewFocus(inputs);

  const pick = async (picked) => {
    if (!picked) return;
    if (SPREADSHEET_FILE.test(picked.name || '')) {
      notifyError(
        t('{name} is a spreadsheet file. Save it as CSV or TSV and import it again.', {
          name: picked.name,
        }),
        t('Failed to read the file'),
      );
      return;
    }
    try {
      const text = await readTextFile(picked, picked.name);
      setFile({ name: picked.name, text });
      setMapping({});
    } catch (err) {
      console.error('Could not read the file:', err);
      notifyError(
        err instanceof NotUtf8FileError ? tm(err) : t('That file could not be read.'),
        t('Failed to read the file'),
      );
    }
  };

  // The mapped columns: [{ column, layerId, scope, field, tagset }].
  const targets = useMemo(
    () =>
      Object.entries(mapping)
        .filter(([, id]) => id !== LEAVE_OUT)
        .map(([column, id]) => {
          const d = fields.find((f) => f.id === id);
          return d
            ? {
                column: Number(column),
                layerId: d.layerId,
                scope: d.scope,
                field: d.field,
                tagset: tagsetForTarget(d, layerInfo, project),
              }
            : null;
        })
        .filter(Boolean),
    [mapping, fields, layerInfo, project],
  );
  // A field two columns are mapped to: which column to write is not ours to guess.
  const doubled = useMemo(() => {
    const seen = new Set();
    for (const tg of targets) {
      if (seen.has(tg.layerId)) return fields.find((f) => f.layerId === tg.layerId)?.label;
      seen.add(tg.layerId);
    }
    return null;
  }, [targets, fields]);

  const usable = sheet && !sheet.refusal;
  const preview = async () => {
    if (!usable || !targets.length || doubled) return;
    results.begin();
    const plan = await r.run(
      'Preview',
      (onProgress) => planSheet(client, project, sheet, targets, onProgress),
      { reset: true },
    );
    if (!plan) return;
    r.setPlan({ ...plan, fileName: file.name, targets });
    results.shown();
    r.setSelected(new Set(plan.rows.map((x) => x.id)));
  };

  const plan = r.plan;
  const selectedRows = plan ? plan.rows.filter((x) => r.selected.has(x.id) && notApplied(x)) : [];
  const selectedDocs = new Set(selectedRows.map((x) => x.docId)).size;

  const doApply = async () => {
    const res = await r.run('Apply', (onProgress) =>
      applySheet(
        client,
        { rows: selectedRows, versions: plan.versions, replan: plan.replan },
        {
          writer,
          label: sheetApplyLabel(
            [...new Set(plan.targets.map((tg) => tg.field))],
            plan.fileName,
            selectedRows.length,
          ),
          onProgress,
        },
      ),
    );
    if (!res) return;
    const skipped = skippedNote([[res.skipped, 'value']]);
    if (res.failed) {
      notifyStopped(res.failed, writtenText(res.changed, res.docsChanged), skipped);
      return;
    }
    if (!res.changed && skipped) notifyWarning(skipped.trim(), t('Nothing written'));
    else notifySuccess(`${writtenText(res.changed, res.docsChanged)}.${skipped}`, t('Updated'));
    r.setPlan(null);
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-3 rounded-lg border bg-card p-4">
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" onClick={() => inputRef.current?.click()} disabled={r.busy}>
            {t('Choose file')}
          </Button>
          <input
            ref={inputRef}
            type="file"
            accept=".csv,.tsv,.txt,text/plain,text/csv,text/tab-separated-values"
            className="hidden"
            data-testid="sheet-file"
            onChange={(e) => {
              pick(e.target.files?.[0]);
              e.target.value = '';
            }}
          />
          {file && (
            <span className="flex min-w-0 items-center gap-2 text-sm">
              <FileText className="h-4 w-4 shrink-0 text-muted-foreground" />
              <span className="truncate">
                {usable
                  ? t('{name} · {n, plural, one {# row} other {# rows}} · {separator}', {
                      name: file.name,
                      n: sheet.rows.length,
                      separator: separatorShown(sheet.delimiter),
                    })
                  : file.name}
              </span>
              <Button
                variant="ghost"
                size="icon"
                className="h-6 w-6"
                aria-label={t('Remove')}
                onClick={() => {
                  setFile(null);
                  setMapping({});
                }}
              >
                <X className="h-3.5 w-3.5" />
              </Button>
            </span>
          )}
        </div>
        {sheet?.refusal && (
          <p className="text-sm text-destructive">{t(SHEET_REFUSALS[sheet.refusal])}</p>
        )}
        {usable && sheet.columns.length === 0 && (
          <p className="text-sm text-muted-foreground">{t('No columns to write.')}</p>
        )}
        {usable && sheet.columns.length > 0 && (
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs text-muted-foreground">
                <th className="py-1 pr-3 font-medium">{t('Column')}</th>
                <th className="py-1 pr-3 font-medium">{t('First values')}</th>
                <th className="py-1 font-medium">{t('Write to')}</th>
              </tr>
            </thead>
            <tbody>
              {sheet.columns.map((c) => (
                <tr key={c.index} className="border-t">
                  <td className="py-1.5 pr-3 font-medium">
                    {c.header || t('Column {n}', { n: c.index + 1 })}
                  </td>
                  <td className="max-w-[16rem] truncate py-1.5 pr-3 text-muted-foreground">
                    {c.first.join(' · ')}
                  </td>
                  <td className="py-1.5">
                    <Select
                      value={mapping[c.index] ?? LEAVE_OUT}
                      onValueChange={(v) => setMapping((m) => ({ ...m, [c.index]: v }))}
                    >
                      <SelectTrigger
                        className="w-[220px]"
                        aria-label={t('Write {column} to', { column: c.header })}
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value={LEAVE_OUT}>{t('Leave out')}</SelectItem>
                        {fields.map((d) => (
                          <SelectItem key={d.id} value={d.id}>
                            {d.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {doubled && (
          <p className="text-sm text-destructive">
            {t('Two columns write to {field}.', { field: doubled })}
          </p>
        )}
        <div className="flex items-center">
          <Button
            className="ml-auto"
            onClick={preview}
            disabled={r.busy || !usable || !targets.length || !!doubled}
          >
            {r.previewing ? t('Reading…') : t('Preview')}
          </Button>
        </div>
      </div>
      <Progress text={r.progress} startedAt={r.startedAt} dropped={r.dropped} />
      {plan && (
        <>
          <ApplyBar
            focusRef={results.ref}
            count={selectedRows.length}
            busy={r.busy}
            onApply={doApply}
            summary={`${t(
              '{n, plural, one {# value} other {# values}} will be written in {docs, plural, one {# document} other {# documents}}',
              { n: selectedRows.length, docs: selectedDocs },
            )}.`}
          >
            <SelectionSummary
              rows={plan.rows}
              selected={r.selected}
              setSelected={r.setSelected}
              selectable={notApplied}
            />
          </ApplyBar>
          <SkipList skips={plan.skips} />
          {plan.blanks > 0 && (
            <p className="text-sm text-muted-foreground">
              {t('{n, plural, one {# blank cell} other {# blank cells}}, no change', {
                n: plan.blanks,
              })}
            </p>
          )}
          {plan.rows.length === 0 && (
            <p className="py-6 text-center text-sm text-muted-foreground">{t('No changes.')}</p>
          )}
          <MatchGroups
            projectId={projectId}
            rows={plan.rows}
            selected={r.selected}
            toggle={r.toggle}
            toggleMany={r.toggleMany}
            selectable={notApplied}
            renderRow={(row) => <SheetChange row={row} />}
          />
        </>
      )}
    </div>
  );
};
