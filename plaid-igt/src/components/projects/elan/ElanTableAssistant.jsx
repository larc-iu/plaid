// The assistant's part of the ELAN import on screen: the choice of assistant
// on the Files step, the quiet mark of a row it set, and the chat under the
// preview (useTableAssistant.js). The chat is a chat box and nothing else:
// its settings are in the table.

import { useEffect, useRef, useState } from 'react';
import { Loader2, Square } from 'lucide-react';
import { Button } from '@ui/components/ui/button';
import { Input } from '@ui/components/ui/input';
import { AssistantMark } from '@ui/components/assistant/PlaidMarks.jsx';
import { DisclosureButton } from '@ui/components/assistant/AssistantDisclosure.jsx';
import { listOf, t } from '@ui/lib/i18n.js';
import { isEnter } from '@ui/lib/chords.js';
import { NAMED } from '@/import/elan/table';
import { REPLY_CHARS } from '@/import/elan/tableTurn';
import { NO_ASSISTANT } from './useTableAssistant.js';
import { becomesLabel, filesText } from './becomesLabels.js';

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

/** The quiet mark of a row the assistant set, there until a person changes it. */
export const SetByAssistant = () => (
  <span
    role="img"
    aria-label={t('Set by assistant')}
    title={t('Set by assistant')}
    className="inline-flex shrink-0 self-center opacity-60"
  >
    <AssistantMark className="h-3.5 w-3.5" />
  </span>
);

/**
 * What a turn set, as the page says it from the settings applied, never
 * from the assistant's words.
 */
const setLine = (set) =>
  set.length
    ? t('Set {list}.', {
        list: listOf(
          set.map((x) =>
            NAMED.has(x.becomes)
              ? t('{tier} to {becomes}, “{name}”', {
                  tier: x.tier,
                  becomes: becomesLabel(x.becomes),
                  name: x.name,
                })
              : t('{tier} to {becomes}', { tier: x.tier, becomes: becomesLabel(x.becomes) }),
          ),
        ),
      })
    : t('No tier changed.');

/**
 * The chat with the assistant, a box of its own under the preview: what each
 * turn set and its sentence, the person's replies, a line while a turn is
 * out, and the reply field.
 */
export const AssistantChat = ({ helper }) => {
  const [text, setText] = useState('');
  const end = useRef(null);
  const field = useRef(null);
  const count = helper.messages.length;
  // The newest line in view, the box scrolling, never the page.
  useEffect(() => {
    const box = end.current?.parentElement;
    if (box) box.scrollTop = box.scrollHeight;
  }, [count, helper.working]);
  // A run over, the reply field takes the focus where the page had lost it
  // (the field and Send disabled while it ran, the Stop button gone).
  const wasWorking = useRef(false);
  useEffect(() => {
    const ended = wasWorking.current && !helper.working;
    wasWorking.current = helper.working;
    const at = document.activeElement;
    if (ended && (!at || at === document.body)) field.current?.focus({ preventScroll: true });
  }, [helper.working]);
  const send = () => {
    if (!text.trim() || helper.working) return;
    helper.reply(text);
    setText('');
  };
  return (
    <section aria-label={t('Assistant')} className="flex flex-col gap-3">
      <h2 className="flex items-center gap-2 text-sm font-medium">
        <AssistantMark className="h-4 w-4" />
        {t('Assistant')}
      </h2>
      <div className="flex max-h-80 flex-col gap-2 overflow-y-auto">
        <div className="flex flex-col gap-2" aria-live="polite">
          {helper.messages.map((m, i) =>
            m.by === 'person' ? (
              <p
                key={i}
                className="max-w-[85%] self-end whitespace-pre-line rounded-xl border bg-muted/50 px-3 py-2 text-sm"
                dir="auto"
              >
                {m.text}
              </p>
            ) : (
              <div
                key={i}
                className="flex max-w-[92%] flex-col gap-1 rounded-xl border border-primary/20 bg-primary/5 px-3 py-2 text-sm"
              >
                {m.files && (
                  <p className="text-xs font-medium text-muted-foreground">{filesText(m.files)}</p>
                )}
                {m.by === 'failed' ? (
                  <p>{t('No answer. The table is as it was.')}</p>
                ) : (
                  <>
                    <p>
                      {setLine(m.set)}
                      {m.dropped.length > 0 &&
                        ` ${t('{tiers} could not be set.', { tiers: listOf(m.dropped) })}`}
                      {m.unknown > 0 &&
                        ` ${t('{n, plural, one {# setting named no tier.} other {# settings named no tier.}}', { n: m.unknown })}`}
                    </p>
                    {/* i18n-ignore: the model's words, whole, as they came */}
                    {m.text && (
                      <p className="whitespace-pre-line" dir="auto">
                        {m.text}
                      </p>
                    )}
                  </>
                )}
              </div>
            ),
          )}
        </div>
        {helper.working && (
          <span className="flex items-center gap-2" aria-busy="true">
            <Loader2 aria-hidden className="h-4 w-4 animate-spin text-muted-foreground" />
            <span className="text-sm text-muted-foreground" role="status">
              {helper.reading?.files?.length
                ? t('Reading {files}', { files: filesText(helper.reading.files) })
                : t('Waiting for the assistant')}
            </span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              data-assistant-stop
              onClick={helper.stop}
            >
              <Square className="h-3.5 w-3.5" /> {t('Stop')}
            </Button>
          </span>
        )}
        <span ref={end} />
      </div>
      <div className="flex gap-2">
        <Input
          ref={field}
          value={text}
          disabled={helper.working}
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
        <Button
          type="button"
          variant="outline"
          disabled={!text.trim() || helper.working}
          onClick={send}
        >
          {t('Send')}
        </Button>
      </div>
    </section>
  );
};
