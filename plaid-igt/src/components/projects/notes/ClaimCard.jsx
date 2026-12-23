import { memo } from 'react';
import { MoreHorizontal, Plus } from 'lucide-react';
import { Button } from '@ui/components/ui/button';
import { Textarea } from '@ui/components/ui/textarea';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@ui/components/ui/dropdown-menu';
import { useConfirm } from '@ui/components/shared/ConfirmProvider';
import { cn } from '@ui/lib/utils';
import { listOf, t } from '@ui/lib/i18n.js';
import { ReviewChanges, ReviewState } from './ClaimReview.jsx';
import { CopyMenu } from './CopyMenu.jsx';
import { DragHandle } from './DragHandle.jsx';
import { Evidence, PartHeading } from './Evidence.jsx';
import { Explained } from './Explained.jsx';
import { NoteArgument } from './NoteArgument.jsx';
import { addSearchId, argumentId, leaveOnEscape } from './noteFocus.js';
import { MachineMark } from './MachineMark.jsx';
import { acceptedClaim, machineMade } from './noteMarks.js';
import {
  acceptArgument,
  acceptClaim,
  changeClaim,
  hasUnexpectedHits,
  moveItem,
  removeClaim,
} from './noteModel.js';
import { checkOf, reviewOf } from './noteReview.js';
import { useAfterMenu } from './useAfterMenu.js';
import { WarningMark } from './WarningMark.jsx';

/** One claim of a note: its text, its searches and examples, its argument.
 * `first` and `last` are its place among the claims and text blocks, and `dragged`
 * whether it is being moved to another. */
export const ClaimCard = memo(({ claim, number, first, last, dragged, page }) => {
  const { change, editing, setEditing } = page;
  const confirm = useConfirm();
  const { later, onCloseAutoFocus } = useAfterMenu();
  const { id } = claim;
  const writing = editing?.at === id && editing.argument ? editing : null;
  const adding = editing?.at === id && editing.id === null;

  const review = reviewOf(claim);
  const unexpected = claim.searches.filter((s) =>
    hasUnexpectedHits(s, page.counts.countFor(s.pattern)),
  );
  const check = () => {
    // Checking accepts what the assistant added to it.
    const checked = checkOf(claim, page.userId);
    change((n) => ({
      ...n,
      claims: n.claims.map((c) => (c.id === id ? { ...acceptedClaim(c), checked } : c)),
    }));
  };

  const remove = async () => {
    const ok = await confirm({
      title: t('Delete claim?'),
      description: claim.claim,
      confirmLabel: t('Delete'),
      destructive: true,
    });
    if (ok) change((n) => removeClaim(n, id));
  };

  return (
    <article
      className={cn(
        'relative flex scroll-mt-24 flex-col gap-3 rounded-lg border bg-card p-4 outline-none',
        dragged && 'opacity-50',
      )}
      tabIndex={-1}
      data-claim={id}
    >
      <DragHandle className="pt-6" onGrab={page.grab(id)} />
      <div className="flex items-start gap-2">
        <span className="pt-1.5 text-sm tabular-nums text-muted-foreground">{number}</span>
        <Textarea
          value={claim.claim}
          rows={1}
          aria-label={t('Claim')}
          placeholder={t('Claim')}
          autoFocus={page.newClaim === id}
          onChange={(e) => change((n) => changeClaim(n, id, { claim: e.target.value }))}
          onBlur={page.save}
          onKeyDown={leaveOnEscape}
          className={cn(
            'min-h-0 flex-1 resize-none border-transparent px-2 py-1 text-base font-medium shadow-none [field-sizing:content] hover:border-input',
            machineMade(claim) && 'plaid-prov--machine',
          )}
        />
        <div className="flex shrink-0 items-center">
          {machineMade(claim) && <MachineMark onAccept={() => change((n) => acceptClaim(n, id))} />}
          <ReviewState claim={claim} review={review} onCheck={check} />
          <CopyMenu
            iconOnly
            disabled={page.counting([{ claim }])}
            label={t('Copy claim')}
            onCopy={(format) => page.copy([{ claim }], format)}
          />
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                className="h-7 w-7 text-muted-foreground"
                aria-label={t('Claim actions')}
                title={t('Claim actions')}
              >
                <MoreHorizontal className="h-4 w-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" onCloseAutoFocus={onCloseAutoFocus}>
              <DropdownMenuItem
                disabled={first}
                onSelect={() => change((n) => moveItem(n, id, -1))}
              >
                {t('Move up')}
              </DropdownMenuItem>
              <DropdownMenuItem disabled={last} onSelect={() => change((n) => moveItem(n, id, 1))}>
                {t('Move down')}
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={later(() => page.addText(id))}>
                {t('Add text above')}
              </DropdownMenuItem>
              {claim.checked && (
                <DropdownMenuItem
                  onSelect={() => change((n) => changeClaim(n, id, { checked: undefined }))}
                >
                  {t('Remove check')}
                </DropdownMenuItem>
              )}
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={remove}>{t('Delete claim')}</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
      {unexpected.length > 0 && (
        <Explained by={t('Found by a search marked “Expect no hits”')}>
          <WarningMark tabIndex={0} className="ms-6 self-start rounded-sm text-sm" data-unexpected>
            {t('Unexpected hits: {handles}', { handles: listOf(unexpected.map((s) => s.handle)) })}
          </WarningMark>
        </Explained>
      )}
      <ReviewChanges claim={claim} review={review} />
      <Evidence at={id} place={claim} page={page} />
      {(claim.argument || writing) && (
        <section className="flex flex-col gap-1">
          <div className="flex items-center gap-2">
            <PartHeading>{t('Argument')}</PartHeading>
            {machineMade(claim.argumentProv) && (
              <MachineMark onAccept={() => change((n) => acceptArgument(n, id))} />
            )}
          </div>
          <NoteArgument
            id={argumentId(id)}
            label={t('Edit argument')}
            value={claim.argument}
            writing={writing}
            page={page}
            onWrite={(how) => setEditing(how && { ...how, at: id, argument: true })}
            onChange={(argument) => change((n) => changeClaim(n, id, { argument }))}
          />
        </section>
      )}
      <div className="flex flex-wrap gap-2">
        {!adding && (
          <Button
            id={addSearchId(id)}
            variant="outline"
            size="sm"
            onClick={() => setEditing({ at: id, id: null })}
          >
            <Plus className="h-3.5 w-3.5" />
            {t('Add search')}
          </Button>
        )}
        {!claim.argument && !writing && (
          <Button
            id={argumentId(id)}
            variant="outline"
            size="sm"
            onClick={() => setEditing({ at: id, argument: true })}
          >
            <Plus className="h-3.5 w-3.5" />
            {t('Add argument')}
          </Button>
        )}
      </div>
    </article>
  );
});
ClaimCard.displayName = 'ClaimCard';
