// The assistant that leads the ELAN wizard. Each turn is one fill request
// (plaid-ui components/assistant/fill.js): the page sends the open questions
// and the conversation so far (import/elan/wizardTurn.js), puts the answers
// that fit on the wizard through the wizard's own `answer`, and shows the
// assistant's sentence and what its answers make, in a list and in the
// preview, before the person says Yes.
//
// A turn asks about one layout of the files at a time. Yes keeps its answers
// and asks for the next turn. No drops them and opens the first of those
// questions as a plain step. A reply sends the person's words with the
// answers proposed, which stand unless the next turn changes them. Choose
// myself keeps them and opens the plain steps.
// A turn that fails, or brings nothing that fits, says so in one line on the
// plain step of the next open question. Nothing is retried. Once no question
// is open the wizard goes to Review, which is the person's.
//
// A turn may also list things in the files that look like they need cleaning.
// The latest list of each layout is kept, through No and Choose myself, and
// none once None is chosen. The finished import offers them to the project's
// assistant (ElanCleanup.jsx).

import { useEffect, useRef, useState } from 'react';
import { askFill, useFillAssistants } from '@ui/components/assistant/fill.js';
import { language } from '@ui/lib/i18n.js';
import { IGT_ASSISTANT } from '../assistant/adapter.js';
import { goTo, REVIEW_STEP, stepsOf } from '@/import/elan/wizard';
import {
  applyTurn,
  earliest,
  furthest,
  keepNoticed,
  noticedNow,
  openQuestions,
  personEntry,
  turnEntry,
  turnRequest,
} from '@/import/elan/wizardTurn';

// The value of None in the choice of assistant.
export const NO_ASSISTANT = '';

/**
 * The turns of the assistant over the wizard.
 *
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
  // Whether the assistant leads: its turn is on screen in place of a step.
  const [leading, setLeading] = useState(false);
  // The turn on screen: {waiting, reply} while it is out, then {say,
  // applied, before, reply}, `before` the wizard without its answers.
  const [turn, setTurn] = useState(null);
  // The step a failed turn left the person on, where the line says so.
  const [failedAt, setFailedAt] = useState(null);
  const conversation = useRef([]);
  // What the turns noticed, the latest list of each layout (keepNoticed).
  const [noticed, setNoticed] = useState({});
  const out = useRef(null);
  useEffect(() => () => out.current?.abort(), []);
  // The failure line is for the step it left the person on, once.
  useEffect(() => {
    if (failedAt != null && wizard.at !== failedAt) setFailedAt(null);
  }, [wizard.at, failedAt]);

  // The plain steps from here, at `at` when given.
  const byHand = (w, at = null) => {
    out.current?.abort();
    out.current = null;
    setLeading(false);
    setTurn(null);
    setWizard(at && stepsOf(w).includes(at) ? goTo(w, at) : w);
  };

  const ask = async (w, reply = null, proposed = []) => {
    const open = openQuestions(w);
    if (!open.length || !service) {
      byHand(w, open[0]?.id ?? REVIEW_STEP);
      return;
    }
    out.current?.abort();
    const controller = new AbortController();
    out.current = controller;
    setLeading(true);
    setFailedAt(null);
    setTurn({ waiting: true, reply });
    // The preview while it is out: the answers so far, at least up to the
    // first open question.
    setWizard(goTo(w, furthest(w, [w.at, open[0].id])));
    const request = turnRequest(w, {
      conversation: conversation.current,
      language: language(),
      proposed,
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
      got = applyTurn(w, answer, request);
    } catch (e) {
      if (controller.signal.aborted) return;
      console.error('The assistant’s turn failed:', e);
    }
    out.current = null;
    if (!got) {
      setLeading(false);
      setTurn(null);
      setFailedAt(open[0].id);
      setWizard(goTo(w, open[0].id));
      return;
    }
    conversation.current = [...conversation.current, turnEntry(got)];
    setNoticed((byLayout) => keepNoticed(byLayout, got));
    setWizard(got.wizard);
    setTurn({
      say: got.say,
      applied: got.applied,
      proposed: got.proposed,
      files: got.files,
      before: w,
      reply,
    });
  };

  const say = (entry) => {
    conversation.current = [...conversation.current, entry];
  };
  // The earliest step, in the wizard's order, of a turn's answers and the
  // questions still open in `w`.
  const firstStep = (w, applied) =>
    earliest(w, [...(applied ?? []).map((a) => a.question), ...openQuestions(w).map((q) => q.id)]);

  return {
    assistants,
    service,
    choose: (id) => {
      setChosen(id);
      if (id === NO_ASSISTANT) setNoticed({});
    },
    /** What the turns noticed about the files the wizard has now. */
    noticed: Object.keys(noticed).length ? noticedNow(noticed, wizard) : [],
    leading,
    turn,
    failed: !leading && failedAt != null && failedAt === wizard.at,
    /** The first turn, or a turn asked from a plain step. */
    ask: () => ask(wizard),
    yes: () => {
      say(personEntry({ yes: true }));
      ask(wizard);
    },
    no: () => {
      say(personEntry({ no: true }));
      byHand(turn.before, firstStep(turn.before, turn.applied));
    },
    reply: (text) => {
      say(personEntry({ reply: text }));
      ask(turn.before, text.trim(), turn.proposed);
    },
    byHand: () => byHand(wizard, firstStep(wizard, turn?.applied)),
    stop: () => byHand(wizard, openQuestions(wizard)[0]?.id),
    /** A step of the strip, gone to by hand. */
    goTo: (id) => byHand(wizard, id),
  };
}
