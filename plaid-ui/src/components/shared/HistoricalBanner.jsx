import { useId } from 'react';
import { ChevronDown, ChevronUp, Info } from 'lucide-react';
import { fullTimestamp } from '../../lib/formatTime.js';
import { changesMadeText } from '../../lib/auditText.js';
import { Notice } from './Notice.jsx';
import { SegmentedControl } from './SegmentedControl.jsx';
import { Button } from '../ui/button';
import { Label } from '../ui/label';
import { Switch } from '../ui/switch';
import { t, tc, msg } from '../../lib/i18n.js';

const VIEWS = [
  { value: 'changes', label: msg('Changes') },
  { value: 'document', label: msg('Document') },
];

// The line over a document shown at a past state. Keyed on the entry the reader
// ASKED for rather than on the snapshot on screen: the editor is read-only from
// the click, and this says so from the click.
//
// Where the app shows what an entry changed (`onView`), the line carries the
// switch between that and the document as of the entry, `view` being the one
// shown. An entry marked `action` is one change picked inside an entry. Beside
// it, over the document, the switch that marks the changes in it, and the
// steps between them (`highlight`, useHistoryHighlight's, or null).
//
// Both lines are plain information: one says what the page shows, the other
// that it is read-only. Neither is a fault, and the warm tones are for what is
// broken, never for "be advised".
export const HistoricalBanner = ({
  entry,
  loading,
  view,
  onView,
  highlight = null,
  className = '',
}) => {
  if (!entry) return null;
  const when = fullTimestamp(entry.time);
  const changes = onView && view === 'changes';
  const text = changes
    ? changesMadeText(entry)
    : loading
      ? t('Loading the document as of {when}…', { when })
      : t('Read-only. This is the document as of {when}.', { when });
  return (
    <Notice tone="info" icon={Info} className={className}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span>{text}</span>
        {onView && (
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
            {highlight && <Highlight {...highlight} />}
            <SegmentedControl
              label={tc('noun', 'View')}
              value={view}
              onChange={onView}
              options={VIEWS.map((v) => ({ ...v, label: t(v.label) }))}
            />
          </div>
        )}
      </div>
    </Notice>
  );
};

// `count` is how many sentences changed, null until they are known, and `at`
// the one last gone to, null before the first step.
const Highlight = ({ on, onChange, count, at, onPrevious, onNext }) => {
  const id = useId();
  return (
    <>
      {count !== null && (
        <span className="flex items-center gap-1">
          <span className="tabular-nums" role="status">
            {at === null
              ? t(
                  '{n, plural, =0 {No sentences changed} one {# sentence changed} other {# sentences changed}}',
                  {
                    n: count,
                  },
                )
              : t('{n} of {total}', { n: at + 1, total: count })}
          </span>
          {count > 0 && (
            <>
              <Step icon={ChevronUp} label={t('Previous change')} onClick={onPrevious} />
              <Step icon={ChevronDown} label={t('Next change')} onClick={onNext} />
            </>
          )}
        </span>
      )}
      <span className="flex items-center gap-2">
        <Switch id={id} checked={on} onCheckedChange={onChange} />
        <Label htmlFor={id} className="cursor-pointer font-normal">
          {t('Highlight changes')}
        </Label>
      </span>
    </>
  );
};

const Step = ({ icon: Icon, label, onClick }) => (
  <Button
    variant="ghost"
    size="icon"
    className="h-7 w-7"
    aria-label={label}
    title={label}
    onClick={onClick}
  >
    <Icon className="h-4 w-4" />
  </Button>
);
