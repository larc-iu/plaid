// The assistant's part of the ELAN wizard on screen: the choice of assistant
// on the Files step and a turn in place of a step (useWizardAssistant.js).

import { useEffect, useRef, useState } from 'react';
import { Loader2, Square } from 'lucide-react';
import { Button } from '@ui/components/ui/button';
import { Input } from '@ui/components/ui/input';
import { AssistantMark } from '@ui/components/assistant/PlaidMarks.jsx';
import { DisclosureButton } from '@ui/components/assistant/AssistantDisclosure.jsx';
import { t } from '@ui/lib/i18n.js';
import { isEnter } from '@ui/lib/chords.js';
import { REPLY_CHARS } from '@/import/elan/wizardTurn';
import { NO_ASSISTANT } from './useWizardAssistant.js';

/** The choice of assistant, with None, and what its operator says of it. */
export const AssistantChoice = ({ helper, disabled }) =>
  helper.assistants.length > 0 && (
    <span className="flex items-center gap-1">
      <label className="flex items-center gap-2 text-sm text-muted-foreground">
        <AssistantMark className="h-4 w-4" />
        {t('Assistant')}
        <select
          className="h-8 rounded-md border bg-background px-2 text-sm text-foreground"
          value={helper.service?.serviceId ?? NO_ASSISTANT}
          disabled={disabled}
          onChange={(e) => helper.choose(e.target.value)}
        >
          {helper.assistants.map((s) => (
            <option key={s.serviceId} value={s.serviceId}>
              {s.serviceName}
            </option>
          ))}
          <option value={NO_ASSISTANT}>{t('None')}</option>
        </select>
      </label>
      <DisclosureButton text={helper.service?.extras?.disclosure?.trim() || null} />
    </span>
  );

// What an answer makes of its tier, as the list under the turn names it.
const becomes = (a, newFieldText, alikeField) => {
  switch (a.value) {
    case 'sentences':
      return t('Sentences');
    case 'words':
      return t('Words');
    case 'morphemes':
      return t('Morphemes');
    case 'none':
      return t('None');
    case 'skip':
      return t('Skip');
    case 'orthography':
      return t('Orthography');
    case 'times only':
      return t('Times only');
    case 'morpheme type':
      return t('Morpheme type');
    case 'keep both':
      return t('Keep both');
    case 'merge':
      return t('Merge as “{name}”', { name: a.name });
    case 'gloss':
    case 'part of speech':
      // The field it fills beside it, as on the step.
      return (
        <>
          {a.value === 'gloss' ? t('Gloss') : t('Part of speech')}
          <span className="ms-2 text-xs text-muted-foreground">
            {t('field “{name}”', { name: a.name })}
          </span>
        </>
      );
    default:
      // A field: its name, and what it is when it is new.
      return (
        <>
          {a.name}
          {a.fresh && (
            <span className="ms-2 text-xs text-muted-foreground">
              {alikeField(a.level, a.name)
                ? t('new field, and this project already has “{name}”', {
                    name: alikeField(a.level, a.name),
                  })
                : newFieldText(a.level)}
            </span>
          )}
        </>
      );
  }
};

/**
 * The assistant's turn, in place of a step: what the person wrote, the
 * assistant's sentence, its answers as tier → what it becomes, and the ways
 * on.
 *
 * @param kindLabel  (kind) => the name of a kind of step, for a words or
 *   morphemes answer with no tier
 * @param filesText  (files) => the files a turn is about, named short
 * @param newFieldText  (level) => what a new field at that level is called
 * @param alikeField  (level, name) => the project's field whose name reads
 *   like a new field's, or null
 */
export const AssistantTurn = ({ helper, kindLabel, filesText, newFieldText, alikeField }) => {
  const { turn } = helper;
  const [text, setText] = useState('');
  const yesRef = useRef(null);
  const replyRef = useRef(null);
  // A turn that arrives takes the focus: to Yes, else to the reply box.
  useEffect(() => {
    if (turn && !turn.waiting) (yesRef.current ?? replyRef.current)?.focus({ preventScroll: true });
  }, [turn]);
  const send = () => {
    if (!text.trim()) return;
    helper.reply(text);
    setText('');
  };
  return (
    <div className="flex flex-col gap-3">
      {turn.reply && (
        <p
          className="max-w-[85%] self-end whitespace-pre-line rounded-xl border bg-muted/50 px-3 py-2 text-sm"
          dir="auto"
        >
          {turn.reply}
        </p>
      )}
      {turn.waiting ? (
        <div className="flex items-center gap-2" aria-busy="true">
          <AssistantMark className="h-4 w-4" />
          <Loader2
            aria-label={t('Waiting for the assistant')}
            className="h-4 w-4 animate-spin text-muted-foreground"
          />
          <Button type="button" variant="outline" size="sm" onClick={helper.stop}>
            <Square className="h-3.5 w-3.5" /> {t('Stop')}
          </Button>
        </div>
      ) : (
        <>
          {turn.say && (
            <div className="flex max-w-[92%] items-start gap-2 rounded-xl border border-primary/20 bg-primary/5 px-3 py-2">
              <AssistantMark className="mt-0.5 h-4 w-4 shrink-0" />
              {/* i18n-ignore: the model's words, shown as they came */}
              <p dir="auto" aria-live="polite">
                {turn.say}
              </p>
            </div>
          )}
          {turn.applied.length > 0 && turn.files && (
            <p className="-mb-2 text-xs text-muted-foreground">{filesText(turn.files)}</p>
          )}
          {turn.applied.length > 0 && (
            <ul className="flex flex-col gap-1 text-sm">
              {turn.applied.map((a) => (
                <li key={a.question} className="flex flex-wrap items-baseline gap-x-2">
                  <span className="font-medium">{a.tier ?? kindLabel(a.kind)}</span>
                  <span aria-hidden className="text-muted-foreground">
                    {'→'}
                  </span>
                  <span>{becomes(a, newFieldText, alikeField)}</span>
                </li>
              ))}
            </ul>
          )}
          {turn.applied.length > 0 && (
            <div className="flex gap-2">
              <Button ref={yesRef} type="button" onClick={helper.yes}>
                {t('Yes')}
              </Button>
              <Button type="button" variant="outline" onClick={helper.no}>
                {t('No')}
              </Button>
            </div>
          )}
          <div className="flex gap-2">
            <Input
              ref={replyRef}
              value={text}
              maxLength={REPLY_CHARS}
              placeholder={t('Reply')}
              aria-label={t('Reply')}
              dir="auto"
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (isEnter(e) && !e.shiftKey) {
                  e.preventDefault();
                  send();
                }
              }}
            />
            <Button type="button" variant="outline" disabled={!text.trim()} onClick={send}>
              {t('Send')}
            </Button>
          </div>
          <button
            type="button"
            className="self-start text-sm text-muted-foreground underline decoration-dotted underline-offset-2 hover:text-foreground"
            onClick={helper.byHand}
          >
            {t('Choose myself')}
          </button>
        </>
      )}
    </div>
  );
};
