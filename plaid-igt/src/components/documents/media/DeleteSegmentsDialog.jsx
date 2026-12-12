import { useMemo, useState } from 'react';
import { ConfirmDeleteDialog } from '@ui/components/shared/ConfirmDeleteDialog';
import { Input } from '@ui/components/ui/input';
import { notifySuccess } from '@/utils/feedback';
import { segmentsWithText } from '@/domain/segments.js';
import { msg, t } from '@ui/lib/i18n.js';

// Deleting segments in bulk: all of them, the ones with no text, the ones
// whose text is a given value, or the speech-detection proposals, which are
// rows of the same list to a person. All segments takes the proposals too, so
// one press leaves the transcript empty. The baseline text is left alone
// whichever is chosen. The count is shown as the choice changes, so what the
// button will do is never a surprise. Placeholders a person makes and never
// types into were the first request, from transcribing by ear.
const SCOPES = [
  ['empty', msg('Segments with no text')],
  ['text', msg('Segments whose text is')],
  ['proposals', msg('Proposed segments')],
  ['all', msg('All segments')],
];

const NONE = [];

// `proposals`, the proposals shown (vad.proposals), and `onDiscardProposals`,
// what Discard in speech detection does with them (vad.clear). `detecting`,
// whether a detection run is going on.
export function DeleteSegmentsDialog({
  open,
  onOpenChange,
  doc,
  alignmentTokens,
  proposals = NONE,
  onDiscardProposals,
  detecting = false,
}) {
  const [scope, setScope] = useState('empty');
  const [value, setValue] = useState('');
  // Opened: Segments with no text, or Proposed segments when there are no
  // segments at all.
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) setScope(alignmentTokens.length === 0 && proposals.length ? 'proposals' : 'empty');
  }

  // Counted only while the dialog is open: closed, it is drawn again on every
  // change to the document, and counting reads every segment's text. Closing,
  // it keeps the last count, which is still on screen while it fades out.
  const counted = useMemo(() => {
    if (!open) return null;
    if (scope === 'all') return { segments: alignmentTokens, proposals };
    if (scope === 'proposals') return { segments: NONE, proposals };
    if (scope === 'empty')
      return { segments: segmentsWithText(alignmentTokens, doc.body, ''), proposals: NONE };
    return {
      segments: value.trim() === '' ? NONE : segmentsWithText(alignmentTokens, doc.body, value),
      proposals: NONE,
    };
  }, [open, scope, value, alignmentTokens, proposals, doc.body]);
  const [kept, setKept] = useState({ segments: NONE, proposals: NONE });
  if (counted && counted !== kept) setKept(counted);
  const targets = counted ?? kept;
  const n = targets.segments.length;
  const p = targets.proposals.length;

  // The segments first: the proposals go only once their delete has landed,
  // and stay as they were when it is refused or fails (the document says why).
  // All segments discards the kept proposals whatever is shown of them: those
  // hidden under segments (typed into) would come back once those go. The
  // count says what was shown. A detection going on is left to land, as
  // when nothing is shown.
  const confirm = async () => {
    onOpenChange(false);
    if (n) {
      const ok =
        scope === 'all'
          ? await doc.clearAlignments()
          : await doc.deleteAlignments(targets.segments.map((s) => s.id));
      if (!ok) return;
    }
    if (p || (scope === 'all' && !detecting)) onDiscardProposals?.();
    notifySuccess(
      n && p
        ? t(
            '{n, plural, one {Deleted {n} segment} other {Deleted {n} segments}} and {p, plural, one {{p} proposed segment} other {{p} proposed segments}}',
            { n, p },
          )
        : p
          ? t(
              '{p, plural, one {Deleted {p} proposed segment} other {Deleted {p} proposed segments}}',
              { p },
            )
          : t('{n, plural, one {Deleted {n} segment} other {Deleted {n} segments}}', { n }),
      t('Segments deleted'),
    );
  };

  const confirmLabel =
    n && p
      ? t(
          '{n, plural, one {Delete {n} segment} other {Delete {n} segments}} and {p, plural, one {{p} proposed segment} other {{p} proposed segments}}',
          { n, p },
        )
      : p
        ? t('{p, plural, one {Delete {p} proposed segment} other {Delete {p} proposed segments}}', {
            p,
          })
        : n
          ? t('{n, plural, one {Delete {n} segment} other {Delete {n} segments}}', { n })
          : t('Delete');
  const description =
    n && p
      ? t(
          '{n, plural, one {{n} segment} other {{n} segments}} and {p, plural, one {{p} proposed segment} other {{p} proposed segments}}. Times and speakers are removed. The baseline text is unchanged.',
          { n, p },
        )
      : p
        ? t('{p, plural, one {{p} proposed segment} other {{p} proposed segments}}.', { p })
        : n
          ? t(
              '{n, plural, one {{n} segment} other {{n} segments}}. Times and speakers are removed. The baseline text is unchanged.',
              { n },
            )
          : scope === 'proposals'
            ? t('No proposed segments.')
            : t('No segments match.');

  return (
    <ConfirmDeleteDialog
      open={open}
      onOpenChange={onOpenChange}
      title={t('Delete segments?')}
      confirmLabel={confirmLabel}
      confirmDisabled={n + p === 0}
      onConfirm={confirm}
      description={description}
    >
      <div role="radiogroup" className="flex flex-col gap-2 text-foreground">
        {SCOPES.map(([key, label]) => (
          <label key={key} className="flex cursor-pointer items-center gap-2">
            <input
              type="radio"
              name="delete-segments-scope"
              value={key}
              checked={scope === key}
              onChange={() => setScope(key)}
            />
            <span className="shrink-0">{t(label)}</span>
            {key === 'text' && (
              <Input
                aria-label={t('Segment text')}
                value={value}
                onFocus={() => setScope('text')}
                onChange={(e) => setValue(e.target.value)}
                className="h-7 w-40"
              />
            )}
          </label>
        ))}
      </div>
    </ConfirmDeleteDialog>
  );
}
