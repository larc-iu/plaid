// The assistant beside the ELAN wizard. Each turn is one fill request
// (plaid-ui components/assistant/fill.js): the page sends the open questions
// and the conversation so far (import/elan/wizardTurn.js) and puts the
// answers that fit on the wizard through the wizard's own `answer`. They show
// as the steps' chosen radios and rows, changeable like any answer, and the
// assistant's sentence goes in the chat beside the steps, never in them.
//
// After Files the turns run for each layout in order, one layout a turn,
// with no click between them, while the steps stay as they are, frozen. A
// reply in the chat runs one more turn over the layout of the step on
// screen, its answers as the steps show them now (the person's own changes
// included) sent as standing. Stop ends the turns and keeps what they
// applied. A turn that fails says so in the chat, with Retry, and the steps
// are the person's again.
//
// A turn may also list things in the files that look like they need cleaning.
// The latest list of each layout is kept, and none once None is chosen. The
// finished import offers them to the project's assistant (ElanCleanup.jsx).

import { useEffect, useRef, useState } from 'react';
import { askFill, useFillAssistants } from '@ui/components/assistant/fill.js';
import { language } from '@ui/lib/i18n.js';
import { IGT_ASSISTANT } from '../assistant/adapter.js';
import { pageOf, questionsOf } from '@/import/elan/wizard';
import {
  applyTurn,
  keepNoticed,
  noticedNow,
  openQuestions,
  personEntry,
  turnAccount,
  turnEntry,
  turnRequest,
} from '@/import/elan/wizardTurn';

// The value of None in the choice of assistant.
export const NO_ASSISTANT = '';

// The most turns one run takes: a layout a turn, and a turn that answers
// nothing new ends the run.
const MAX_TURNS = 50;

/**
 * The questions of the layout of the step on screen (else of the first
 * layout), their answers taken off and sent as standing: what a reply's turn
 * is about. `{base, proposed}`.
 */
function reopened(w) {
  const all = questionsOf(w);
  const group = pageOf(w, w.at)?.group ?? all.find((q) => q.group != null)?.group ?? null;
  const mine = all.filter((q) => q.group != null && q.group === group);
  const answers = { ...w.answers };
  for (const q of mine) delete answers[q.id];
  return {
    base: { ...w, answers },
    proposed: mine.map((q) => ({ question: q.id, answer: q.value })),
  };
}

/**
 * @param wizard  the wizard as it is now
 * @param setWizard  puts a wizard in its place
 */
export function useWizardAssistant({ client, projectId, wizard, setWizard }) {
  const assistants = useFillAssistants(client, projectId, IGT_ASSISTANT.app);
  // The assistant chosen, null for the first one online, NO_ASSISTANT for none.
  // One chosen that has gone offline is none, never another in its place.
  const [chosen, setChosen] = useState(null);
  const service =
    chosen == null
      ? (assistants[0] ?? null)
      : (assistants.find((s) => s.serviceId === chosen) ?? null);
  // The chat, oldest first: {by: 'person', text}, or {by: 'assistant', text,
  // account, files}, `account` what the turn set (turnAccount, from the
  // answers applied), `files` the layout's when there are several.
  const [messages, setMessages] = useState([]);
  // Whether a turn is out, what it reads ({file, at, of}, the layout's
  // first file and its place among the layouts asked about), and whether
  // the last one failed.
  const [working, setWorking] = useState(false);
  const [reading, setReading] = useState(null);
  // The answers the assistant set, by question: a step marks a choice while
  // it is still the one the assistant set.
  const [machine, setMachine] = useState({});
  const [failed, setFailed] = useState(false);
  // What the turns noticed, by layout, each turn adding (keepNoticed).
  const [noticed, setNoticed] = useState({});
  const conversation = useRef([]);
  const out = useRef(null);
  // What Retry asks again: the reply of the run that failed, or none.
  const last = useRef(null);
  const latest = useRef(wizard);
  latest.current = wizard;
  useEffect(() => () => out.current?.abort(), []);

  const run = async (w0, reply = null) => {
    if (!service) return;
    out.current?.abort();
    const controller = new AbortController();
    out.current = controller;
    last.current = reply;
    setWorking(true);
    setFailed(false);
    // The step on screen stays where it is while the answers land.
    const at = w0.at;
    let w = w0;
    // The layouts this run asks about, in order, for "2 of 3".
    const groupOf = (v) => openQuestions(v).find((q) => q.group != null)?.group ?? null;
    const groups =
      reply != null
        ? [groupOf(reopened(w0).base)]
        : [...new Set(openQuestions(w0).flatMap((q) => (q.group == null ? [] : [q.group])))];
    try {
      for (let i = 0; i < MAX_TURNS; i += 1) {
        const once = reply != null && i === 0;
        const { base, proposed } = once ? reopened(w) : { base: w, proposed: [] };
        const open = openQuestions(base).length;
        if (!open) break;
        const request = turnRequest(base, {
          conversation: conversation.current,
          language: language(),
          proposed,
        });
        const first = openQuestions(base).find((q) => q.files?.length);
        setReading({
          file: request.files?.[0] ?? first?.files?.[0] ?? base.session.files?.[0]?.fileName ?? '',
          at: Math.max(1, groups.indexOf(groupOf(base)) + 1),
          of: Math.max(1, groups.length),
        });
        let got = null;
        try {
          const answer = await askFill(
            client,
            projectId,
            service,
            { task: request.task, data: request.data, schema: request.schema },
            controller.signal,
          );
          if (controller.signal.aborted) return;
          got = applyTurn(base, answer, request);
        } catch (e) {
          if (controller.signal.aborted) return;
          console.error('The assistant’s turn failed:', e);
        }
        if (!got) {
          setFailed(true);
          break;
        }
        conversation.current = [...conversation.current, turnEntry(got)];
        setNoticed((byLayout) => keepNoticed(byLayout, got));
        const several = (base.session.comparison?.groups?.length ?? 1) > 1;
        setMessages((m) => [
          ...m,
          {
            by: 'assistant',
            text: got.say,
            account: turnAccount(got.set, got.dropped),
            files: several ? (got.files ?? null) : null,
          },
        ]);
        setMachine((mine) => ({
          ...mine,
          ...Object.fromEntries(got.mine.map((x) => [x.question, x.answer])),
        }));
        w = { ...got.wizard, at };
        setWizard(w);
        // One turn for a reply. Otherwise on to the next layout, unless this
        // turn answered nothing new.
        if (once || openQuestions(w).length >= open) break;
      }
    } finally {
      if (out.current === controller) {
        out.current = null;
        setWorking(false);
        setReading(null);
      }
    }
  };

  return {
    assistants,
    service,
    choose: (id) => {
      setChosen(id);
      if (id === NO_ASSISTANT) setNoticed({});
    },
    /** What the turns noticed about the files the wizard has now. */
    noticed: Object.keys(noticed).length ? noticedNow(noticed, wizard) : [],
    messages,
    working,
    reading,
    /**
     * Whether the answer to question `id` is the one the assistant set:
     * changed by the person, it is theirs.
     */
    setByAssistant: (id) =>
      id in machine &&
      id in wizard.answers &&
      JSON.stringify(wizard.answers[id]) === JSON.stringify(machine[id]),
    failed: failed && !working,
    /** The turns over every open question, from `w` (the wizard after Files). */
    start: (w) => run(w),
    /** The person's words, and one more turn over the step's layout. */
    reply: (text) => {
      const said = String(text).trim();
      if (!said || working) return;
      conversation.current = [...conversation.current, personEntry({ reply: said })];
      setMessages((m) => [...m, { by: 'person', text: said }]);
      run(latest.current, said);
    },
    /** The turn that failed, asked again. */
    retry: () => run(latest.current, last.current),
    /** No more turns: the steps keep what was applied. */
    stop: () => {
      out.current?.abort();
      out.current = null;
      setWorking(false);
      setReading(null);
    },
  };
}
