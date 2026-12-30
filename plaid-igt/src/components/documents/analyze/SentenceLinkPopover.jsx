import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Popover, PopoverAnchor, PopoverContent } from '@ui/components/ui/popover';
import { Button } from '@ui/components/ui/button';
import { FIRST_LINK_MAINTAINER, linkLabelsOf, linkedAlready } from '@/domain/sentenceLinks';
import { makesLinkLayers } from '@/domain/mutations/sentenceLinks';
import { isEnter } from '@ui/lib/chords.js';
import { t } from '@ui/lib/i18n.js';
import { textIncludes } from '@ui/domain/collation.js';

// How many sentences the picker lists at once. A longer document is narrowed
// by typing.
const SHOWN = 100;
// How many words of a sentence the picker shows.
const FIRST_WORDS = 8;

// The first words of a sentence's text, as the picker lists it. `points` is
// the text as code points, which offsets count.
const firstWords = (points, sentence) => {
  const words = points.slice(sentence.begin, sentence.end).join('').trim().split(/\s+/u);
  const head = words.slice(0, FIRST_WORDS).join(' ');
  return words.length > FIRST_WORDS ? `${head} …` : head;
};

/**
 * The sentences `q` finds, best first: the one whose number it is, then those
 * whose number begins with it, then those whose text holds it, each in
 * document order.
 */
const ranked = (choices, q) => {
  const exact = choices.filter((c) => String(c.n) === q);
  const prefix = choices.filter((c) => String(c.n) !== q && String(c.n).startsWith(q));
  const text = choices.filter((c) => !String(c.n).startsWith(q) && textIncludes(c.text, q));
  return [...exact, ...prefix, ...text];
};

/**
 * The popover a sentence's Link action and a link chip's change button open
 * (island/editor/sentenceLinks.js), anchored on the control pressed.
 *
 * `request.mode` 'create': a label and a filterable list of the other
 * sentences, by number and first words. Enter or a click on a sentence links
 * the sentence `request.sentenceId` to it. Arrow keys move through the list.
 *
 * `request.mode` 'edit': link `request.linkId`'s labels to pick another, and
 * Remove link.
 */
export const SentenceLinkPopover = ({ doc, request, onClose }) => {
  const titleId = useId();
  const anchorRef = useRef(request.anchor);
  anchorRef.current = request.anchor;
  const virtualRef = useRef({
    getBoundingClientRect: () => anchorRef.current.getBoundingClientRect(),
  });
  const close = () => {
    // Back to the control that opened it, when it is still there and focus is
    // in the popover going away. At once, not a frame later: a click on a cell
    // closes the popover too, and the cell takes the focus after this.
    const at = document.activeElement;
    const mine = !at || at === document.body || at.closest('[data-sentence-link-popover]');
    onClose();
    if (mine && request.anchor?.isConnected) request.anchor.focus();
  };

  // A press outside closes it before what was pressed answers. Radix waits for
  // the click to reach the page, and a control of the grid (Edit text, a
  // word's chip) keeps its own, so its popover opened beside this one. The
  // button this hangs off is left to answer for itself.
  const pressed = useRef(null);
  pressed.current = (...at) => {
    const own = (el) =>
      el.closest?.('[data-sentence-link-popover]') || request.anchor?.contains(el);
    if (at.every((el) => el && !own(el))) close();
  };
  useEffect(() => {
    let from = null;
    const onDown = (e) => {
      from = e.target;
    };
    const onClick = (e) => pressed.current(from, e.target);
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('click', onClick, true);
    return () => {
      document.removeEventListener('pointerdown', onDown, true);
      document.removeEventListener('click', onClick, true);
    };
  }, []);

  return (
    <Popover open onOpenChange={(open) => !open && close()}>
      <PopoverAnchor virtualRef={virtualRef} />
      <PopoverContent
        align="end"
        className="w-80 p-3"
        data-sentence-link-popover
        aria-labelledby={titleId}
        onOpenAutoFocus={(e) => {
          // The first control inside takes the focus, not the panel.
          e.preventDefault();
          e.currentTarget.querySelector('[data-autofocus]')?.focus();
        }}
      >
        {request.mode === 'edit' ? (
          <EditLink titleId={titleId} doc={doc} request={request} onDone={close} />
        ) : (
          <MakeLink titleId={titleId} doc={doc} request={request} onDone={close} />
        )}
      </PopoverContent>
    </Popover>
  );
};

function MakeLink({ titleId, doc, request, onDone }) {
  const labels = linkLabelsOf(doc.layerInfo.sentenceLinks);
  // A project without the link layers gets them with a maintainer's first
  // link. Anyone else is told so, as a plain fact.
  const maySetUp = !!doc.layerInfo.sentenceLinks || makesLinkLayers(doc);
  const [label, setLabel] = useState(labels[0] ?? '');
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const listId = useId();
  const labelId = useId();
  const sentences = doc.sentences;
  const fromIndex = (sentences || []).findIndex((s) => s.id === request.sentenceId);
  const from = fromIndex + 1;

  // The sentences it may link to: not itself and none it is linked with.
  const choices = useMemo(() => {
    const points = [...doc.body];
    return (sentences || [])
      .map((s, i) => ({ id: s.id, n: i + 1, text: firstWords(points, s) }))
      .filter(
        (c) =>
          c.id !== request.sentenceId &&
          !linkedAlready(doc.sentenceLinks, request.sentenceId, c.id),
      );
  }, [doc, sentences, request.sentenceId]);
  const q = query.trim();
  const matching = q ? ranked(choices, q) : choices;
  const shown = matching.slice(0, SHOWN);
  const at = Math.min(active, Math.max(0, shown.length - 1));

  const link = async (choice) => {
    if (!choice || !label) return;
    onDone();
    await doc.linkSentences(request.sentenceId, choice.id, label);
  };

  const onKeyDown = (e) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActive(Math.min(at + 1, shown.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive(Math.max(at - 1, 0));
    } else if (isEnter(e)) {
      e.preventDefault();
      link(shown[at]);
    }
  };

  return (
    <div className="flex flex-col gap-2 text-sm">
      <div id={titleId} className="font-medium">
        {t('Link sentence {n}', { n: from })}
      </div>
      {!maySetUp ? (
        <p className="text-muted-foreground" data-first-link-maintainer>
          {t(FIRST_LINK_MAINTAINER)}
        </p>
      ) : labels.length === 0 ? (
        <p className="text-muted-foreground">{t('This project lists no labels.')}</p>
      ) : (
        <>
          <label htmlFor={labelId} className="text-xs text-muted-foreground">
            {t('Label')}
          </label>
          <select
            id={labelId}
            className="h-8 rounded-md border bg-background px-2 text-sm"
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            dir="auto"
          >
            {labels.map((l) => (
              <option key={l} value={l}>
                {l}
              </option>
            ))}
          </select>
          <input
            data-autofocus
            type="search"
            className="h-8 rounded-md border bg-background px-2 text-sm"
            placeholder={t('Number or words')}
            aria-label={t('Find a sentence')}
            role="combobox"
            aria-expanded="true"
            aria-controls={listId}
            aria-activedescendant={shown[at] ? `${listId}-${shown[at].id}` : undefined}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActive(0);
            }}
            onKeyDown={onKeyDown}
            dir="auto"
          />
          <ul
            id={listId}
            role="listbox"
            aria-label={t('Sentences')}
            className="max-h-64 overflow-y-auto rounded-md border"
          >
            {shown.length === 0 && (
              <li className="px-2 py-1.5 text-muted-foreground">{t('No sentence matches.')}</li>
            )}
            {shown.map((c, i) => (
              <li
                key={c.id}
                id={`${listId}-${c.id}`}
                role="option"
                aria-selected={i === at}
                data-sentence-choice={c.n}
                className={`flex cursor-pointer gap-2 px-2 py-1.5 ${i === at ? 'bg-accent' : ''}`}
                onMouseEnter={() => setActive(i)}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => link(c)}
              >
                <span className="w-8 shrink-0 text-end tabular-nums text-muted-foreground">
                  {c.n}
                </span>
                <span className="truncate" dir="auto">
                  {c.text}
                </span>
              </li>
            ))}
          </ul>
          {matching.length > shown.length && (
            <p className="text-xs text-muted-foreground">
              {t('{n, plural, one {# more sentence} other {# more sentences}}. Type to narrow.', {
                n: matching.length - shown.length,
              })}
            </p>
          )}
          <p className="text-xs text-muted-foreground">{t('Enter to link · Esc to cancel')}</p>
        </>
      )}
    </div>
  );
}

function EditLink({ titleId, doc, request, onDone }) {
  const link = (doc.sentenceLinks || []).find((l) => l.id === request.linkId);
  const labels = linkLabelsOf(doc.layerInfo.sentenceLinks);
  if (!link)
    return (
      <p id={titleId} className="text-sm text-muted-foreground">
        {t('Link not found')}
      </p>
    );
  const number = (id) => (doc.sentences || []).findIndex((s) => s.id === id) + 1;
  // A label no longer listed stays shown, as what the link holds.
  const shown = labels.includes(link.label) ? labels : [link.label, ...labels];
  const relabel = async (label) => {
    onDone();
    if (label !== link.label) await doc.relabelSentenceLink(link.id, label);
  };
  const remove = async () => {
    // Its chip goes with it, so focus goes to the sentence's Link button.
    const next = request.anchor?.closest('.igt-sentence')?.querySelector('.igt-slink-add');
    onDone();
    next?.focus();
    await doc.removeSentenceLink(link.id);
  };
  return (
    <div className="flex flex-col gap-2 text-sm">
      <div id={titleId} className="font-medium" dir="auto">
        {t('Sentence {a} → sentence {b}', {
          a: number(link.source),
          b: number(link.target),
        })}
      </div>
      <div role="group" aria-label={t('Label')} className="flex flex-col gap-1">
        {shown.map((l) => (
          <button
            key={l}
            type="button"
            aria-pressed={l === link.label}
            data-autofocus={l === link.label || undefined}
            disabled={!labels.includes(l)}
            className={`rounded-md px-2 py-1 text-start hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${l === link.label ? 'bg-accent font-medium' : ''}`}
            onClick={() => relabel(l)}
            dir="auto"
          >
            {l}
          </button>
        ))}
      </div>
      <div className="flex justify-end">
        <Button variant="outline" size="sm" onClick={remove}>
          {t('Remove link')}
        </Button>
      </div>
    </div>
  );
}
