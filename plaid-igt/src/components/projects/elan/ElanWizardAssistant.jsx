// The assistant's part of the ELAN wizard on screen: the choice of assistant
// on the Files step and the chat beside the steps (useWizardAssistant.js).

import { useEffect, useRef, useState } from 'react';
import { Loader2, RefreshCw, Square } from 'lucide-react';
import { Button } from '@ui/components/ui/button';
import { Input } from '@ui/components/ui/input';
import { AssistantMark } from '@ui/components/assistant/PlaidMarks.jsx';
import { DisclosureButton } from '@ui/components/assistant/AssistantDisclosure.jsx';
import { msg, t } from '@ui/lib/i18n.js';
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

// What each part of a turn's account is called.
const PART_LABEL = {
  same: msg('Merged'),
  sentences: msg('Sentences'),
  words: msg('Words'),
  morphemes: msg('Morphemes'),
  gloss: msg('Gloss'),
  pos: msg('Part of speech'),
  fields: msg('Fields'),
  skip: msg('Left out'),
};

// What each step is called, for what a turn left open or did not apply.
const STEP_LABEL = {
  same: msg('Same tier?'),
  sentences: msg('Sentences'),
  words: msg('Words'),
  morphemes: msg('Morphemes'),
  tiers: msg('Other tiers'),
};

const LINK =
  'font-medium text-foreground underline decoration-dotted underline-offset-2 hover:decoration-solid disabled:no-underline';

/** A step's name: a button to it while it is there, else its name alone. */
const StepLink = ({ question, label, onGo, has, disabled }) =>
  has(question) ? (
    <button type="button" disabled={disabled} className={LINK} onClick={() => onGo(question)}>
      {label}
    </button>
  ) : (
    <span className="font-medium">{label}</span>
  );

// An answer that did not land, by its question.
const droppedName = (d) =>
  d.tier ??
  (d.kind ? t(STEP_LABEL[d.kind] ?? d.kind) : t('“{id}”, no question asked', { id: d.id }));

/**
 * What a turn set, composed from the answers applied: each part's name a
 * button to its step, then its tiers. Then the answers that did not land,
 * and what of its files is still open.
 */
const Account = ({ account, open, onGo, has, disabled }) => (
  <p className="text-xs text-muted-foreground">
    {account.parts.map((p) => {
      const names = p.names.length ? p.names.join(', ') : t('none');
      return (
        <span key={p.part} className="me-1.5 inline">
          <StepLink
            question={p.question}
            label={t(PART_LABEL[p.part])}
            onGo={onGo}
            has={has}
            disabled={disabled}
          />
          {': '}
          {p.more ? t('{names} and {n} more', { names, n: p.more }) : names}
          {'.'}
        </span>
      );
    })}
    {account.dropped.length > 0 && (
      <span className="me-1.5 inline">
        {t('Not applied: {list}.', { list: account.dropped.map(droppedName).join(', ') })}
      </span>
    )}
    {open?.length > 0 && (
      <span className="inline">
        {t('Still open:')}{' '}
        {open.map((o, k) => (
          <span key={o.phase}>
            {k > 0 && ', '}
            <StepLink
              question={o.question}
              label={t(STEP_LABEL[o.phase] ?? o.phase)}
              onGo={onGo}
              has={has}
              disabled={disabled}
            />
          </span>
        ))}
        {'.'}
      </span>
    )}
  </p>
);

/**
 * The chat with the assistant, a box of its own beside the steps: its
 * sentences, the person's replies, a line while a turn is out, the line of a
 * turn that failed, and the reply field. Nothing else: its answers are in
 * the steps. `has(question)` says whether a question is still there to go to.
 */
export const AssistantChat = ({ helper, onGo, has = () => true, filesText }) => {
  const [text, setText] = useState('');
  const end = useRef(null);
  const count = helper.messages.length;
  // The newest line in view, the box scrolling, never the page.
  useEffect(() => {
    const box = end.current?.parentElement;
    if (box) box.scrollTop = box.scrollHeight;
  }, [count, helper.working, helper.failed]);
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
        {/* Read out as messages come: the messages only, not the buttons. */}
        <div className="flex flex-col gap-2" aria-live="polite">
          {helper.messages.map((m, i) =>
            m.by === 'done' ? (
              <p key={i} className="text-xs text-muted-foreground">
                {t('Done: every file has had its turn. The steps are yours to check.')}
              </p>
            ) : m.by === 'person' ? (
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
                className="flex max-w-[92%] flex-col gap-1 rounded-xl border border-primary/20 bg-primary/5 px-3 py-2"
              >
                {m.files && (
                  <p className="text-xs font-medium text-muted-foreground">{filesText(m.files)}</p>
                )}
                {/* i18n-ignore: the model's words, whole, as they came */}
                {m.text && (
                  <p className="whitespace-pre-line text-sm" dir="auto">
                    {m.text}
                  </p>
                )}
                {m.account && (
                  <Account
                    account={m.account}
                    open={m.open}
                    onGo={onGo}
                    has={has}
                    disabled={helper.working}
                  />
                )}
              </div>
            ),
          )}
        </div>
        {helper.working && (
          <span className="flex items-center gap-2" aria-busy="true">
            <Loader2 aria-hidden className="h-4 w-4 animate-spin text-muted-foreground" />
            <span className="text-sm text-muted-foreground" role="status">
              {helper.reading
                ? t('Reading {file} ({i} of {n, plural, one {# layout} other {# layouts}})', {
                    file: helper.reading.file,
                    i: helper.reading.at,
                    n: helper.reading.of,
                  })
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
        {helper.failed && (
          <span className="flex flex-wrap items-center gap-2">
            <span className="text-sm text-muted-foreground" role="status">
              {t('The assistant gave no answer.')}
            </span>
            <Button type="button" variant="outline" size="sm" onClick={helper.retry}>
              <RefreshCw className="h-3.5 w-3.5" /> {t('Retry')}
            </Button>
          </span>
        )}
        <span ref={end} />
      </div>
      <div className="flex gap-2">
        <Input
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
