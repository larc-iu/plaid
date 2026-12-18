// The assistant beside the ELAN import's table. Each turn is one fill
// request (plaid-ui components/assistant/fill.js) about one set of files with
// the same tiers (import/elan/tableTurn.js), and its settings go on the table
// through the table's own `setRow`, marked as the assistant's until a person
// changes the row. Its sentence goes in a chat of its own, never in the
// table.
//
// On arrival at the table, one turn for each set of files that has not had
// one, in order. A reply runs one turn for every set, the person's words and
// the table as it stands in each. While a turn is out the table is frozen.
// A turn that fails or gives nothing says so in the chat and leaves the
// table as it was. Stop ends the run and keeps what it set.
//
// A turn may also list things in the files that look like they need
// cleaning. The latest list of each set is kept, and none once None is
// chosen. The finished import offers them to the project's assistant
// (ElanCleanup.jsx).

import { useEffect, useRef, useState } from 'react';
import { askFill, useFillAssistants } from '@ui/components/assistant/fill.js';
import { language } from '@ui/lib/i18n.js';
import { IGT_ASSISTANT } from '../assistant/adapter.js';
import { groupsOf } from '@/import/elan/table';
import {
  applyTurn,
  keepNoticed,
  noticedNow,
  personEntry,
  turnEntry,
  turnRequest,
} from '@/import/elan/tableTurn';

// The value of None in the choice of assistant.
export const NO_ASSISTANT = '';

/**
 * @param table  the table as it is now
 * @param setTable  puts a table in its place
 */
export function useTableAssistant({ client, projectId, table, setTable }) {
  const assistants = useFillAssistants(client, projectId, IGT_ASSISTANT.app);
  // The assistant chosen, null for the first one online, NO_ASSISTANT for none.
  // One chosen that has gone offline is none, never another in its place.
  const [chosen, setChosen] = useState(null);
  const service =
    chosen == null
      ? (assistants[0] ?? null)
      : (assistants.find((s) => s.serviceId === chosen) ?? null);
  // The chat, oldest first: {by: 'person', text}, {by: 'assistant', text,
  // set, dropped, files}, or {by: 'failed', files}: `set` what the turn set
  // (applyTurn's), `files` the set of files' names when there are several.
  const [messages, setMessages] = useState([]);
  // Whether a turn is out, and the files it reads ({files}).
  const [working, setWorking] = useState(false);
  const [reading, setReading] = useState(null);
  // What the turns noticed, by set of files, each turn adding.
  const [noticed, setNoticed] = useState({});
  // The sets of files that have had their turn, by id.
  const turned = useRef(new Set());
  const conversation = useRef([]);
  const out = useRef(null);
  const latest = useRef(table);
  latest.current = table;
  useEffect(() => () => out.current?.abort(), []);

  /**
   * One turn for each set of files `ids` names, in order. `replied`: the
   * turns answer the person's reply, and may change a row they set.
   */
  const run = async (ids, { replied = false } = {}) => {
    if (!service || !ids.length) return;
    out.current?.abort();
    const controller = new AbortController();
    out.current = controller;
    setWorking(true);
    try {
      for (const id of ids) {
        // The table as it stands: frozen while the run goes, so the last
        // turn's.
        const t = latest.current;
        const groups = groupsOf(t);
        const group = groups.findIndex((g) => g.id === id);
        if (group < 0) continue;
        const request = turnRequest(t, {
          group,
          conversation: conversation.current,
          language: language(),
          replied,
        });
        const files = groups.length > 1 ? request.files : null;
        setReading({ files: request.files });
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
          got = applyTurn(t, answer, request);
        } catch (e) {
          if (controller.signal.aborted) return;
          console.error('The assistant’s turn failed:', e);
        }
        turned.current.add(id);
        if (!got) {
          setMessages((m) => [...m, { by: 'failed', files }]);
          continue;
        }
        conversation.current = [...conversation.current, turnEntry(got)];
        setNoticed((byGroup) => keepNoticed(byGroup, got));
        latest.current = got.table;
        setTable(got.table);
        setMessages((m) => [
          ...m,
          {
            by: 'assistant',
            text: got.say,
            set: got.set,
            dropped: got.dropped,
            unknown: got.unknown,
            files,
          },
        ]);
      }
    } finally {
      if (out.current === controller) {
        out.current = null;
        setWorking(false);
        setReading(null);
      }
    }
  };

  const forget = () => {
    out.current?.abort();
    out.current = null;
    turned.current = new Set();
    conversation.current = [];
    setMessages([]);
    setNoticed({});
    setWorking(false);
    setReading(null);
  };

  return {
    assistants,
    service,
    choose: (id) => {
      setChosen(id);
      // None: the chat and what was noticed go, and an assistant chosen
      // again starts afresh.
      if (id === NO_ASSISTANT) forget();
    },
    /** What the turns noticed about the files the table has now. */
    noticed: Object.keys(noticed).length ? noticedNow(noticed, table) : [],
    messages,
    working,
    reading,
    /** A turn for every set of files of `t` that has not had one. */
    start: (t) => {
      latest.current = t;
      run(groupsOf(t).flatMap((g) => (turned.current.has(g.id) ? [] : [g.id])));
    },
    /** The person's words, and a turn for every set of files. */
    reply: (text) => {
      const said = String(text).trim();
      if (!said || working) return;
      conversation.current = [...conversation.current, personEntry({ reply: said })];
      setMessages((m) => [...m, { by: 'person', text: said }]);
      run(
        groupsOf(latest.current).map((g) => g.id),
        { replied: true },
      );
    },
    /** No more turns: the table keeps what was set. */
    stop: () => {
      out.current?.abort();
      out.current = null;
      setWorking(false);
      setReading(null);
    },
  };
}
