// The assistant beside the ELAN import's patterns. Each turn is one fill
// request (plaid-ui components/assistant/fill.js) for the whole batch
// (import/elan/tableTurn.js). Where its answer leaves tiers not chosen, or
// a pattern with no tier on Sentences whose words lie under a tier, it is
// asked once more, once, about exactly those tiers and the tiers of that
// pattern a person did not set,
// the request's data saying which patterns have none and the tiers their
// words lie under (settings.js patternsWithoutSentences). Nothing reads
// its words to decide this. The answers go on the settings
// once, when the turn ends, never on a tier a person set, and the chat
// entry is made from what was applied, so it never redraws and Stop leaves
// nothing unsaid (B-H3).
//
// Each time the person goes past the Files step (`past`) with an assistant
// there to ask, it starts afresh: the chat is emptied, `afresh` drops what
// it assigned before, and its first read runs again. With none there (None
// chosen, or the one chosen offline) the chat and its assignments stay, only
// those of tiers no file has now go, and an assistant found later reads in
// the chat. Going back to the Files step stops a turn out, as Stop does.
// With one there as the person goes on,
// the page shows only a waiting view with the turn's live state
// (`firstRead`, `line`). One found later, such as on a project made a moment
// ago, reads as an ordinary turn in the chat beside the screen. A reply
// runs one turn with the person's words, the patterns shown and frozen. A
// turn that fails, or whose answer is not as its schema says, leaves the
// settings as they were, with Retry. A request too big to send is not sent.
// While the import runs or after it, no turn starts.
// A turn may also list things in the files that look like they need
// cleaning, which the finished import offers to the project's assistant
// (ElanCleanup.jsx).

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { askFill, NoAnswer, useFillAssistants } from '@ui/components/assistant/fill.js';
import { useRememberedChoice } from '@ui/components/assistant/rememberedChoice.js';
import { language } from '@ui/lib/i18n.js';
import { IGT_ASSISTANT } from '../assistant/adapter.js';
import {
  defaultField,
  keyGroups,
  patternsWithoutSentences,
  speakerChoices,
  withPresets,
} from '@/import/elan/settings';
import {
  BY,
  applyTurn,
  keepNoticed,
  mergeTurns,
  personEntry,
  turnEntry,
  turnRequest,
} from '@/import/elan/tableTurn';

// The phases the service tells of its call (plaid-agent core/fill.py
// FillProgress), any other ignored.
const PHASES = new Set(['sent', 'thinking', 'writing', 'again']);

/** The value of None in the choice of assistant. */
export const NO_ASSISTANT = '';

/** Why a turn was not sent: its request is too big at its smallest (turnRequest). */
export const TOO_MANY = 'too-many-tiers';

/**
 * @param userId  the person, whose pick in the assistant's panel the menu starts on
 * @param state  `() => ({files, summary, settings, chosen, by, counts})`,
 *   the import as it stands
 * @param apply  puts `{chosen, by}` in place of the settings
 * @param options  `{fields, entryFields}` of the project
 * @param past  whether the person is past the Files step
 * @param afresh  `(asking) => void`, drops the settings of tiers no file has
 *   now, and the assistant's too where `asking`, as each going past the Files
 *   step starts afresh
 * @param idle  whether the import is not running nor done: a turn starts only
 *   then
 */
export function useElanAssistant({
  client,
  userId,
  projectId,
  state,
  apply,
  options,
  past,
  afresh,
  idle = true,
}) {
  const app = IGT_ASSISTANT.app;
  const { assistants: found, looking } = useFillAssistants(client, projectId, app);
  // The one the person picked in the assistant's panel, null for none, taken
  // once, so a pick made there during an import never changes who answers here.
  // No assistant is offered until it is known, so none reads the files in its
  // place.
  const [picked, setPicked] = useState(undefined);
  const several = found.length > 1;
  const { settling, kept } = useRememberedChoice(
    { client, userId, app, projectId },
    several && picked === undefined,
  );
  if (several && picked === undefined && !settling) setPicked(kept);
  const assistants = settling ? [] : found;
  const online = (id) => assistants.find((s) => s.serviceId === id) ?? null;
  // The assistant chosen here, null for the one picked in the panel or else the
  // first one online, NO_ASSISTANT for none. One chosen that has gone offline is
  // none, never another in its place.
  const [chosen, setChosen] = useState(null);
  const service = chosen == null ? (online(picked) ?? assistants[0] ?? null) : online(chosen);
  // The chat, oldest first, each entry plain data made once: {by: 'person',
  // text}, {by: 'assistant', say, sayAgain, asks, set, kept, noChoice,
  // unknown, left, lost, why, noSentences}, `sayAgain` the words of its
  // second request, `lost` where that request got no answer, `why` its reason, {by: 'failed', why, replied}, {by: 'stopped',
  // replied}. `left` counts the tiers still unassigned where the request
  // asking about them again failed. `noSentences` counts the files still
  // with no tier on Sentences after a turn that found some.
  const [messages, setMessages] = useState([]);
  const [working, setWorking] = useState(false);
  const [firstRead, setFirstRead] = useState(false);
  // The turn's live state: {phase, chars, began, again}.
  const [line, setLine] = useState(null);
  const [noticed, setNoticed] = useState([]);
  const conversation = useRef([]);
  const out = useRef(null);
  // Whether the turn out answers the person's reply, for Stop to keep.
  const replying = useRef(false);
  const read = useRef(false);
  // Whether an assistant was there as the person last went past the Files
  // step: its first read is the waiting view, else a turn in the chat.
  const there = useRef(false);
  useEffect(() => () => out.current?.abort(), []);

  const run = async ({ replied = false, first = false } = {}) => {
    if (!service || !idle) return;
    out.current?.abort();
    const controller = new AbortController();
    out.current = controller;
    replying.current = replied;
    setWorking(true);
    setFirstRead(first);
    setLine({ phase: 'waiting', chars: 0, began: Date.now(), again: false });
    const start = state();
    // The field of a tier given no name, the one a person gets (H-SETTINGS-3).
    const defaultFields = new Map(
      start.summary.map((n) => [n.key, defaultField(start.files, n.key)]),
    );
    const ask = async (s, again, noSentences = []) => {
      const settings = withPresets(start.files, s.chosen);
      // The counts only where they are of these settings, not of a build behind them.
      const counts = again || start.building ? null : start.counts;
      const request = turnRequest(start.summary, settings, s.by, counts, {
        ...options,
        conversation: conversation.current,
        language: language(),
        replied,
        again,
        noSentences,
        speakers: speakerChoices(start.files, settings),
        defaultFields,
        groups: keyGroups(start.files),
      });
      if (request.tooBig) throw new NoAnswer(TOO_MANY);
      let settled = false;
      const answer = await askFill(
        client,
        projectId,
        service,
        { task: request.task, data: request.data, schema: request.schema },
        controller.signal,
        (p) => {
          if (!settled && !controller.signal.aborted && PHASES.has(p.phase)) {
            setLine((l) => ({ ...l, phase: again ? 'again' : p.phase, chars: p.chars ?? 0 }));
          }
        },
      );
      settled = true;
      return { got: applyTurn(s, answer, request), settings };
    };
    // The tiers not chosen with the settings `chosen`.
    const unset = (chosen) => {
      const settings = withPresets(start.files, chosen);
      return start.summary.map((n) => n.key).filter((key) => !settings.has(key));
    };
    try {
      const first = await ask({ chosen: start.chosen, by: start.by }, null);
      if (controller.signal.aborted) return;
      if (!first.got) {
        setMessages((m) => [...m, { by: 'failed', why: 'unreadable', replied }]);
        return;
      }
      let got = first.got;
      // Once more for the tiers still not chosen, each of them alone.
      const left = unset(got.chosen);
      // The patterns with no tier on Sentences though their words lie under
      // a tier, never one with none to name, such as a file of one blank tier
      // (LOW-2), each with the tiers of it a person did not set, which the
      // assistant may still set.
      const missing = (chosen, by) =>
        patternsWithoutSentences(start.files, withPresets(start.files, chosen))
          .map((p) => ({ ...p, open: p.keys.filter((k) => by.get(k) !== BY.PERSON) }))
          .filter((p) => p.under.length && p.open.length);
      const without = missing(got.chosen, got.by);
      const asked = [...new Set([...left, ...without.flatMap((p) => p.open)])];
      // Whether the second request got no answer it could apply, and why.
      let lost = false;
      let why = null;
      if (asked.length) {
        setLine((l) => ({ ...l, phase: 'again', chars: 0, again: true }));
        try {
          const second = await ask(got, asked, without);
          if (controller.signal.aborted) return;
          if (second.got) got = mergeTurns(got, second.got);
          else {
            lost = true;
            why = 'unreadable';
          }
        } catch (e) {
          if (controller.signal.aborted) return;
          // The first answer stands, its second request lost: said in the chat.
          lost = true;
          // The model wrote to the person and set nothing: its words, whole
          // (H-ASSISTANT-3).
          if (e instanceof NoAnswer && e.said) got = { ...got, sayAgain: e.said };
          else if (e instanceof NoAnswer) why = e.why;
          else console.error('The assistant’s second request failed:', e);
        }
      }
      // Applied once, as the turn ends, and said from what was applied.
      apply({ chosen: got.chosen, by: got.by });
      conversation.current = [...conversation.current, turnEntry(got)];
      setNoticed((n) => keepNoticed(n, got.noticed));
      setMessages((m) => [
        ...m,
        {
          by: 'assistant',
          say: got.say,
          sayAgain: got.sayAgain ?? '',
          asks: got.asks,
          set: got.set,
          renamed: got.renamed,
          kept: got.kept,
          noChoice: got.noChoice,
          unknown: got.unknown,
          left: lost ? unset(got.chosen).length : 0,
          lost,
          why,
          noSentences: without.length
            ? patternsWithoutSentences(start.files, withPresets(start.files, got.chosen)).reduce(
                (n, p) => n + p.files.length,
                0,
              )
            : 0,
          replied,
        },
      ]);
    } catch (e) {
      if (controller.signal.aborted) return;
      // The model wrote to the person and set nothing: its words, whole,
      // under "No change" and the tiers still unassigned, with Retry where
      // there are any (RP42 F2: a plain "OK." read as all done).
      if (e instanceof NoAnswer && e.said) {
        conversation.current = [...conversation.current, turnEntry({ say: e.said, set: [] })];
        setMessages((m) => [
          ...m,
          {
            by: 'assistant',
            say: e.said,
            asks: true,
            set: [],
            kept: [],
            noChoice: [],
            left: unset(start.chosen).length,
            replied,
          },
        ]);
        return;
      }
      if (!(e instanceof NoAnswer)) console.error('The assistant’s turn failed:', e);
      setMessages((m) => [
        ...m,
        { by: 'failed', why: e instanceof NoAnswer ? e.why : null, replied },
      ]);
    } finally {
      if (out.current === controller) {
        out.current = null;
        setWorking(false);
        setFirstRead(false);
        setLine(null);
      }
    }
  };

  /** No more turns: nothing of the turn out is applied. */
  const stop = () => {
    if (!out.current) return;
    out.current.abort();
    out.current = null;
    setMessages((m) => [...m, { by: 'stopped', replied: replying.current }]);
    setWorking(false);
    setFirstRead(false);
    setLine(null);
  };

  const forget = () => {
    out.current?.abort();
    out.current = null;
    read.current = false;
    there.current = false;
    conversation.current = [];
    setMessages([]);
    setNoticed([]);
    setWorking(false);
    setFirstRead(false);
    setLine(null);
  };

  // Each going past the Files step starts afresh. With an assistant there
  // to ask, the chat and what was noticed go, the settings it made are
  // dropped (`afresh`), and the first read runs again. With none, only the
  // settings of tiers gone are dropped, and an assistant found later reads.
  // Then the first read, as soon as both hold: the person is past the Files
  // step and an assistant is there. None chosen is no service, so no read.
  // Before paint, so the screen never shows a frame of the table ahead of the
  // waiting view. Going back to the Files step stops a turn out, as Stop.
  const serviceId = service?.serviceId ?? null;
  const wasPast = useRef(false);
  const [round, setRound] = useState(0);
  useLayoutEffect(() => {
    const rose = past && !wasPast.current;
    const fell = !past && wasPast.current;
    wasPast.current = past;
    if (fell) {
      stop();
      return;
    }
    if (!rose) return;
    const asking = serviceId != null;
    if (asking) forget();
    else read.current = false;
    afresh?.(asking);
    // Only the person's going on decides the view: an assistant found later
    // reads in the chat.
    there.current = asking;
    setRound((r) => r + 1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [past]);
  useLayoutEffect(() => {
    if (!past || !round || serviceId == null || read.current || !idle) return;
    read.current = true;
    run({ first: there.current });
    // Not on `past` itself: the round it starts runs once its settings are
    // dropped.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [serviceId, round, idle]);

  return {
    assistants,
    looking,
    service,
    choose: (id) => {
      setChosen(id);
      // None: the chat and what was noticed go, and an assistant chosen
      // again starts afresh.
      if (id === NO_ASSISTANT) forget();
    },
    noticed,
    messages,
    working,
    firstRead,
    line,
    /** The last turn again, as a turn answering the reply where `replied`. */
    retry: (replied = false) => {
      if (!working) run({ replied });
    },
    /** Whether a turn may start: not while the import runs or after it. */
    idle,
    /** The person's words, and a turn. */
    reply: (text) => {
      const said = String(text).trim();
      if (!said || working) return;
      conversation.current = [...conversation.current, personEntry({ reply: said })];
      setMessages((m) => [...m, { by: 'person', text: said }]);
      run({ replied: true });
    },
    stop,
  };
}
