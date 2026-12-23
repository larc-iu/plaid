// One structure of tiers of the upload: its ELAN drawing, with the settings
// at the end of each tier's line, over In Plaid, the same stretch as Plaid
// will show it, for the file and sentence shown. A file opens on its first
// sentence. Once the file shown is built, its sentences are those the build
// imports, as the stepper steps through them.

import { useMemo, useState } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { cn } from '@ui/lib/utils';
import { t } from '@ui/lib/i18n.js';
import { BECOMES, KIND, fieldOf, tierKey, tierKeys } from '@/import/elan/settings';
import { sentencesOf, stretchOf } from '@/import/elan/stretch';
import { ElanDrawing } from './ElanDrawing.jsx';
import { detectDirection, RTL } from '@ui/domain/textDirection.js';
import { ElanPlaidPreview, PlaidHeading } from './ElanPlaidPreview.jsx';
import { annotationOf, sentenceTiersOf } from './drawnFile.js';
import { shortValue, valueTip } from './importSentences.js';
import { useHostWords } from './hostWords.js';
import { linksOf, litBy } from './links.js';

const CARD = 'rounded-lg border bg-card p-4';

// The times of the annotation `id`, or of the nearest one it refers to that
// has times, `[begin, end]` in ms, or null.
const timesOf = (byId, id) => {
  let a = byId.get(id);
  for (let depth = 0; a && depth < 50; depth += 1) {
    if (a.beginMs != null && a.endMs != null) return [a.beginMs, a.endMs];
    a = a.ref ? byId.get(a.ref) : null;
  }
  return null;
};

/**
 * The sentence of `sentences` Show one opens for the annotation `id` of the
 * tier `tierId`, or -1. The sentence itself, else, by the value's own times
 * or those of the nearest annotation it refers to that has times, the first
 * sentence those times meet, else the last that starts before them, the
 * drawing widened to show the value (ElanStructure's stretch). With no times
 * anywhere, the first whose stretch has it, which draws each sentence, and
 * -1 where none has it.
 */
const sentenceOf = (file, byId, sentences, id, tierId) => {
  const at = new Map(sentences.map((s, i) => [s.id, i]));
  let a = byId.get(id);
  for (let depth = 0; a && depth < 50; depth += 1) {
    if (at.has(a.id)) return at.get(a.id);
    if (a.beginMs != null && a.endMs != null) {
      const [b, e] = [a.beginMs, a.endMs];
      const timed = (s) => s.begin != null && s.end != null;
      const meets = sentences.findIndex(
        (s) => timed(s) && (b === e ? b > s.begin && b <= s.end : b < s.end && e > s.begin),
      );
      if (meets >= 0) return meets;
      let before = 0;
      sentences.forEach((s, i) => {
        if (timed(s) && s.begin <= b) before = i;
      });
      return sentences.length ? before : -1;
    }
    a = a.ref ? byId.get(a.ref) : null;
  }
  return sentences.findIndex((s) =>
    (stretchOf(file, s).tiers[tierId] ?? []).some((x) => x.id === id),
  );
};

/**
 * The sentences a file's stepper steps through: where the file is built
 * (`doc`, its document), the annotations it imports as sentences, in the
 * drawing's order (stretch.js sentencesOf), those of `drawn` first, each it
 * adds by its own times. Before, `drawn` as it is. The build decides which
 * sentences there are, never the drawing.
 */
const importedOf = (file, drawn, doc) => {
  if (!doc) return drawn;
  const ids = new Set(doc.sentences.map((s) => s.annotation));
  const out = drawn.filter((s) => ids.has(s.id));
  const have = new Set(out.map((s) => s.id));
  for (const s of doc.sentences) {
    if (have.has(s.annotation)) continue;
    const a = annotationOf(file, s.annotation);
    if (!a) continue;
    const tier = file.tiers.find((x) => x.annotations.includes(a));
    out.push({
      id: a.id,
      tier: tier?.id ?? null,
      value: String(a.value ?? ''),
      begin: a.beginMs ?? null,
      end: a.endMs ?? null,
    });
  }
  const timed = out.filter((x) => x.begin != null && x.end != null);
  timed.sort((a, b) => a.begin - b.begin || a.end - b.end);
  return [...timed, ...out.filter((x) => !(x.begin != null && x.end != null))];
};

/**
 * @param structure  `{key, files}` (structuresOf)
 * @param view  `{file, index, mark, lost}` of this structure: the file drawn,
 *   its sentence and a value Show one points at, each null for the default,
 *   and whether that value was not imported when it was asked for
 * @param preview  the shown file written alone, or null
 * @param labelsOf  the labels of a list of tier keys (tierLabels.js)
 * @param saysWhy  whether the value pointed at shows its reason unhovered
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
  saysWhy = false,
  ...rest
}) => {
  const words = useHostWords();
  const file = structure.files.find((f) => f.fileName === view.file) ?? structure.files[0];
  const fileName = file.fileName;
  const shownTiers = sentenceTiersOf(file, settings);
  const sentenceKey = shownTiers.join('\u0000');
  const drawn = useMemo(
    () => sentencesOf(file, shownTiers),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [file, sentenceKey],
  );
  // The build's sentences once a tier of the file is set to Sentences: before,
  // the drawing shows the file's top tiers as sentences.
  const assigned = file.tiers.some(
    (x) => settings.get(tierKey(file, x))?.becomes === BECOMES.SENTENCES,
  );
  const built = (assigned && preview?.documents?.[0]) || null;
  const sentences = useMemo(() => importedOf(file, drawn, built), [file, drawn, built]);
  const byId = useMemo(() => {
    const m = new Map();
    for (const x of file.tiers) for (const a of x.annotations) m.set(a.id, a);
    return m;
  }, [file]);
  const outcomes = useMemo(
    () => new Map((preview?.outcomes ?? []).map((o) => [o.ann, o])),
    [preview],
  );
  // Show one's value, `view.mark`, opens the sentence that shows it, or says
  // it is in none.
  const sought = useMemo(
    () =>
      view.index == null && view.mark
        ? sentenceOf(file, byId, sentences, view.mark, view.tier)
        : -1,
    [file, byId, sentences, view.index, view.mark, view.tier],
  );
  const index = Math.min(view.index ?? Math.max(0, sought), Math.max(0, sentences.length - 1));
  const sentence = sentences[index] ?? null;
  // One shown as not imported (`view.lost`) is pointed at no longer once a
  // changed setting imports it.
  const mark = view.lost && outcomes.get(view.mark)?.to ? null : view.mark;
  const missing = view.index == null && mark && sought < 0 ? byId.get(mark) : null;
  const stretch = useMemo(() => {
    if (!sentence) return null;
    const at = view.mark ? timesOf(byId, view.mark) : null;
    const wide =
      at && sentence.begin != null && sentence.end != null
        ? {
            ...sentence,
            begin: Math.min(sentence.begin, at[0]),
            end: Math.max(sentence.end, at[1]),
          }
        : sentence;
    const s = stretchOf(file, wide);
    if (!mark) return s;
    const tiers = {};
    for (const [id, list] of Object.entries(s.tiers))
      tiers[id] = list.map((x) => (x.id === mark ? { ...x, marked: true } : x));
    return { ...s, tiers };
  }, [file, byId, sentence, view.mark, mark]);

  // What is pointed at, or has the focus in In Plaid, `{ann}` or `{part}`:
  // it is marked with what it became, or was made from, on the other side.
  const [at, setAt] = useState(null);
  const point = (ann, part) =>
    setAt((was) => {
      if (!ann && !part) return null;
      return was?.ann === ann && was?.part === part ? was : { ann, part };
    });
  const pointAt = (e) => {
    // A tooltip or a popover of the card's is outside it on the page.
    const el = e.currentTarget.contains(e.target)
      ? e.target.closest('[data-annotation], [data-part]')
      : null;
    point(el?.dataset.annotation, el?.dataset.part);
  };
  // Worked out once something is pointed at, then kept.
  const links = useMemo(() => {
    let made = null;
    return () => (made ??= linksOf(preview?.outcomes ?? [], settings));
  }, [preview, settings]);
  const lit = at ? litBy(links(), at) : null;

  // Why a value in no sentence is not imported, which no box can say.
  const o = saysWhy && missing ? outcomes.get(missing.id) : null;
  const lost =
    o && !o.to
      ? valueTip(o.why, KIND[settings.get(o.key)?.becomes]?.needs, o.blank, words, o.parentOff)
      : null;

  const doc = preview?.documents[0] ?? null;
  // As the document will read once imported, by its whole text, and before
  // it has one by the values drawn as its sentences.
  const rtl = useMemo(
    () => detectDirection(doc?.body || sentences.map((s) => s.value).join('\n')) === RTL,
    [doc, sentences],
  );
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
  const onSentences = [...tierKeys(file).values()].some(
    (k) => settings.get(k)?.becomes === BECOMES.SENTENCES,
  );

  return (
    <section
      data-structure={number}
      aria-label={
        count > 1
          ? t('Pattern {i} of {n}', { i: number, n: count })
          : t('{n, plural, one {# file} other {# files}}', { n: structure.files.length })
      }
      className={cn(CARD, 'flex min-w-0 scroll-mt-20 flex-col gap-3')}
      onPointerOver={pointAt}
      onPointerLeave={() => setAt(null)}
      onFocus={(e) => {
        if (e.target.dataset.part) pointAt(e);
      }}
      onBlur={(e) => {
        if (e.target.dataset.part) setAt(null);
      }}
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
        missing={
          missing && (
            <>
              {t('“{value}” ({tier}, {file}) is in no sentence shown here.', {
                value: shortValue(missing.value),
                tier: view.tier,
                file: fileName,
              })}
              {lost && ` ${lost}`}
            </>
          )
        }
        // One reason at a time: the one pointed at.
        saysWhy={saysWhy && !at?.ann}
        lit={lit?.anns}
        rtl={rtl}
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
            notChosen={notChosen}
            onSentences={onSentences}
            docFields={docFields}
            lit={lit?.parts}
            rtl={rtl}
          />
        )}
      </div>
    </section>
  );
};
