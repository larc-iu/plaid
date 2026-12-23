import { useCallback, useState } from 'react';
import { Pencil } from 'lucide-react';
import { Button } from '@ui/components/ui/button';
import { SafeMarkdown } from '@ui/components/shared/markdown.jsx';
import { Suspended } from '@ui/components/shared/Suspended';
import { lazyNamed } from '@ui/lib/lazyNamed';
import { t, tx } from '@ui/lib/i18n.js';
import { IconButton } from './NoteSearch.jsx';
import { LinkCard } from './LinkCard.jsx';
import { LinkList } from './LinkList.jsx';
import { linkPart, openingOf } from './linkPart.js';
import { HANDLE_PATTERN, handleParts } from './noteHandles.js';
import { hasEvidence, searchesOf } from './noteModel.js';

// The guideline editor, and so its Markdown. It is the only thing here that
// loads Tiptap, so it waits until someone writes.
const GuidelineEditor = lazyNamed(
  () => import('@ui/components/guidelines/GuidelineEditor.jsx'),
  'GuidelineEditor',
);

// A handle by what it stands for: its count, underlined as a number that moves
// with the texts, or the handle as typed.
const HANDLE_CLASS = {
  ok: 'underline decoration-muted-foreground/60 underline-offset-4',
  loading: 'text-muted-foreground',
  gone: 'text-destructive',
  error: 'text-destructive',
};
const handleTitle = (state, handle) =>
  ({
    ok: handle,
    gone: handle.startsWith('r')
      ? t('No link {handle}', { handle })
      : t('No search {handle}', { handle }),
    error: t('No count'),
  })[state];

/** The searches and the links of a note, as "{" offers them. */
const optionsOf = (note, read) => [
  ...searchesOf(note).map(({ handle, label, pattern }) => ({
    text: `{${handle}}`,
    label: label || pattern,
    hint: read(handle).text,
  })),
  ...(note.links ?? []).map((link) => {
    const { text, gloss } = read(link.handle).link?.reads ?? link.was;
    return {
      text: `{${link.handle}}`,
      label: link.token ? text : openingOf(text),
      hint: gloss && `‘${gloss}’`,
    };
  }),
];

/** A claim's argument or a text block, read or written. Typing is kept as it is
 * made. `id` is the edit button's, and `page` what NotePage hands all its parts. */
export const NoteArgument = ({ id, value, writing, page, onWrite, onChange }) => {
  const { readHandle: read, projectId } = page;
  const markText = useCallback(
    (text) =>
      handleParts(text)?.map((part) => {
        if (!part.handle) return part;
        const { state, text: number, link } = read(part.handle);
        if (link) return linkPart(link, projectId);
        return {
          text: number ?? part.text,
          className: HANDLE_CLASS[state],
          title: handleTitle(state, part.handle),
        };
      }) ?? null,
    [read, projectId],
  );
  // The editor holds its own text, so an argument the assistant's plan replaced
  // while it is open is opened again.
  const [typed, setTyped] = useState({ value, opened: 0 });
  if (typed.value !== value) setTyped({ value, opened: typed.opened + 1 });
  const type = (next) => {
    setTyped((was) => ({ ...was, value: next }));
    onChange(next);
  };
  if (writing) {
    const note = page.noteNow();
    return (
      <div className="flex flex-col gap-2">
        <Suspended>
          <GuidelineEditor
            key={typed.opened}
            value={value}
            onChange={type}
            insertRef={page.insert}
            atoms={{ pattern: HANDLE_PATTERN, mark: markText, options: optionsOf(note, read) }}
            compact
            autoFocus
          />
        </Suspended>
        <LinkList page={page} />
        <div className="flex items-center gap-3">
          <Button size="sm" onClick={() => onWrite(false)}>
            {t('Done')}
          </Button>
          {hasEvidence(note) && (
            <span className="text-xs text-muted-foreground">
              {tx('Click a word or morpheme to link it, or type {brace} for a search or link.', {
                brace: <code>{'{'}</code>,
              })}
            </span>
          )}
        </div>
      </div>
    );
  }
  return (
    <div className="flex items-start gap-3">
      <div className="min-w-0 flex-1">
        {value.trim() ? (
          <LinkCard page={page}>
            <SafeMarkdown className="max-w-3xl" markText={markText}>
              {value}
            </SafeMarkdown>
          </LinkCard>
        ) : (
          <span className="text-sm text-muted-foreground">{t('Empty')}</span>
        )}
      </div>
      <IconButton id={id} icon={Pencil} label={t('Edit')} onClick={() => onWrite(true)} />
    </div>
  );
};
