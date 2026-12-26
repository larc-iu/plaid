import { Link } from 'react-router-dom';
import { historyChangesHref } from '@ui/hooks/useHistoryParam.js';
import { withFromText } from '@/domain/fromText.js';
import { t, tx, msg } from '@ui/lib/i18n.js';
import { ChangeValue } from './ChangeValue.jsx';

const STATE_WORDS = {
  added: msg('Added'),
  changed: msg('Changed'),
  deleted: msg('Deleted'),
  merged: msg('Merged'),
};

// A value of an entry, which carries no provenance of its own here.
const plain = (f) => ({
  before: f.before,
  after: f.after,
  beforeProv: null,
  afterProv: null,
  changed: true,
  replaced: false,
});

/**
 * The lexicon entries an entry changed (`entries`, from entryChanges): each
 * by its name, a link to it, or for one that is gone to its vocabulary's
 * History at this entry (`entryId`), what happened to it, and each field it
 * changed, the new value over the old one. `from` is the text the list stands
 * in (domain/fromText.js), which each link carries.
 */
export const EntryChangeList = ({ entries, entryId, from = null }) => (
  <ul className="flex flex-col gap-2">
    {entries.map((e) => {
      const gone = e.state === 'deleted' || e.state === 'merged';
      const to = withFromText(
        gone
          ? historyChangesHref(`/vocabularies/${e.vocabId}`, entryId)
          : `/vocabularies/${e.vocabId}?item=${encodeURIComponent(e.id)}`,
        from,
      );
      return (
        <li key={e.id} data-entry={e.id} className="rounded-lg border bg-card px-3 py-2 text-sm">
          <div className="flex flex-wrap items-baseline gap-x-2">
            <Link to={to} className="font-text font-medium hover:underline" dir="auto">
              {e.name || t('Entry')}
            </Link>
            <span className="text-xs text-muted-foreground">
              {e.into
                ? tx('Merged into <a>{name}</a>', {
                    name: e.into.name,
                    a: (c) => (
                      <Link
                        to={withFromText(
                          `/vocabularies/${e.vocabId}?item=${encodeURIComponent(e.into.id)}`,
                          from,
                        )}
                        className="font-text hover:underline"
                        dir="auto"
                      >
                        {c}
                      </Link>
                    ),
                  })
                : STATE_WORDS[e.state] && t(STATE_WORDS[e.state])}
            </span>
            {e.changedSince && (
              <span className="text-xs text-muted-foreground">{t('Changed again later')}</span>
            )}
          </div>
          {e.fields.length > 0 && (
            <dl className="mt-1 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
              {e.fields.map((f) => (
                <div key={f.label} className="contents">
                  <dt className="text-xs text-muted-foreground">{f.label}</dt>
                  <dd className="font-text" dir="auto">
                    <ChangeValue c={plain(f)} />
                  </dd>
                </div>
              ))}
            </dl>
          )}
        </li>
      );
    })}
  </ul>
);
