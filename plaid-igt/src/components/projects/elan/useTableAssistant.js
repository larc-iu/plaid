// The assistant beside the ELAN import's table. Each turn is one fill
// request (plaid-ui components/assistant/fill.js) about one structure, a set
// of files with the same tiers (import/elan/tableTurn.js), and its settings
// go on the table through the table's own `setRow`, marked as the
// assistant's until a person changes the row. What it set goes in a chat of
// its own, never in the table.
//
// On arrival at the table, the first read: one turn for each structure that
// has not had one, in order, while the page shows only a waiting view
// (`firstRead`). Stop there puts back the table of the fixed rules. A reply
// runs one turn for every structure, the person's words and the table as it
// stands in each, the table shown and frozen. Each run is ONE message in the
// chat, a part for each structure as its turn ends. A turn that fails or
// gives nothing leaves the table as it was, and its structure can be read
// again (Retry). Stop on a reply ends the run and keeps what it set.
//
// While a run goes, each of its structures has a line (`lines`): waiting,
// then what the service says of its call (sent, thinking or writing with a
// count of characters, asking again), then done with the number of tiers
// set, or no answer with the service's reason. Every number is the
// service's or the result's.
//
// A turn may also list things in the files that look like they need
// cleaning. The latest list of each structure is kept, and none once None
// is chosen. The finished import offers them to the project's assistant
// (ElanCleanup.jsx).

import { useEffect, useRef, useState } from 'react';
import { askFill, NoAnswer, useFillAssistants } from '@ui/components/assistant/fill.js';
import { language } from '@ui/lib/i18n.js';
import { IGT_ASSISTANT } from '../assistant/adapter.js';
import { groupsOf, unchosenOf } from '@/import/elan/table';
import {
  applyTurn,
  keepNoticed,
  noticedNow,
  personEntry,
  turnEntry,
  turnRequest,
} from '@/import/elan/tableTurn';

// The phases the service tells of its call (plaid-agent core/fill.py
// FillProgress), any other ignored.
const PHASES = new Set(['sent', 'thinking', 'writing', 'again']);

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
  // The chat, oldest first: {by: 'person', text}, {by: 'stopped'}, or
  // {by: 'assistant', turns}, one run's message, `turns` a part for each
  // structure read: {id, files, set, dropped, unknown, say, asks} for an
  // answer, {id, files, failed: true, why} for none (`why` the service's
  // code, or null).
  const [messages, setMessages] = useState([]);
  // Whether a turn is out, whether it is the first read, and the structure
  // it reads ({id, files, index, total}).
  const [working, setWorking] = useState(false);
  const [firstRead, setFirstRead] = useState(false);
  const [reading, setReading] = useState(null);
  // The run's structures, in order: {id, n, files, phase, chars, began,
  // ended, set, why}. `phase` is waiting, sent, thinking, writing, again,
  // done or failed, `began` and `ended` times in ms.
  const [lines, setLines] = useState([]);
  // The latest change of a line's phase, {id, n, phase}, for a screen reader:
  // never a count.
  const [change, setChange] = useState(null);
  const phases = useRef({});
  const mark = (id, n, patch) => {
    setLines((ls) => ls.map((l) => (l.id === id ? { ...l, ...patch } : l)));
    if (patch.phase && phases.current[id] !== patch.phase) {
      phases.current[id] = patch.phase;
      setChange({ id, n, phase: patch.phase });
    }
  };
  // What the turns noticed, by structure, each turn adding.
  const [noticed, setNoticed] = useState({});
  // The structures that have had their turn, by id.
  const turned = useRef(new Set());
  const conversation = useRef([]);
  const out = useRef(null);
  const nextRun = useRef(0);
  const unread = useRef(null);
  // All as it was before the first read, put back by its Stop: the table,
  // the conversation, what was noticed, the structures read and the chat.
  const before = useRef(null);
  const latest = useRef(table);
  latest.current = table;
  useEffect(() => () => out.current?.abort(), []);

  /**
   * One turn for each structure `ids` names, in order, the run one message.
   * `replied`: the turns answer the person's reply, and may change a row
   * they set. `first`: the first read.
   */
  const run = async (ids, { replied = false, first = false } = {}) => {
    if (!service || !ids.length) return;
    out.current?.abort();
    const controller = new AbortController();
    out.current = controller;
    setWorking(true);
    setFirstRead(first);
    if (first) {
      before.current = {
        table: latest.current,
        conversation: conversation.current,
        noticed,
        turned: new Set(turned.current),
        messages,
      };
    }
    const turns = [];
    // The rows the run's turns have set.
    const setKeys = new Set();
    // The structures not yet read, which a Stop names.
    unread.current = { ids: [...ids], replied, first };
    const startGroups = groupsOf(latest.current);
    const numberOf = (id) => startGroups.findIndex((g) => g.id === id) + 1;
    phases.current = {};
    setChange(null);
    setLines(
      ids.flatMap((id) => {
        const g = startGroups.find((x) => x.id === id);
        return g ? [{ id, n: numberOf(id), files: g.files, phase: 'waiting', chars: 0 }] : [];
      }),
    );
    // The run's message, in place as each turn ends, found by its own id:
    // the updater stays pure, as React may call it twice.
    const runId = (nextRun.current += 1);
    // A retry of a reply's structures is that reply's turn again.
    const show = () => {
      // With the rows each pattern still has not chosen, as the run left them.
      const open = unchosenOf(latest.current).map((g) => ({ n: g.index, rows: g.rows.length }));
      const message = { by: 'assistant', run: runId, replied, turns: [...turns], open };
      setMessages((m) =>
        m.some((x) => x.run === runId)
          ? m.map((x) => (x.run === runId ? message : x))
          : [...m, message],
      );
    };
    try {
      for (const [index, id] of ids.entries()) {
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
        setReading({ id, files: request.files, index, total: ids.length });
        const n = numberOf(id);
        setLines((ls) => ls.map((l) => (l.id === id ? { ...l, began: Date.now() } : l)));
        let got = null;
        let why = null;
        // Nothing the service says after its answer moves the line back.
        let settled = false;
        try {
          const answer = await askFill(
            client,
            projectId,
            service,
            { task: request.task, data: request.data, schema: request.schema },
            controller.signal,
            (p) => {
              if (!settled && !controller.signal.aborted && PHASES.has(p.phase)) {
                mark(id, n, { phase: p.phase, chars: p.chars });
              }
            },
          );
          settled = true;
          if (controller.signal.aborted) return;
          got = applyTurn(t, answer, request);
          // An answer with nothing in it, said as such.
          if (!got) why = 'empty';
        } catch (e) {
          settled = true;
          if (controller.signal.aborted) return;
          if (e instanceof NoAnswer) why = e.why;
          else console.error('The assistant’s turn failed:', e);
        }
        turned.current.add(id);
        unread.current = { ...unread.current, ids: unread.current.ids.filter((x) => x !== id) };
        if (!got) {
          mark(id, n, { phase: 'failed', why, ended: Date.now() });
          turns.push({ id, files: request.files, failed: true, why });
          show();
          continue;
        }
        conversation.current = [...conversation.current, turnEntry(got)];
        setNoticed((byGroup) => keepNoticed(byGroup, got));
        latest.current = got.table;
        setTable(got.table);
        mark(id, n, { phase: 'done', ended: Date.now() });
        // Each structure done counts the rows of its own that the run has set
        // so far, by any turn, as the chat says them.
        for (const x of got.set) setKeys.add(x.key);
        const rowsNow = new Map(groupsOf(got.table).map((g) => [g.id, new Set(g.rows)]));
        setLines((ls) =>
          ls.map((l) =>
            l.phase === 'done' || l.id === id
              ? { ...l, set: [...setKeys].filter((k) => rowsNow.get(l.id)?.has(k)).length }
              : l,
          ),
        );
        turns.push({
          id,
          files: request.files,
          say: got.say,
          asks: got.asks,
          set: got.set,
          dropped: got.dropped,
          unknown: got.unknown,
        });
        show();
      }
    } finally {
      if (out.current === controller) {
        out.current = null;
        setWorking(false);
        setFirstRead(false);
        setReading(null);
        setLines([]);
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
    setFirstRead(false);
    setReading(null);
    setLines([]);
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
    firstRead,
    reading,
    lines,
    change,
    /** The number of the structure `files` are of, counted from 1, or null. */
    structureOf: (files) => {
      const i = groupsOf(table).findIndex((g) => g.files.includes(files?.[0]));
      return i < 0 ? null : i + 1;
    },
    /** The numbers of the structures that have the row `key`, from 1. */
    structuresOf: (key) => groupsOf(table).flatMap((g, i) => (g.rows.includes(key) ? [i + 1] : [])),
    /** The number of the structure of id `id`, from 1, or null. */
    numberOf: (id) => {
      const i = groupsOf(table).findIndex((g) => g.id === id);
      return i < 0 ? null : i + 1;
    },
    /** A turn for every structure of `t` that has not had one. */
    start: (t) => {
      latest.current = t;
      run(
        groupsOf(t).flatMap((g) => (turned.current.has(g.id) ? [] : [g.id])),
        { first: true },
      );
    },
    /** The structures `ids` read again, as a turn answering the reply where `replied`. */
    retry: (ids, replied = false) => {
      if (!working) run(ids, { replied });
    },
    /** The person's words, and a turn for every structure. */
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
    /**
     * No more turns. A first read stopped puts back the table of the fixed
     * rules, and says so. Any other run keeps what it set.
     */
    stop: () => {
      out.current?.abort();
      out.current = null;
      if (firstRead && before.current) {
        const was = before.current;
        latest.current = was.table;
        setTable(was.table);
        conversation.current = was.conversation;
        turned.current = was.turned;
        setNoticed(was.noticed);
        setMessages([...was.messages, { by: 'stopped' }]);
      } else if (unread.current?.ids.length) {
        // Any other run keeps what it set, and says what it did not read.
        const { ids, replied } = unread.current;
        setMessages((m) => [...m, { by: 'stopped', ids, replied }]);
      }
      setWorking(false);
      setFirstRead(false);
      setReading(null);
      setLines([]);
    },
  };
}
