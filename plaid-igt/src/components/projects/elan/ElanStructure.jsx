// One structure of tiers of the upload: its ELAN drawing, with the settings
// at the end of each tier's line, over In Plaid, the same stretch as Plaid
// will show it, for the file and sentence shown.

import { useMemo, useState } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { cn } from '@ui/lib/utils';
import { t } from '@ui/lib/i18n.js';
import { BECOMES, fieldOf, speakersOf, tierKeys } from '@/import/elan/settings';
import { openingOf, sentencesOf, stretchOf } from '@/import/elan/stretch';
import { ElanDrawing } from './ElanDrawing.jsx';
import { ElanPlaidPreview, PlaidHeading } from './ElanPlaidPreview.jsx';
import { annotationOf, sentenceTiersOf } from './drawnFile.js';

const CARD = 'rounded-lg border bg-card p-4';

/**
 * @param structure  `{key, files}` (structuresOf)
 * @param view  `{file, index, mark}` of this structure: the file drawn, its
 *   sentence and a value Show one points at, each null for the default
 * @param preview  the shown file written alone, or null
 * @param labelsOf  the labels of a list of tier keys (tierLabels.js)
 * @param rest  ElanDrawing's settings, counts and handlers
 */
export const ElanStructure = ({
  structure,
  number,
  count,
  view,
  onView,
  preview,
  settings,
  labelsOf,
  ...rest
}) => {
  const file = structure.files.find((f) => f.fileName === view.file) ?? structure.files[0];
  const fileName = file.fileName;
  const shownTiers = sentenceTiersOf(file, settings);
  const sentenceKey = shownTiers.join('\u0000');
  const sentences = useMemo(
    () => sentencesOf(file, shownTiers),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [file, sentenceKey],
  );
  // The sentence opened on reads each tier's speaker as assigned.
  const speakerKey = JSON.stringify([...speakersOf(file, settings).values()]);
  const opening = useMemo(
    () => openingOf(file, sentences, settings),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [file, sentences, speakerKey],
  );
  const index = Math.min(view.index ?? opening, Math.max(0, sentences.length - 1));
  const sentence = sentences[index] ?? null;
  const mark = view.mark;
  const stretch = useMemo(() => {
    if (!sentence) return null;
    const a = mark ? annotationOf(file, mark) : null;
    const wide =
      a?.beginMs != null && sentence.begin != null && sentence.end != null
        ? {
            ...sentence,
            begin: Math.min(sentence.begin, a.beginMs),
            end: Math.max(sentence.end, a.endMs),
          }
        : sentence;
    const s = stretchOf(file, wide);
    if (!mark) return s;
    const tiers = {};
    for (const [id, list] of Object.entries(s.tiers))
      tiers[id] = list.map((x) => (x.id === mark ? { ...x, marked: true } : x));
    return { ...s, tiers };
  }, [file, sentence, mark]);
  const outcomes = useMemo(
    () => new Map((preview?.outcomes ?? []).map((o) => [o.ann, o])),
    [preview],
  );

  const doc = preview?.documents[0] ?? null;
  const docIndex =
    doc && sentence ? doc.sentences.findIndex((s) => s.annotation === sentence.id) : -1;
  const [plaidOpen, setPlaidOpen] = useState(true);
  const docFields = doc
    ? [
        ...new Set(
          [...settings]
            .filter(([, s]) => s.becomes === BECOMES.ON_DOCUMENT)
            .map(([key, s]) => fieldOf(s, key)),
        ),
      ]
        .filter((name) => doc.metadata?.[name] != null)
        .map((name) => [name, doc.metadata[name]])
    : [];
  const notChosenKeys = [...new Set(tierKeys(file).values())].filter((k) => !settings.has(k));
  const notChosenLabels = labelsOf(notChosenKeys);
  const notChosen = notChosenKeys.map((k) => notChosenLabels.get(k) ?? k);

  return (
    <section
      data-structure={number}
      aria-label={
        count > 1
          ? t('Pattern {i} of {n}', { i: number, n: count })
          : t('{n, plural, one {# file} other {# files}}', { n: structure.files.length })
      }
      className={cn(CARD, 'flex min-w-0 scroll-mt-20 flex-col gap-3')}
    >
      <ElanDrawing
        count={count}
        files={structure.files}
        file={file}
        sentences={sentences}
        index={index}
        stretch={stretch}
        outcomes={outcomes}
        settings={settings}
        labels={labelsOf()}
        onFile={(name) => onView({ file: name, index: null, mark: null })}
        onIndex={(i) => onView({ file: fileName, index: i, mark: null })}
        {...rest}
      />
      <div>
        <div className={cn('flex min-w-0 items-center gap-2', plaidOpen && 'mb-2')}>
          <button
            type="button"
            aria-expanded={plaidOpen}
            aria-label={plaidOpen ? t('Hide preview') : t('Show preview')}
            className="shrink-0 rounded text-muted-foreground hover:text-foreground"
            onClick={() => setPlaidOpen((o) => !o)}
          >
            {plaidOpen ? (
              <ChevronDown className="h-4 w-4" aria-hidden />
            ) : (
              <ChevronRight className="h-4 w-4" aria-hidden />
            )}
          </button>
          <PlaidHeading />
          <span className="min-w-0 truncate text-xs text-muted-foreground" title={fileName}>
            {fileName}
          </span>
        </div>
        {plaidOpen && (
          <ElanPlaidPreview
            doc={doc}
            index={docIndex}
            lit={null}
            notChosen={notChosen}
            docFields={docFields}
          />
        )}
      </div>
    </section>
  );
};
