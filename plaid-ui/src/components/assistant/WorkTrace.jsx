import { useEffect, useId, useState } from 'react';
import { useFollowEnd } from './useFollowEnd.js';
import { Check, ChevronDown, ChevronRight, CircleX, Copy, Wrench } from 'lucide-react';
import { cn } from '../../lib/utils.js';
import { AssistantMarkdown } from './AssistantMarkdown.jsx';
import { useExport } from './exportContext.js';
import { callInput, callOf, foldReads, runLabel } from './rounds.js';
import { thinkingFor } from './roundClock.js';
import { msg, t } from '../../lib/i18n.js';

// What the assistant did for one turn, in the order it happened: the text it
// wrote between its tool calls, and each call, which opens to what it was
// asked (Input) and exactly what the tool returned to the model (Output),
// read from the turn's stored rounds (rounds.js). Drawn the same live, while
// the turn runs, and after, for an answer, a failure or a stop.
//
// `steps` are the turn's steps (plaid_agent/core/trace.py), `summary` the
// line it collapses to, `partial` text written after the last step (a turn
// that stopped or failed mid-sentence), `rounds` the conversation's round
// reader, `firstRound` the round holding the question as received. A step
// opens only when its round is stored: `live` steps say so with `stored`.
//
// Where the model's provider returned its reasoning, a closed Thinking row
// stands before the round's text: on the round's first step (`thought`),
// and for the reply (`replyRound`). Live, the reasoning of the call under
// way (`thinking`, its last 2,000 characters) shows open as it streams.
// While the model works on a round with no step and no text yet
// (`roundSince`, when the page saw the round begin), the trace's last row
// says so and for how long, where the round's steps will land.

const MUTED = 'text-xs text-muted-foreground';
// Lines are kept whole, as the tool wrote them (CoNLL-U columns, word
// lines): a long one scrolls sideways inside the block.
const PRE =
  'max-h-[min(18rem,40vh)] min-w-0 max-w-full overflow-auto whitespace-pre rounded bg-muted p-2 font-mono text-[11px] leading-4 text-foreground';

// Messages: each place that shows one calls t() on it.
const CUT_LINE = msg('Cut at 12,000 characters.');
const NOT_STORED = msg('Not stored.');
const GONE = msg('This conversation was deleted.');

// A disclosure: a button that says whether it is open and which region it
// opens, and the region under it.
const Disclosure = ({ label, title, className, open: startOpen = false, children }) => {
  const [open, setOpen] = useState(startOpen);
  const id = useId();
  return (
    <div>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen((o) => !o)}
        title={title}
        className={cn(
          'flex w-full items-start gap-1 rounded px-1 py-0.5 text-left hover:bg-muted hover:text-foreground',
          className,
        )}
      >
        {open ? (
          <ChevronDown className="mt-0.5 h-3 w-3 shrink-0" />
        ) : (
          <ChevronRight className="mt-0.5 h-3 w-3 shrink-0" />
        )}
        <span className="min-w-0 [overflow-wrap:anywhere]">{label}</span>
      </button>
      <div id={id} hidden={!open}>
        {open && children}
      </div>
    </div>
  );
};

// The same disclosure in the web page export, which runs no script.
const Details = ({ label, className, children }) => (
  <details>
    <summary
      className={cn(
        'flex cursor-pointer list-none items-start gap-1 rounded px-1 py-0.5',
        className,
      )}
    >
      <ChevronRight className="plaid-export-chevron mt-0.5 h-3 w-3 shrink-0" />
      <span className="min-w-0 [overflow-wrap:anywhere]">{label}</span>
    </summary>
    {children}
  </details>
);

export const CopyButton = ({ text }) => {
  const [done, setDone] = useState(false);
  useEffect(() => {
    if (!done) return undefined;
    const timer = setTimeout(() => setDone(false), 1500);
    return () => clearTimeout(timer);
  }, [done]);
  return (
    <button
      type="button"
      onClick={() =>
        navigator.clipboard?.writeText(text).then(
          () => setDone(true),
          () => {},
        )
      }
      className="flex items-center gap-1 rounded px-1 py-0.5 hover:bg-muted hover:text-foreground"
    >
      {done ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
      {t('Copy')}
    </button>
  );
};

// The characters that reorder the text around them (embeddings, overrides,
// isolates), each drawn as a visible mark: inside a block they would make it
// read otherwise than the model was sent it. Copy keeps them.
const FORMATTING = /[\u202A-\u202E\u2066-\u2069]/g;
const FORMATTING_NAMES = {
  '\u202A': 'LRE',
  '\u202B': 'RLE',
  '\u202C': 'PDF',
  '\u202D': 'LRO',
  '\u202E': 'RLO',
  '\u2066': 'LRI',
  '\u2067': 'RLI',
  '\u2068': 'FSI',
  '\u2069': 'PDI',
};

const markedFormatting = (text) => {
  const out = [];
  let at = 0;
  for (const m of String(text).matchAll(FORMATTING)) {
    if (m.index > at) out.push(text.slice(at, m.index));
    const name = FORMATTING_NAMES[m[0]];
    out.push(
      <span
        key={m.index}
        title={`U+${m[0].codePointAt(0).toString(16).toUpperCase()}`}
        className="rounded bg-background px-0.5 text-muted-foreground"
      >
        {`‹${name}›`}
      </span>,
    );
    at = m.index + 1;
  }
  if (!out.length) return text;
  if (at < text.length) out.push(text.slice(at));
  return out;
};

// Each line in its own direction, so a right-to-left line (an Arabic
// sentence a tool printed) reads as it should. A line is a block as wide as
// its text, starting at the left edge, so a long right-to-left line still
// scrolls sideways into view rather than running off to the left. The line
// keeps its newline, so the block's text is the text it was given.
const lineByLine = (text) => {
  const lines = String(text).split('\n');
  return lines.map((line, i) => (
    <span key={i} dir="auto" className="block min-h-4 w-max">
      {markedFormatting(i < lines.length - 1 ? `${line}\n` : line)}
    </span>
  ));
};

// A block of text as it was: monospace, scrollable, with Copy. A block
// that is the whole of its disclosure needs no heading of its own.
const Block = ({ heading, text, after, exported }) => (
  <div className="my-1 flex min-w-0 flex-col gap-0.5">
    <div className={cn('flex items-center gap-2', heading ? 'justify-between' : 'justify-end')}>
      {heading && <span className="font-medium">{heading}</span>}
      {!exported && <CopyButton text={text} />}
    </div>
    <pre className={PRE}>{lineByLine(text)}</pre>
    {after && <span>{after}</span>}
  </div>
);

const InputBlock = ({ call, exported }) => {
  const input = callInput(call.name, call.arguments);
  const lines = (input.lines || []).map(([k, v]) => `${k}: ${v}`).join('\n');
  if (input.raw !== undefined)
    return <Block heading={t('Input')} text={input.raw} exported={exported} />;
  const main = input.code ?? input.query;
  if (main !== undefined)
    return (
      <>
        <Block heading={t('Input')} text={main} exported={exported} />
        {lines && <pre className={PRE}>{lineByLine(lines)}</pre>}
      </>
    );
  return lines ? <Block heading={t('Input')} text={lines} exported={exported} /> : null;
};

// One call's input and output, once its round is read. A call that was a
// model call of its own keeps that model's reasoning (`thinking`) and text
// (`said`), drawn between the two as a round's are.
const CallDetail = ({ call, exported }) => (
  <div className="mb-1 ml-4 flex min-w-0 flex-col">
    <InputBlock call={call} exported={exported} />
    {call.thinking &&
      (exported ? (
        <Details label={t('Thinking')}>
          <ThinkingText text={call.thinking} />
        </Details>
      ) : (
        <Disclosure label={t('Thinking')}>
          <ThinkingText text={call.thinking} />
        </Disclosure>
      ))}
    {call.said && <Said text={call.said} />}
    <Block
      heading={t('Output')}
      text={call.result ?? ''}
      after={call.cut ? t(CUT_LINE) : null}
      exported={exported}
    />
  </div>
);

// Reads a round when it is opened. `pick` takes what to show from it.
const useRound = (rounds, id, gone) => {
  const [state, setState] = useState(() => {
    const had = id && rounds?.peek?.(id);
    return had ? { round: had } : { loading: !!id };
  });
  useEffect(() => {
    if (!id || !rounds || state.round) return undefined;
    let live = true;
    rounds.round(id).then(
      (round) => live && setState(round ? { round } : { missing: t(gone ? GONE : NOT_STORED) }),
      () => live && setState({ missing: t(NOT_STORED) }),
    );
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, rounds]);
  return state;
};

const RoundStatus = ({ state }) =>
  state.missing ? <p className="mb-1 ml-4">{state.missing}</p> : <p className="mb-1 ml-4">…</p>;

const StepDetail = ({ step, rounds, gone }) => {
  const state = useRound(rounds, step.round, gone);
  const call = callOf(state.round, step);
  if (!state.round) return <RoundStatus state={state} />;
  if (!call) return <p className="mb-1 ml-4">{t(NOT_STORED)}</p>;
  return <CallDetail call={call} />;
};

// Whether a step's round can be read: it names one, the service wrote it,
// and, while the turn runs, it is stored already.
const openable = (step, live) => !!step.round && !step.unstored && (!live || !!step.stored);

// A failed step is red, and marked so for a reader who cannot tell red.
const stepLabel = (step) =>
  step.failed ? (
    <>
      <CircleX
        className="mr-1 inline h-3 w-3 align-[-2px]"
        aria-label={t('Failed')}
        role="img"
        data-step-failed
      />
      {step.label}
    </>
  ) : (
    step.label
  );

const StepRow = ({ step, rounds, live, gone, exported }) => {
  const className = cn(step.failed && 'text-destructive');
  const label = stepLabel(step);
  if (exported) {
    const call = openable(step, false) ? callOf(rounds?.peek?.(step.round), step) : null;
    if (!call) return <div className={cn('px-1 py-0.5 pl-5', className)}>{label}</div>;
    return (
      <Details label={label} className={className}>
        <CallDetail call={call} exported />
      </Details>
    );
  }
  if (!rounds || !openable(step, live))
    return (
      <div
        className={cn('px-1 py-0.5 pl-5 [overflow-wrap:anywhere]', className)}
        title={step.unstored ? t(NOT_STORED) : undefined}
      >
        {label}
      </div>
    );
  return (
    <Disclosure label={label} className={className} title={step.name}>
      <StepDetail step={step} rounds={rounds} gone={gone} />
    </Disclosure>
  );
};

// The model's reasoning, as plain text. Live, it keeps its end in view as
// it grows, while the reader is at the end.
const ThinkingText = ({ text, follow = false }) => {
  const { ref, onScroll } = useFollowEnd([text], { enabled: follow });
  return (
    <div
      ref={ref}
      onScroll={onScroll}
      dir="auto"
      className="mb-1 ml-4 max-h-72 overflow-auto whitespace-pre-wrap break-words rounded border-l-2 border-muted py-0.5 pl-2 italic"
    >
      {text}
    </div>
  );
};

const ThinkingOf = ({ rounds, id, gone }) => {
  const state = useRound(rounds, id, gone);
  if (!state.round) return <RoundStatus state={state} />;
  return <ThinkingText text={state.round.thinking ?? ''} />;
};

// The reasoning of a stored round, read when it is opened. Live, a round not
// stored yet shows the row without opening.
const Thinking = ({ id, rounds, live, gone, exported, stored = true, unstored = false }) => {
  if (exported) {
    const text = rounds?.peek?.(id)?.thinking;
    if (!text) return null;
    return (
      <Details label={t('Thinking')}>
        <ThinkingText text={text} />
      </Details>
    );
  }
  if (!rounds || !id || unstored || (live && !stored))
    return (
      <div className="px-1 py-0.5 pl-5" title={unstored ? t(NOT_STORED) : undefined}>
        {t('Thinking')}
      </div>
    );
  return (
    <Disclosure label={t('Thinking')}>
      <ThinkingOf rounds={rounds} id={id} gone={gone} />
    </Disclosure>
  );
};

// "Thinking, 45 s" since `since` (ms), counted each second.
const useThinkingFor = (since) => {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (since == null) return undefined;
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [since]);
  return since == null ? null : thinkingFor(now - since);
};

// The reasoning of the model call under way, open while it streams, its
// label counting while the round runs.
const LiveThinking = ({ text, since }) => {
  const label = useThinkingFor(since);
  return (
    <Disclosure label={label ?? t('Thinking')} open>
      <ThinkingText text={text} follow />
    </Disclosure>
  );
};

// A round under way that streams no reasoning.
const RoundClock = ({ since }) => <div className="px-1 py-0.5 pl-5">{useThinkingFor(since)}</div>;

// The text the model wrote between calls, in muted type above the steps it
// preceded.
const Said = ({ text }) => (
  <div dir="auto" className="py-1 pl-1 text-muted-foreground [&_*]:text-muted-foreground">
    <AssistantMarkdown>{text}</AssistantMarkdown>
  </div>
);

// The question as the model received it, and the instructions it was given,
// each read when it is opened.
const Received = ({ rounds, id, gone }) => (
  <>
    <Disclosure label={t('Message as received')}>
      <Asked rounds={rounds} id={id} gone={gone} />
    </Disclosure>
    <Disclosure label={t('Instructions')}>
      <PromptOf rounds={rounds} id={id} gone={gone} />
    </Disclosure>
  </>
);

const Asked = ({ rounds, id, gone }) => {
  const state = useRound(rounds, id, gone);
  if (!state.round) return <RoundStatus state={state} />;
  return (
    <div className="mb-1 ml-4">
      <Block text={state.round.asked ?? ''} />
    </div>
  );
};

const PromptOf = ({ rounds, id, gone }) => {
  const state = useRound(rounds, id, gone);
  if (!state.round) return <RoundStatus state={state} />;
  if (!state.round.prompt) return <p className="mb-1 ml-4">{t(NOT_STORED)}</p>;
  return <Instructions rounds={rounds} hash={state.round.prompt} gone={gone} />;
};

const Instructions = ({ rounds, hash, gone }) => {
  const [state, setState] = useState(() => {
    const had = rounds?.peekPrompt?.(hash);
    return had ? { prompt: had } : {};
  });
  useEffect(() => {
    if (state.prompt) return undefined;
    let live = true;
    rounds.prompt(hash).then(
      (prompt) => live && setState(prompt ? { prompt } : { missing: t(gone ? GONE : NOT_STORED) }),
      () => live && setState({ missing: t(NOT_STORED) }),
    );
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hash, rounds]);
  if (!state.prompt) return <RoundStatus state={state} />;
  return (
    <div className="mb-1 ml-4 flex flex-col">
      <Block heading={t('System prompt')} text={state.prompt.system ?? ''} />
      <Block heading={t('Tools')} text={state.prompt.tools ?? ''} />
    </div>
  );
};

// The steps in order, with the text before each, runs of reads folded.
export const TraceSteps = ({
  steps,
  partial,
  thinking,
  roundSince = null,
  rounds,
  live = false,
  gone = false,
  firstRound,
  replyRound,
}) => {
  const exported = !!useExport();
  const rows = foldReads(steps);
  const thought = (s) =>
    s.thought && (
      <Thinking
        id={s.round}
        rounds={rounds}
        live={live}
        gone={gone}
        exported={exported}
        stored={!!s.stored}
        unstored={!!s.unstored}
      />
    );
  const row = (s) => (
    <li key={s.id}>
      {thought(s)}
      {s.said && <Said text={s.said} />}
      <StepRow step={s} rounds={rounds} live={live} gone={gone} exported={exported} />
    </li>
  );
  // The round holding the question as received opens once it is stored, and
  // never when the store refused it.
  const firstOpenable =
    firstRound &&
    !(steps || []).some((s) => s.round === firstRound && s.unstored) &&
    (!live || (steps || []).some((s) => s.round === firstRound && s.stored));
  return (
    <ol className="mt-1 flex flex-col gap-0.5 border-l pl-3">
      {rounds && firstOpenable && !exported && (
        <li>
          <Received rounds={rounds} id={firstRound} gone={gone} />
        </li>
      )}
      {rows.map((r, i) =>
        r.step ? (
          row(r.step)
        ) : (
          <li key={`run-${i}`}>
            {thought(r.run[0])}
            {r.run[0].said && <Said text={r.run[0].said} />}
            {exported ? (
              <Details label={runLabel(r.run)}>
                <ol className="ml-3 flex flex-col gap-0.5 border-l pl-3">
                  {r.run.map((s) => (
                    <li key={s.id}>
                      <StepRow step={s} rounds={rounds} exported />
                    </li>
                  ))}
                </ol>
              </Details>
            ) : (
              <Disclosure label={runLabel(r.run)}>
                <ol className="ml-3 flex flex-col gap-0.5 border-l pl-3">
                  {r.run.map((s) => (
                    <li key={s.id}>
                      <StepRow step={s} rounds={rounds} live={live} gone={gone} />
                    </li>
                  ))}
                </ol>
              </Disclosure>
            )}
          </li>
        ),
      )}
      {replyRound && (
        <li>
          <Thinking id={replyRound} rounds={rounds} gone={gone} exported={exported} />
        </li>
      )}
      {thinking && (
        <li>
          <LiveThinking text={thinking} since={roundSince} />
        </li>
      )}
      {live && !thinking && roundSince != null && (
        <li>
          <RoundClock since={roundSince} />
        </li>
      )}
      {partial && (
        <li>
          <Said text={partial} />
        </li>
      )}
    </ol>
  );
};

// The summary line, opening to the turn's work.
export const WorkTrace = ({
  steps,
  summary,
  partial,
  rounds,
  gone,
  firstRound,
  replyRound,
  open = false,
}) => {
  const exported = !!useExport();
  // A turn that landed in the tab that watched it is open there (`open`) until
  // the reader folds it. Read as it is drawn, so the chat that opens it can
  // keep its end in view.
  const [chosen, setChosen] = useState(null);
  const shown = chosen ?? open;
  const id = useId();
  const label = (
    <>
      <Wrench className="h-3 w-3 shrink-0" />
      {summary}
    </>
  );
  const body = (
    <TraceSteps
      steps={steps}
      partial={partial}
      rounds={rounds}
      gone={gone}
      firstRound={firstRound}
      replyRound={replyRound}
    />
  );
  if (exported)
    return (
      <details className={MUTED}>
        <summary className="flex w-fit cursor-pointer list-none items-center gap-1 rounded px-1 py-0.5">
          <ChevronRight className="plaid-export-chevron h-3 w-3" />
          {label}
        </summary>
        {body}
      </details>
    );
  return (
    <div className={MUTED}>
      <button
        type="button"
        aria-expanded={shown}
        aria-controls={id}
        onClick={() => setChosen(!shown)}
        className="flex items-center gap-1 rounded px-1 py-0.5 text-left hover:bg-muted hover:text-foreground"
      >
        {shown ? (
          <ChevronDown className="h-3 w-3 shrink-0" />
        ) : (
          <ChevronRight className="h-3 w-3 shrink-0" />
        )}
        {label}
      </button>
      <div id={id} hidden={!shown}>
        {shown && body}
      </div>
    </div>
  );
};
