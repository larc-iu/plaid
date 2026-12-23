import { useState, useRef, useEffect, useLayoutEffect, useMemo, useCallback } from 'react';
import { Trash2, Plus, X } from 'lucide-react';
import { Button } from '@ui/components/ui/button';
import { Input } from '@ui/components/ui/input';
import { Popover, PopoverAnchor, PopoverContent } from '@ui/components/ui/popover';
import { Switch } from '@ui/components/ui/switch';
import { Label } from '@ui/components/ui/label';
import { Notice } from '@ui/components/shared/Notice.jsx';
import { utf16ToCp } from '@larc-iu/plaid-client';
import { byPosition, tokensWithin } from '../../domain/sentenceRows.js';
import { notifyError, notifyInfo } from '../../utils/feedback.jsx';
import { stableKey } from '@ui/domain/pendingIds.js';
import { useFollowedState } from '@ui/hooks/useFollowedState.js';
import { isEnter } from '@ui/lib/chords.js';
import { t } from '@ui/lib/i18n.js';
import classes from './TokenVisualizer.module.css';

// How far, in pixels, the mouse may move between press and release and still
// have clicked.
const CLICK_SLOP = 4;

// Raw-text overlay editor for the three-layer token hierarchy. The editable
// surface is the TOKEN layer (rendered as badges over the document text); a
// token split into more than one word is a multi-word token (teal). Sentences
// are shown by a green border on each sentence's first token and toggled by
// clicking a token (split/merge server-side).
//
// Hovering a token opens its panel — token text + range, a sentence-start
// toggle, the word editor inline (split a token into words / a multi-word
// token), and a Delete. The panel is a popover opened on hover but PINNED while
// focus is inside it or its words differ from the token's (so it never vanishes
// or moves to another token mid-edit). It dismisses on click-outside and
// Escape, and a click on a token then opens that token's panel. Selecting text
// creates a token, and a live preview relocates tokens when the document text
// is edited after tokenization. There is deliberately NO token-resize affordance: a resize
// keeps token identity while changing what the token means, so annotations
// (incl. other apps' glosses on a shared substrate) silently drift onto
// different text. Boundary fixes are delete + re-create.
export const TokenVisualizer = ({
  text = '',
  originalText = '',
  sentenceTokens = [],
  wordTokens = [],
  morphemeTokens = [],
  morphemeForms = new Map(),
  onWordCreate,
  onWordDelete,
  onSentenceToggle,
  onSetWordMorphemes,
  onOpenInAnnotate,
  flashSentenceId = null,
  // The document's direction. The badges lay out by it, as the annotation
  // grid's columns do, and each badge's own text takes its own.
  textDirection = 'ltr',
  setError,
}) => {
  // Prefer the parent's error banner for inline validation errors; fall back to
  // a toast if the prop isn't wired.
  const reportError = (msg) => {
    if (typeof setError === 'function') setError(msg);
    else notifyError(msg);
  };
  // `openId` = the token whose panel is open (hover or pinned-while-editing).
  const [openId, setOpenId] = useFollowedState(null);
  const [draftForms, setDraftForms] = useState([]);
  const textContainerRef = useRef(null);
  const openTimer = useRef(null);
  const closeTimer = useRef(null);
  const panelRef = useRef(null); // the open panel's content, for focus checks
  // Set by Add word, so the input it adds takes the caret when it mounts.
  // Opening a panel on hover mounts the inputs too, and must not.
  const focusAddedWord = useRef(false);
  // Set by Remove word, the place of the word removed. Its button can go with
  // it, and focus then goes to the word input at that place.
  const focusWordAt = useRef(null);

  const isTextDirty = Boolean(originalText) && text !== originalText;

  // One code-point spread of each text, for every slice of it below.
  // `cpSlice` spreads the whole text per call, once per token, which froze a
  // 21,000-word document for minutes on every keystroke.
  const textCps = useMemo(() => Array.from(text), [text]);
  const originalCps = useMemo(() => Array.from(originalText), [originalText]);
  const sliceText = (begin, end) => textCps.slice(begin, end).join('');
  const textLength = textCps.length;

  // Words per token (server positions), and which tokens begin a sentence.
  const sortedMorphemes = useMemo(() => [...morphemeTokens].sort(byPosition), [morphemeTokens]);
  const morphemesByWord = useMemo(
    () => new Map(wordTokens.map((w) => [w.id, tokensWithin(sortedMorphemes, w)])),
    [wordTokens, sortedMorphemes],
  );
  const wordById = useMemo(() => new Map(wordTokens.map((w) => [w.id, w])), [wordTokens]);
  const idByKey = useMemo(() => new Map(wordTokens.map((w) => [String(w.id), w.id])), [wordTokens]);

  // Which sentence a character offset falls in. The hand-off to Annotate needs
  // the sentence TOKEN's id, and a badge only knows its own range. Sentences
  // tile the document, so the containing one is the answer: the last one
  // beginning at or before the offset, found by binary search, not a scan of
  // every sentence for every badge.
  const sentencesByBegin = useMemo(
    () => [...sentenceTokens].sort((a, b) => a.begin - b.begin || a.end - b.end),
    [sentenceTokens],
  );
  // The first token of each sentence, wherever in it the token begins: a
  // sentence can begin on text no token covers (a line's leading spaces, a
  // deleted `«`). A click on it joins the sentence to the one before
  // (ConlluDocument._boundaryAt).
  const sentenceInitialWordIds = useMemo(() => {
    const words = [...wordTokens].sort((a, b) => a.begin - b.begin);
    const ids = new Set();
    let i = 0;
    for (const s of sentencesByBegin) {
      while (i < words.length && words[i].begin < s.begin) i += 1;
      if (i < words.length && words[i].begin < s.end) ids.add(words[i].id);
    }
    return ids;
  }, [wordTokens, sentencesByBegin]);
  const sentenceTokenAt = useCallback(
    (offset) => {
      let lo = 0;
      let hi = sentencesByBegin.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (sentencesByBegin[mid].begin <= offset) lo = mid + 1;
        else hi = mid;
      }
      // An empty sentence holds no offset and hides none behind it.
      for (let i = lo - 1; i >= 0; i--) {
        const sentence = sentencesByBegin[i];
        if (offset < sentence.end) return sentence;
        if (sentence.begin < sentence.end) break;
      }
      return sentencesByBegin.length === 1 ? sentencesByBegin[0] : null;
    },
    [sentencesByBegin],
  );

  const formOf = (m, word) => {
    const f = morphemeForms.get(m.id);
    return f != null && f !== '' ? f : sliceText(word.begin, word.end);
  };
  // A token's current word forms — its words' Form-or-substring, or the token's
  // own surface for a 1:1 token. Seeds the editor and detects unsaved changes.
  const currentFormsOf = (word) => {
    const ms = morphemesByWord.get(word.id) || [];
    return ms.length ? ms.map((m) => formOf(m, word)) : [sliceText(word.begin, word.end)];
  };

  // --- hover open/close with pin-while-editing ---
  const OPEN_DELAY = 150;
  const CLOSE_DELAY = 200;
  const clearOpen = () => {
    if (openTimer.current) {
      clearTimeout(openTimer.current);
      openTimer.current = null;
    }
  };
  const clearClose = () => {
    if (closeTimer.current) {
      clearTimeout(closeTimer.current);
      closeTimer.current = null;
    }
  };
  // True while focus is inside the open panel — i.e. the user is editing.
  const isEditing = () => !!(panelRef.current && panelRef.current.contains(document.activeElement));
  // True while the open panel's words differ from its token's: a draft. Read
  // by the hover timers, so it is kept for the latest render.
  const openWord = openId != null ? wordById.get(openId) : null;
  const draftHeld = useRef(false);
  draftHeld.current =
    !!openWord && JSON.stringify(draftForms) !== JSON.stringify(currentFormsOf(openWord));
  const isPinned = () => isEditing() || draftHeld.current;
  // The badge of a token as it is on screen now, found by the token's id. A
  // badge is drawn again in another sentence block when a sentence is split
  // or merged at it, so an element kept from before can be off the page. The
  // last one found is reused only while it is still on the page.
  const foundBadge = useRef(null);
  const badgeOf = (id) => {
    if (id == null) return null;
    const known = foundBadge.current;
    if (known?.isConnected && known.dataset.wordId === String(id)) return known;
    foundBadge.current =
      [...(textContainerRef.current?.querySelectorAll('[data-word-id]') || [])].find(
        (el) => el.dataset.wordId === String(id),
      ) ?? null;
    return foundBadge.current;
  };
  // What the one panel is anchored to: the open token's badge element. A new
  // element is a new anchor, so the panel is placed again when the badge moves.
  const [anchorEl, setAnchorEl] = useState(null);
  const anchorRef = useMemo(() => ({ current: anchorEl }), [anchorEl]);
  const openNow = (id) => {
    const word = wordById.get(id);
    focusAddedWord.current = false;
    if (word) setDraftForms(currentFormsOf(word)); // seed editor with current words
    setOpenId(id);
  };
  const requestOpen = (id) => {
    clearClose();
    if (openId === id) return;
    if (isPinned()) return; // an edit under way keeps its panel on its token
    clearOpen();
    openTimer.current = setTimeout(() => {
      openTimer.current = null;
      openNow(id);
    }, OPEN_DELAY);
  };
  const requestClose = () => {
    clearOpen();
    clearClose();
    closeTimer.current = setTimeout(() => {
      closeTimer.current = null;
      if (isPinned()) return; // keep open while editing
      setOpenId(null);
    }, CLOSE_DELAY);
  };
  const keepOpen = () => {
    clearOpen();
    clearClose();
  };
  const closePanel = () => {
    clearOpen();
    clearClose();
    setOpenId(null);
  };
  // After every render (any render can draw the badge again), the open panel
  // follows its token's badge. A panel whose token has no badge any more
  // (deleted, or left out of the text) closes, so pointing at a token always
  // opens its panel again. State is set only when the badge really changed.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useLayoutEffect(() => {
    const el = openId == null ? null : badgeOf(openId);
    if (openId != null && !el) closePanel();
    if (el !== anchorEl) setAnchorEl(el);
  });
  // After Remove word, a word input takes focus if focus left the panel with
  // the button, so the pointer and keys stay on this panel.
  useLayoutEffect(() => {
    const at = focusWordAt.current;
    if (at == null) return;
    focusWordAt.current = null;
    const panel = panelRef.current;
    if (!panel || panel.contains(document.activeElement)) return;
    panel.querySelector(`input[aria-label="${t('Word {n}', { n: at + 1 })}"]`)?.focus();
  });
  useEffect(
    () => () => {
      clearOpen();
      clearClose();
    },
    [],
  );

  // Click a token (or its panel switch) to toggle whether it starts a sentence.
  const toggleSentence = async (word) => {
    if (isTextDirty || !onSentenceToggle) return;
    try {
      await onSentenceToggle(word.begin);
    } catch (e) {
      console.error('Failed to toggle sentence boundary:', e);
    }
  };

  const handleDeleteClick = async (word) => {
    closePanel();
    try {
      await onWordDelete?.(word.id);
    } catch (e) {
      console.error('Token delete failed:', e);
    }
  };

  // Apply the edited word forms (split into words / a multi-word token). No-op
  // when unchanged, so simply hovering + closing never rewrites the token.
  const saveWords = async (word) => {
    const forms = draftForms.map((f) => f.trim()).filter(Boolean);
    const current = currentFormsOf(word).map((f) => f.trim());
    closePanel();
    const empty = draftForms.length - forms.length;
    if (empty > 0 && forms.length === 0) notifyInfo(t('No words. Nothing saved.'));
    else if (empty > 0) {
      notifyInfo(
        t('{n, plural, one {Empty word left out.} other {{n} empty words left out.}}', {
          n: empty,
        }),
      );
    }
    const changed = forms.length > 0 && JSON.stringify(forms) !== JSON.stringify(current);
    if (changed && onSetWordMorphemes) {
      try {
        await onSetWordMorphemes(word, forms);
      } catch (e) {
        console.error('Set words failed:', e);
      }
    }
  };

  // --- select text -> create token --- (offsets mapped via a TreeWalker that
  // skips overlay nodes so only the linear document text is measured)
  const handleTextSelection = () => {
    if (!onWordCreate || isTextDirty) return;
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0) return;
    const range = selection.getRangeAt(0);
    if (!range || range.collapsed) return;
    const container = textContainerRef.current;
    if (!container || !container.contains(range.commonAncestorContainer)) return;
    const selectedText = range.toString();
    if (!selectedText) return;

    const map = [];
    const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT, {
      acceptNode: (node) =>
        node.parentElement && node.parentElement.closest('.tv-overlay')
          ? NodeFilter.FILTER_REJECT
          : NodeFilter.FILTER_ACCEPT,
    });
    let pos = 0;
    let node;
    while ((node = walker.nextNode())) {
      for (let i = 0; i < node.textContent.length; i++) {
        map.push({ node, offset: i, pos });
        pos += 1;
      }
    }

    let start = -1;
    let end = -1;
    for (const m of map) {
      if (m.node === range.startContainer && m.offset === range.startOffset) start = m.pos;
      if (m.node === range.endContainer && m.offset === range.endOffset) {
        end = m.pos;
        break;
      }
    }
    if (end === -1 && range.endContainer.nodeType === Node.TEXT_NODE) {
      for (const m of map) {
        if (m.node === range.endContainer && m.offset === range.endOffset - 1) {
          end = m.pos + 1;
          break;
        }
      }
    }
    // Fall back to first occurrence if the DOM walk didn't line up.
    if (start === -1 || end === -1 || start >= end || text.slice(start, end) !== selectedText) {
      const idx = text.indexOf(selectedText);
      if (idx === -1) return;
      start = idx;
      end = idx + selectedText.length;
    }

    // The DOM walk + indexOf above produce UTF-16 positions in the rendered
    // text (which equals the body); convert to canonical code-point offsets
    // before comparing to token offsets / sending to the server.
    start = utf16ToCp(text, start);
    end = utf16ToCp(text, end);

    if (wordTokens.some((w) => start < w.end && end > w.begin)) {
      reportError(t('The selection overlaps an existing token.'));
      return;
    }
    onWordCreate(start, end);
    selection.removeAllRanges();
  };

  // --- live relocation of tokens when the text is edited after tokenization ---
  const adjustedWords = useMemo(() => {
    const words = wordTokens;
    const original = originalText;
    const current = text;
    if (!original || original === current) return words;
    // Work in code points (token offsets are code points), each text spread
    // once. The search runs on the UTF-16 string, with its positions mapped
    // to code points and back by table, not by re-spreading the text.
    const oCps = originalCps;
    const cCps = textCps;
    const curLen = cCps.length;
    const cpToUnit = new Int32Array(curLen + 1);
    const unitToCp = new Int32Array(current.length + 1);
    for (let c = 0, u = 0; c < curLen; c++) {
      cpToUnit[c] = u;
      unitToCp[u] = c;
      if (cCps[c].length === 2) unitToCp[u + 1] = c + 1;
      u += cCps[c].length;
      cpToUnit[c + 1] = u;
    }
    unitToCp[current.length] = curLen;
    let editPos = 0;
    while (editPos < Math.min(oCps.length, cCps.length) && oCps[editPos] === cCps[editPos])
      editPos += 1;
    const lengthDiff = cCps.length - oCps.length;

    return words.map((word) => {
      const wordCps = oCps.slice(word.begin, word.end);
      const wordText = wordCps.join('');
      // A token with no text in `original` cannot be looked for: '' is found
      // everywhere, and the search below would never end.
      if (!wordText) return { ...word, invalid: true };
      if (word.end <= editPos) return word;
      if (word.begin >= editPos) {
        const nb = word.begin + lengthDiff;
        const ne = word.end + lengthDiff;
        if (nb >= 0 && ne <= curLen && cCps.slice(nb, ne).join('') === wordText) {
          return { ...word, begin: nb, end: ne, adjusted: true };
        }
      }
      let best = null;
      let bestScore = -1;
      let from = 0;
      while (from <= curLen) {
        const unit = current.indexOf(wordText, cpToUnit[from]);
        if (unit === -1) break;
        const idx = unitToCp[unit];
        const score = 1000 - Math.abs(idx - word.begin);
        if (score > bestScore) {
          bestScore = score;
          best = { begin: idx, end: idx + wordCps.length };
        }
        from = idx + 1;
      }
      if (best) return { ...word, begin: best.begin, end: best.end, adjusted: true };
      return { ...word, invalid: true };
    });
  }, [wordTokens, originalText, text, originalCps, textCps]);

  const displayOf = (word) => (word.begin === word.end ? '∅' : sliceText(word.begin, word.end));
  const isMwtWord = (word) => (morphemesByWord.get(word.id) || []).length > 1;

  // A token's id as the server knows it, from its badge's `data-word-id`.
  const idOfBadge = (el) => idByKey.get(el?.dataset?.wordId);
  const badgeAt = (target) => target?.closest?.('[data-word-id]') ?? null;
  // The badges carry no handlers of their own: the container hears every
  // badge's click and pointer, so a hover or an open panel never draws the
  // badges again (REV8-APPS note: 10,000 of them took 600 ms a hover).
  // Where the mouse went down: letting go somewhere else is a selection of
  // text, not a click on the token.
  const pressedAt = useRef(null);
  const onPress = (e) => {
    pressedAt.current = { x: e.clientX, y: e.clientY };
  };
  const onBadgeClick = (e) => {
    const from = pressedAt.current;
    if (from && Math.hypot(e.clientX - from.x, e.clientY - from.y) > CLICK_SLOP) return;
    const badge = badgeAt(e.target);
    const id = idOfBadge(badge);
    if (id === undefined) return;
    // Alt+click hands over to Annotate, the mirror of Alt+click on a word
    // there. It must not also toggle the sentence boundary on the way
    // out, which is what a plain click here does.
    const sentenceId = badge.dataset.sentence;
    if (onOpenInAnnotate && sentenceId && e.altKey) {
      e.preventDefault();
      e.stopPropagation();
      onOpenInAnnotate(sentenceId);
      return;
    }
    const word = wordById.get(id);
    if (word) toggleSentence(word);
    // A click on a token dismisses the open panel (a click outside it), and
    // no hover follows while the pointer stays put. The clicked token's panel
    // opens once the dismissal has run.
    if (!isTextDirty) setTimeout(() => openNow(id), 0);
  };
  // No panel while the text is dirty: the badges are relocated previews, and
  // editing is blocked until the text is saved.
  const onBadgeOver = (e) => {
    if (isTextDirty) return;
    const badge = badgeAt(e.target);
    if (!badge || badge.contains(e.relatedTarget)) return;
    const id = idOfBadge(badge);
    if (id !== undefined) requestOpen(id);
  };
  const onBadgeOut = (e) => {
    if (isTextDirty) return;
    const badge = badgeAt(e.target);
    if (!badge || badge.contains(e.relatedTarget)) return;
    requestClose();
  };

  const toggleTitle = onSentenceToggle ? t('Click to toggle the sentence boundary.') : null;
  const handOffTitle = onOpenInAnnotate ? t('Alt+click to annotate this sentence.') : null;

  const renderWordBadge = (word) => {
    const sentenceToken = sentenceTokenAt(word.begin);
    // A plain span: the one panel is anchored to the badge it opened from.
    // A popover around every badge cost seconds on a long document.
    return (
      <span
        key={`w-${stableKey(word.id)}`}
        className={classes.badge}
        dir="auto"
        data-mwt={isMwtWord(word)}
        data-sent-start={sentenceInitialWordIds.has(word.id)}
        data-sentence={sentenceToken?.id}
        data-word-id={word.id}
        title={[toggleTitle, sentenceToken && handOffTitle].filter(Boolean).join(' ') || undefined}
      >
        {displayOf(word)}
      </span>
    );
  };

  // The one hover panel, for the open token, anchored to its badge.
  const renderPanel = () => {
    const word = !isTextDirty && openId != null ? wordById.get(openId) : null;
    if (!word || !anchorEl?.isConnected) return null;
    const display = displayOf(word);
    const isSentStart = sentenceInitialWordIds.has(word.id);
    const isMwt = isMwtWord(word);
    // On a document that cannot be edited the panel has one thing to say: the
    // words of a multi-word token.
    if (!onSentenceToggle && !onSetWordMorphemes && !onWordDelete && !isMwt) return null;
    return (
      <Popover
        key={`p-${stableKey(word.id)}`}
        open
        onOpenChange={(next) => {
          if (!next) closePanel();
        }}
      >
        <PopoverAnchor virtualRef={anchorRef} />
        <PopoverContent
          align="center"
          data-token-panel="true"
          className="w-auto min-w-[244px] max-w-[320px] p-3"
          // Hovering opens this panel, so it must not take focus on the way in
          // or hand it back on the way out: the caret belongs to whatever the
          // user was doing.
          onOpenAutoFocus={(e) => e.preventDefault()}
          onCloseAutoFocus={(e) => e.preventDefault()}
          onMouseEnter={keepOpen}
          onMouseLeave={requestClose}
        >
          <div ref={panelRef} className="flex flex-col gap-2">
            <div className="flex items-center justify-between gap-4">
              <span dir="auto" className="font-text text-sm font-semibold">
                {display}
              </span>
            </div>

            {onSentenceToggle && (
              <div className="flex items-center gap-2">
                <Switch
                  id={`sent-${word.id}`}
                  checked={isSentStart}
                  onCheckedChange={() => toggleSentence(word)}
                />
                <Label htmlFor={`sent-${word.id}`}>{t('Start of sentence')}</Label>
              </div>
            )}

            {onSetWordMorphemes && (
              <>
                <div className="border-t" />
                <span className="text-xs text-muted-foreground">
                  {isMwt ? t('Words (multi-word token)') : t('Words')}
                </span>
                <div className="flex flex-col gap-1.5">
                  {draftForms.map((form, i) => (
                    <div key={i} className="flex items-center gap-2">
                      <Input
                        value={form}
                        aria-label={t('Word {n}', { n: i + 1 })}
                        autoFocus={focusAddedWord.current && i === draftForms.length - 1}
                        onFocus={() => {
                          focusAddedWord.current = false;
                        }}
                        spellCheck={false}
                        onChange={(e) =>
                          setDraftForms((prev) =>
                            prev.map((f, idx) => (idx === i ? e.target.value : f)),
                          )
                        }
                        onKeyDown={(e) => {
                          if (isEnter(e)) {
                            e.preventDefault();
                            saveWords(word);
                          }
                        }}
                        className="h-8 flex-1 font-text text-sm"
                      />
                      {draftForms.length > 1 && (
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-7 w-7 shrink-0"
                          onClick={() => {
                            focusWordAt.current = Math.min(i, draftForms.length - 2);
                            setDraftForms((prev) => prev.filter((_, idx) => idx !== i));
                          }}
                          aria-label={t('Remove word')}
                        >
                          <X className="h-3.5 w-3.5" />
                        </Button>
                      )}
                    </div>
                  ))}
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-7 gap-1 self-start px-2 text-xs"
                    onClick={() => {
                      focusAddedWord.current = true;
                      setDraftForms((prev) => [...prev, '']);
                    }}
                  >
                    <Plus className="h-3.5 w-3.5" />
                    {t('Add word')}
                  </Button>
                </div>
              </>
            )}

            {!onSetWordMorphemes && isMwt && (
              <>
                <div className="border-t" />
                <span className="text-xs text-muted-foreground">
                  {t('Words (multi-word token)')}
                </span>
                <ul className="flex flex-col gap-1 font-text text-sm">
                  {currentFormsOf(word).map((form, i) => (
                    <li key={i} dir="auto">
                      {form}
                    </li>
                  ))}
                </ul>
              </>
            )}

            {(onWordDelete || onSetWordMorphemes) && <div className="border-t" />}
            <div className="flex items-center justify-between gap-2 empty:hidden">
              {onWordDelete ? (
                <Button
                  variant="outline"
                  size="sm"
                  className="h-7 gap-1 px-2 text-xs text-destructive hover:text-destructive"
                  onClick={() => handleDeleteClick(word)}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  {t('Delete')}
                </Button>
              ) : (
                onSetWordMorphemes && <span />
              )}
              {onSetWordMorphemes && (
                <Button size="sm" className="h-7 px-3 text-xs" onClick={() => saveWords(word)}>
                  {t('Save')}
                </Button>
              )}
            </div>
          </div>
        </PopoverContent>
      </Popover>
    );
  };

  const renderText = () => {
    const adjusted = adjustedWords;
    const valid = adjusted.filter((w) => !w.invalid).sort((a, b) => a.begin - b.begin);
    const invalid = adjusted.filter((w) => w.invalid);

    // Group tokens into sentences (a token that begins a sentence starts a block).
    const sentences = [];
    let current = [];
    valid.forEach((word) => {
      if (sentenceInitialWordIds.has(word.id) && current.length) {
        sentences.push(current);
        current = [];
      }
      current.push(word);
    });
    if (current.length) sentences.push(current);
    if (!sentences.length && valid.length) sentences.push(valid);

    let lastEnd = 0;
    const blocks = sentences.map((words, si) => {
      const els = [];
      words.forEach((word, wi) => {
        if (word.begin > lastEnd) {
          els.push(
            <span key={`bt-${si}-${wi}`} className={classes.plainText}>
              {sliceText(lastEnd, word.begin)}
            </span>,
          );
        }
        els.push(renderWordBadge(word));
        lastEnd = Math.max(lastEnd, word.end);
      });
      // The block carries its sentence token's id so a hand-off FROM Annotate
      // can scroll to it. Read off the first word, since a block is exactly the
      // run of words between two sentence starts.
      const blockSentence = words.length ? sentenceTokenAt(words[0].begin) : null;
      // The text after its last word that is still its sentence's (a final
      // period no word holds) ends this block, not the next one's line. In
      // the same order as the text, which selecting reads the offsets from.
      // Not over unsaved text, where the tokens have moved and the sentence's
      // stored end has not.
      const ends =
        !isTextDirty && blockSentence && blockSentence.end <= textLength ? blockSentence.end : null;
      if (ends != null && ends > lastEnd) {
        els.push(
          <span key={`bt-${si}-end`} className={classes.plainText}>
            {sliceText(lastEnd, ends)}
          </span>,
        );
        lastEnd = ends;
      }
      return (
        <div
          key={`s-${si}`}
          className={classes.sentence}
          data-sentence-block={blockSentence?.id}
          data-flash={blockSentence && blockSentence.id === flashSentenceId ? 'true' : undefined}
        >
          {els}
        </div>
      );
    });

    if (lastEnd < textLength) {
      blocks.push(
        <div key="trail" className={classes.plainText}>
          {sliceText(lastEnd)}
        </div>,
      );
    }
    if (invalid.length) {
      blocks.push(
        <p key="invalid" dir="ltr" className="mt-2 text-xs text-warning-foreground">
          {t(
            '{n, plural, one {{n} token} other {{n} tokens}} no longer match the edited text. Save and re-tokenize to resync.',
            { n: invalid.length },
          )}
        </p>,
      );
    }
    return blocks;
  };

  // The badges are drawn again only when what they show changes, never for a
  // hover or the panel.
  const blocks = useMemo(
    () => (text && wordTokens.length ? renderText() : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      adjustedWords,
      isTextDirty,
      textCps,
      sentenceTokenAt,
      sentenceInitialWordIds,
      morphemesByWord,
      flashSentenceId,
      toggleTitle,
      handOffTitle,
    ],
  );

  if (!text) {
    return <p className="py-8 text-center text-muted-foreground">{t('No text.')}</p>;
  }

  if (wordTokens.length === 0) {
    return (
      <div>
        <div
          ref={textContainerRef}
          dir={textDirection}
          className={`${classes.container} ${classes.rawText}`}
          onMouseUp={handleTextSelection}
        >
          {text}
        </div>
        <p className="mt-4 text-center text-sm text-muted-foreground">
          {onWordCreate
            ? t('No tokens. Tokenize the text, or select text to create a token.')
            : t('No tokens.')}
        </p>
      </div>
    );
  }

  // Only what works here: a read-only document keeps the hand-off to Annotate.
  const hint = [
    onSentenceToggle && t('Click a token to toggle its sentence boundary.'),
    (onSetWordMorphemes || onWordDelete) && t('Hover a token to edit its words or delete it.'),
    onWordCreate && t('Select text to create a token.'),
    onOpenInAnnotate && t('Alt+click a token to annotate its sentence.'),
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div>
      {isTextDirty && (
        <Notice tone="info" className="mb-2">
          {t('Token positions are shown against the unsaved text. Save the text to apply them.')}
        </Notice>
      )}
      <div
        ref={textContainerRef}
        dir={textDirection}
        className={classes.container}
        onMouseDown={onPress}
        onMouseUp={handleTextSelection}
        onClick={onBadgeClick}
        onMouseOver={onBadgeOver}
        onMouseOut={onBadgeOut}
      >
        {blocks}
      </div>
      {renderPanel()}
      {hint && <p className="mt-3 text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
};
