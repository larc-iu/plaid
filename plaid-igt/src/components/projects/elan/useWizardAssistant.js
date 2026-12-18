// The assistant beside the ELAN wizard. Each turn is one fill request
// (plaid-ui components/assistant/fill.js): the page sends the open questions
// and the conversation so far (import/elan/wizardTurn.js) and puts the
// answers that fit on the wizard through the wizard's own `answer`. They show
// as the steps' chosen radios and rows, changeable like any answer, and the
// assistant's sentence goes in the chat beside the steps, never in them.
//
// A run is one turn per layout, in order, each layout once, whatever the
// answers: a question a turn leaves open stays open for the person, and the
// chat says so under that turn. A layout already answered still has its
// turn, its answers sent as standing. After Files, the run covers every layout
// that has not had a turn yet (files added later, a new batch), with no click
// between turns, while the steps stay as they are, frozen. A reply in the
// chat runs one turn for each layout with an open question, else for the
// layout of the step on screen, else (on Review, all answered) for every
// layout, its answers as the steps show them now (the person's own changes
// included) sent as standing. Stop ends the run and keeps what it applied.
// A turn that fails says so in the chat, with Retry, which goes on from that
// layout, and the steps are the person's again.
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

// The layouts of the wizard's questions, by short name, in order.
const layoutsOf = (w) => [
  ...new Set(questionsOf(w).flatMap((q) => (q.layout == null ? [] : [q.layout]))),
];

// The open questions of a layout, each step once: what a turn left open.
const stillOpen = (w, layout) => {
  const seen = new Set();
  return openQuestions(w)
    .filter((q) => q.layout === layout)
    .filter((q) => !seen.has(q.phase) && seen.add(q.phase))
    .map((q) => ({ phase: q.phase, question: q.id }));
};

/**
 * A layout's questions, their answers taken off and sent as standing: what a
 * reply's turn about it is about. `{base, proposed}`.
 */
function reopened(w, layout) {
  const mine = questionsOf(w).filter((q) => q.layout === layout);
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
  // The chat, oldest first: {by: 'person', text}, {by: 'done'} once a run is
  // through, or {by: 'assistant', text, account, open, files}: `account`
  // what the turn set (turnAccount, from the answers applied), `open` what
  // of its layout is still open, `files` the layout's when there are several.
  const [messages, setMessages] = useState([]);
  // Whether a turn is out, what it reads ({file, at, of}, the layout's
  // first file and its place in the run), and whether the last one failed.
  const [working, setWorking] = useState(false);
  const [reading, setReading] = useState(null);
  // The answers the assistant set, by question: a step marks a choice while
  // it is still the one the assistant set.
  const [machine, setMachine] = useState({});
  const [failed, setFailed] = useState(false);
  // What the turns noticed, by layout, each turn adding (keepNoticed).
  const [noticed, setNoticed] = useState({});
  // The layouts that have had their turn.
  const turned = useRef(new Set());
  const conversation = useRef([]);
  const out = useRef(null);
  // What Retry asks again: the layouts left of the run that failed, and its
  // reply.
  const left = useRef(null);
  const latest = useRef(wizard);
  latest.current = wizard;
  useEffect(() => () => out.current?.abort(), []);

  /** One turn for each of `layouts`, in order, from `w0`. */
  const run = async (w0, layouts, reply = null) => {
    if (!service || !layouts.length) return;
    out.current?.abort();
    const controller = new AbortController();
    out.current = controller;
    left.current = null;
    setWorking(true);
    setFailed(false);
    // The step on screen stays where it is while the answers land.
    const at = w0.at;
    let w = w0;
    let turns = 0;
    try {
      for (let i = 0; i < layouts.length; i += 1) {
        const layout = layouts[i];
        // A reply's turn, or one about a layout already answered (by the
        // person, or by an earlier layout's turn): its answers go as
        // standing, for the assistant to check.
        const answered = !openQuestions(w).some((q) => q.layout === layout);
        const { base, proposed } =
          reply != null || answered ? reopened(w, layout) : { base: w, proposed: [] };
        const mine = openQuestions(base).filter((q) => q.layout === layout);
        if (!mine.length) {
          turned.current.add(layout);
          continue;
        }
        const request = turnRequest(base, {
          conversation: conversation.current,
          language: language(),
          proposed,
          layout,
        });
        setReading({
          file: request.files?.[0] ?? mine[0].files?.[0] ?? '',
          at: i + 1,
          of: layouts.length,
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
          left.current = { layouts: layouts.slice(i), reply };
          return;
        }
        turns += 1;
        turned.current.add(layout);
        conversation.current = [...conversation.current, turnEntry(got)];
        setNoticed((byLayout) => keepNoticed(byLayout, got));
        w = { ...got.wizard, at };
        const several = (base.session.comparison?.groups?.length ?? 1) > 1;
        const message = {
          by: 'assistant',
          text: got.say,
          account: turnAccount(got.set, got.dropped),
          open: stillOpen(w, layout),
          files: several ? (got.files ?? mine[0].files ?? null) : null,
        };
        setMessages((m) => [...m, message]);
        setMachine((before) => ({
          ...before,
          ...Object.fromEntries(got.mine.map((x) => [x.question, x.answer])),
        }));
        setWizard(w);
      }
      if (turns) setMessages((m) => [...m, { by: 'done' }]);
    } finally {
      if (out.current === controller) {
        out.current = null;
        setWorking(false);
        setReading(null);
      }
    }
  };

  // The layouts a reply's turns are about.
  const replyLayouts = (w) => {
    const all = layoutsOf(w);
    const open = all.filter((l) => openQuestions(w).some((q) => q.layout === l));
    if (open.length) return open;
    const here = pageOf(w, w.at)?.layout;
    return here != null ? [here] : all;
  };

  const forget = () => {
    out.current?.abort();
    out.current = null;
    turned.current = new Set();
    conversation.current = [];
    left.current = null;
    setMessages([]);
    setMachine({});
    setNoticed({});
    setFailed(false);
    setWorking(false);
    setReading(null);
  };

  return {
    assistants,
    service,
    choose: (id) => {
      setChosen(id);
      // None: the chat, the marks and what was noticed go, and an assistant
      // chosen again starts afresh.
      if (id === NO_ASSISTANT) forget();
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
    /** Whether `w` has a layout that has not had its turn. */
    pending: (w) => !!service && layoutsOf(w).some((l) => !turned.current.has(l)),
    /** A turn for every layout of `w` that has not had one. */
    start: (w) =>
      run(
        w,
        layoutsOf(w).filter((l) => !turned.current.has(l)),
      ),
    /** The person's words, and the turns they call for. */
    reply: (text) => {
      const said = String(text).trim();
      if (!said || working) return;
      conversation.current = [...conversation.current, personEntry({ reply: said })];
      setMessages((m) => [...m, { by: 'person', text: said }]);
      run(latest.current, replyLayouts(latest.current), said);
    },
    /** The turns that failed, asked again from where they stopped. */
    retry: () => {
      const again = left.current;
      if (again) run(latest.current, again.layouts, again.reply);
    },
    /** No more turns: the steps keep what was applied. */
    stop: () => {
      out.current?.abort();
      out.current = null;
      setWorking(false);
      setReading(null);
    },
  };
}
