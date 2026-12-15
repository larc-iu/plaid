import { useState } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { Button } from '@ui/components/ui/button';
import { notifyError, notifySuccess } from '@ui/lib/notify.js';
import { language as uiLanguage, listOf, msg, t } from '@ui/lib/i18n.js';
import { translationLanguageName } from '@/domain/translationLanguages';
import { SPEECH_TASK, humanizeCode, recipeTsv, trainingDetails } from '@/domain/trainedModels';
import { refusalLine, triggerLabel } from './labels.js';

// A value as it stands. Not known reads as such, and a yes-or-no as a word.
const Value = ({ v }) =>
  v === null ? (
    <span className="italic text-muted-foreground">{t('Not known')}</span>
  ) : typeof v === 'boolean' ? (
    v ? (
      t('Yes')
    ) : (
      t('No')
    )
  ) : (
    <span dir="auto">{String(v)}</span>
  );

// The method's versions in the words the page uses for it elsewhere: the
// trainer records them under the plug-in.
const ROW_NAMES = {
  'plugin.version': msg('Method version'),
  'plugin.trainingVersion': msg('Method training version'),
  'plugin.examplesVersion': msg('Method examples version'),
};

// Rows of codes and values under a heading, codes made readable by one
// generic rule (`humanizeCode`), but those named above.
const Rows = ({ title, rows, testId }) =>
  rows.length > 0 && (
    <section className="flex flex-col gap-1">
      <h5 className="text-xs font-semibold text-muted-foreground">{title}</h5>
      <div className="overflow-x-auto rounded-md border">
        <table className="w-full text-sm" data-testid={testId}>
          <tbody>
            {rows.map((r, i) => (
              <tr key={`${r.key}:${i}`} className="border-b last:border-b-0">
                <td className="w-1/3 px-3 py-1 text-muted-foreground">
                  {ROW_NAMES[r.key] ? t(ROW_NAMES[r.key]) : humanizeCode(r.key)}
                </td>
                <td className="break-all px-3 py-1 font-mono text-xs">
                  <Value v={r.value} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );

// What the training was given, in plain words: what started it, a
// translation's language, its data and how the data was split, and the
// documents set by hand to either side, by name.
const DataLines = ({ details, task, names }) => {
  const { split, overrides } = details;
  const segments = task === SPEECH_TASK;
  const docs = (ids) => listOf(ids.map((id) => names?.get(id) ?? id));
  const why = triggerLabel({ trigger: details.trigger });
  const lines = [];
  if (why) lines.push(t('Initiated by: {trigger}', { trigger: why }));
  if (details.language)
    lines.push(
      t('Translates into {language}.', {
        language: translationLanguageName(details.language, uiLanguage()),
      }),
    );
  if (split.train !== null && split.test !== null && split.eligible !== null)
    lines.push(
      segments
        ? t(
            '{train, plural, one {# segment} other {# segments}} to train on and {test, plural, one {# test segment} other {# test segments}}, of {eligible, plural, one {# checked segment} other {# checked segments}}.',
            split,
          )
        : t(
            '{train, plural, one {# sentence} other {# sentences}} to train on and {test, plural, one {# test sentence} other {# test sentences}}, of {eligible, plural, one {# checked sentence} other {# checked sentences}}.',
            split,
          ),
    );
  if (split.unit === 'document' && split.testDocuments !== null)
    lines.push(
      split.share !== null
        ? t(
            '{n, plural, one {# test document} other {# test documents}}. About {share, number, percent} of the documents are set aside for testing.',
            { n: split.testDocuments, share: split.share },
          )
        : t('{n, plural, one {# test document} other {# test documents}}.', {
            n: split.testDocuments,
          }),
    );
  if (split.unit === 'sentence')
    lines.push(
      split.tooFew
        ? segments
          ? t(
              'Too few checked segments in the test documents: test segments come from across the project.',
            )
          : t(
              'Too few checked sentences in the test documents: test sentences come from across the project.',
            )
        : segments
          ? t(
              'Too few documents to set whole ones aside: test segments come from across the project.',
            )
          : t(
              'Too few documents to set whole ones aside: test sentences come from across the project.',
            ),
    );
  if (overrides.test.length)
    lines.push(t('Always test: {documents}.', { documents: docs(overrides.test) }));
  if (overrides.train.length)
    lines.push(t('Always train: {documents}.', { documents: docs(overrides.train) }));
  return (
    lines.length > 0 && (
      <section className="flex flex-col gap-1" data-testid="training-data">
        <h5 className="text-xs font-semibold text-muted-foreground">{t('Data')}</h5>
        {lines.map((line, i) => (
          <p key={i}>{line}</p>
        ))}
      </section>
    )
  );
};

/**
 * A training's details, behind a disclosure since it is long, read when
 * first opened: the method and its own settings (never another method's),
 * the data and its split in plain words, then the versions. Copy puts the
 * full record, every row as recorded, on the clipboard. `recorded` is the
 * history entry's `recipe`: false says so without asking, null (no entry)
 * asks and shows the service's answer. `methodName` names the method where
 * the page knows its name, else its id shows.
 */
export const TrainingDetails = ({ runId, recorded, server, names, task, methodName }) => {
  const [open, setOpen] = useState(false);
  const [state, setState] = useState(null);

  const toggle = async () => {
    const next = !open;
    setOpen(next);
    if (!next || state?.answer || recorded === false) return;
    setState({ loading: true });
    try {
      setState({ answer: await server.request({ action: 'recipe', runId }) });
    } catch (err) {
      // Not running, the tab shows that in place of this page.
      setState({ failed: refusalLine(err, t('Failed to read the training details.')) });
    }
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(recipeTsv(state.answer));
      notifySuccess(t('Copied the full record.'));
    } catch (err) {
      notifyError(err, t('Failed to copy'));
    }
  };

  const details = state?.answer ? trainingDetails(state.answer) : null;
  let body = null;
  if (recorded === false || (state?.answer && !details)) {
    body = (
      <p className="text-sm text-muted-foreground">
        {t('No details were recorded for this training.')}
      </p>
    );
  } else if (state?.failed) {
    body = (
      <p className="text-sm text-muted-foreground" data-testid="recipe-refused">
        {state.failed}
      </p>
    );
  } else if (details) {
    body = (
      <div className="flex flex-col gap-4 text-sm" data-testid="recipe">
        {details.plugin && (
          <p data-testid="training-method">
            {t('Method: {method}', { method: methodName || details.plugin })}
          </p>
        )}
        <Rows title={t('Method settings')} rows={details.method} testId="method-settings" />
        <DataLines details={details} task={task} names={names} />
        <Rows title={t('Versions')} rows={details.versions} testId="versions" />
        <div>
          <Button size="sm" variant="outline" onClick={copy}>
            {t('Copy the full record')}
          </Button>
        </div>
      </div>
    );
  }

  return (
    <section className="mt-6">
      <button
        type="button"
        className="inline-flex items-center gap-1 text-sm font-semibold"
        aria-expanded={open}
        onClick={toggle}
      >
        {open ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
        {t('Training details')}
      </button>
      {open && <div className="mt-2">{body}</div>}
    </section>
  );
};
