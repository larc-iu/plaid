// The assistant beside the ELAN import's table. Each turn is one fill
// request (plaid-ui components/assistant/fill.js) about one structure, a set
// of files with the same tiers (import/elan/tableTurn.js), and its settings
// go on the table through the table's own `setRow`, marked as the
// assistant's until a person changes the row. What it set goes in a chat of
// its own, never in the table.
//
// Turns run two at a time, never more, in the patterns' order. A turn whose
// answer leaves tiers of its pattern unset, or names a setting a tier's place
// does not take, asks once more for exactly those tiers, each with what its
// place takes now ("asking again" on its line). What is still unset stays not
// chosen. A model that writes and sets nothing has its words shown whole.
//
// On arrival at the table, the first read: one turn for each structure that
// has not had one, while the page shows only a waiting view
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
import { BECOMES, BY, groupsOf, NAMED, rowsOf, unchosenOf } from '@/import/elan/table';
import {
  applyTurn,
  clashesOf,
  keepNoticed,
  noticedNow,
  personEntry,
  turnEntry,
  turnRequest,
  undoClashes,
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
/**
 * What a chat entry reads of a table: the number of the structure `files`
 * are of, the row `key`, and the numbers of the structures that have it,
 * each counted from 1.
 */
const tableView = (table) => ({
  structureOf: (files) => {
    const i = groupsOf(table).findIndex((g) => g.files.includes(files?.[0]));
    return i < 0 ? null : i + 1;
  },
  rowOf: (key) => rowsOf(table).find((r) => r.key === key) ?? null,
  structuresOf: (key) => groupsOf(table).flatMap((g, i) => (g.rows.includes(key) ? [i + 1] : [])),
});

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
  const latest = useRef(table);
  latest.current = table;
  useEffect(() => () => out.current?.abort(), []);

  /**
   * One turn for each structure `ids` names, in order, the run one message.
   * `replied`: the turns answer the person's reply. A row the person set
   * stays as they set it on every turn. `first`: the first read.
   */
  const run = async (ids, { replied = false, first = false } = {}) => {
    if (!service || !ids.length) return;
    out.current?.abort();
    const controller = new AbortController();
    out.current = controller;
    setWorking(true);
    setFirstRead(first);
    const turns = [];
    // The rows the run's turns have set.
    const setKeys = new Set();
    // The structures not yet read, which a Stop names.
    unread.current = { ids: [...ids], replied, first };
    const startGroups = groupsOf(latest.current);
    // The table the run starts from: every row it changes is said (RP34 H1).
    const startTable = latest.current;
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
      // In the patterns' order, whichever ended first. Each setting as the
      // table holds it now: a later answer of another pattern, or the
      // person, may have changed the row since, and the chat says what is.
      const rowsNow = new Map(rowsOf(latest.current).map((r) => [r.key, r]));
      // A setting no longer on the table (a later answer took it away, or
      // its place no longer offers it) is said as not set (RP34 M1), unless
      // the person has set the row since.
      const ordered = [...turns]
        .sort((a, b) => numberOf(a.id) - numberOf(b.id))
        .map((x) => {
          if (!x.set) return x;
          const gone = [];
          const set = x.set.flatMap((y) => {
            const r = rowsNow.get(y.key);
            if (!r || r.by !== BY.ASSISTANT || r.becomes == null || r.lapsed) {
              if (r?.by !== BY.PERSON) gone.push(y.tier);
              return [];
            }
            return [{ ...y, becomes: r.becomes, name: r.name }];
          });
          const dropped = [...new Set([...(x.dropped ?? []), ...gone])];
          return { ...x, set, dropped };
        });
      // Every other row the run changed, in any pattern, said with the turn
      // of a pattern that has it (RP34 H1): one the assistant set, and one
      // moved with a setting into or out of Leave out. A person's are theirs.
      const listed = new Set(
        ordered.flatMap((x) => [...(x.set ?? []), ...(x.followed ?? [])].map((y) => y.key)),
      );
      const was = new Map(rowsOf(startTable).map((r) => [r.key, r]));
      const nowGroups = groupsOf(latest.current);
      for (const r of rowsOf(latest.current)) {
        const b = was.get(r.key);
        if (!b || listed.has(r.key) || r.becomes == null || r.by === BY.PERSON) continue;
        // name-ok: the field name the run gave, against the same row's before the run
        const renamed = NAMED.has(r.becomes) && r.name !== b.name;
        if (b.becomes === r.becomes && !renamed) continue;
        const moved = r.by == null;
        if (moved && r.becomes !== BECOMES.OUT && b.becomes !== BECOMES.OUT) continue;
        const y = { key: r.key, tier: r.label, becomes: r.becomes, name: r.name, from: b.becomes };
        const ids = new Set(nowGroups.filter((g) => g.rows.includes(r.key)).map((g) => g.id));
        const i = ordered.findIndex((x) => x.set && ids.has(x.id));
        const at = i >= 0 ? i : ordered.findIndex((x) => x.set);
        if (at < 0) continue;
        const x = ordered[at];
        ordered[at] =
          moved && i >= 0
            ? { ...x, followed: [...(x.followed ?? []), y] }
            : { ...x, set: [...x.set, y] };
      }
      // The table as this run left it, for the entry to read from for good.
      const at = tableView(latest.current);
      const message = { by: 'assistant', run: runId, replied, turns: ordered, open, at };
      setMessages((m) =>
        m.some((x) => x.run === runId)
          ? m.map((x) => (x.run === runId ? message : x))
          : [...m, message],
      );
    };
    // One pattern's turn: its request, and once more for the tiers its
    // answer left unset or could not set (`again`), each with the choices its
    // place takes now. What is still unset after that stays not chosen.
    const turnOf = async (id, index) => {
      const groups = groupsOf(latest.current);
      const group = groups.findIndex((g) => g.id === id);
      if (group < 0) return;
      const n = numberOf(id);
      // The table before this turn, for the rows its answers leave clashing.
      const before = latest.current;
      setReading({ id, files: groups[group].files, index, total: ids.length });
      setLines((ls) => ls.map((l) => (l.id === id ? { ...l, began: Date.now() } : l)));
      const ask = async (again) => {
        // The table as it stands, with any other pattern's answers so far.
        const request = turnRequest(latest.current, {
          group: groupsOf(latest.current).findIndex((g) => g.id === id),
          conversation: conversation.current,
          language: language(),
          replied,
          again,
        });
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
                mark(id, n, {
                  phase: again && p.phase !== 'again' ? 'again' : p.phase,
                  chars: p.chars,
                });
              }
            },
          );
          settled = true;
          if (controller.signal.aborted) return { aborted: true };
          // Put on the table as it is now: another pattern's turn may have
          // ended meanwhile.
          const got = applyTurn(latest.current, answer, request);
          if (!got) return { why: 'empty', request };
          // On the table at once, before any other pattern's answer is put
          // on it: no turn ever puts back a table older than another's.
          latest.current = got.table;
          setTable(got.table);
          return { got, request };
        } catch (e) {
          settled = true;
          if (controller.signal.aborted) return { aborted: true };
          // The model wrote to the person and set nothing: its words, whole.
          if (e instanceof NoAnswer && e.said) return { said: e.said, request };
          if (!(e instanceof NoAnswer)) console.error('The assistant’s turn failed:', e);
          return { why: e instanceof NoAnswer ? e.why : null, request };
        }
      };
      const first = await ask(null);
      if (first?.aborted || controller.signal.aborted) return;
      turned.current.add(id);
      // Read once its turn is over, its second request too: a Stop before
      // then names it as not read.
      const over = () => {
        unread.current = { ...unread.current, ids: unread.current.ids.filter((x) => x !== id) };
      };
      if (first.said) {
        over();
        mark(id, n, { phase: 'done', ended: Date.now(), set: 0 });
        conversation.current = [...conversation.current, turnEntry({ say: first.said, set: [] })];
        turns.push({
          id,
          files: first.request.files,
          say: first.said,
          said: true,
          asks: true,
          set: [],
          dropped: [],
          noChoice: [],
          kept: [],
          held: [],
          unknown: 0,
          textFromWords: [],
        });
        show();
        return;
      }
      if (!first.got) {
        over();
        mark(id, n, { phase: 'failed', why: first.why, ended: Date.now() });
        turns.push({ id, files: first.request.files, failed: true, why: first.why });
        show();
        return;
      }
      let got = first.got;
      // The tiers of this pattern still not chosen, and those it could not set.
      // Read on the table as it stands, other patterns' answers on it too.
      const now = latest.current;
      // As Import counts them: a tier waiting for the tier above it is not.
      const mine = new Set(unchosenOf(now).find((g) => g.id === id)?.rows ?? []);
      // Rows it set that Import would wait on (two tiers given one field),
      // asked about again with the reason.
      const clashes = clashesOf(now, got.set);
      const left = [
        ...new Set([
          ...rowsOf(now)
            .filter((r) => mine.has(r.key) && r.becomes == null)
            .map((r) => r.key),
          // A person's row is never refused, so never asked about again.
          ...got.refused.map((x) => x.key),
          ...clashes.map((x) => x.key),
        ]),
      ];
      let second = null;
      if (left.length) {
        mark(id, n, { phase: 'again', chars: 0 });
        second = await ask({ keys: left, refused: [...got.refused, ...clashes] });
        if (second?.aborted || controller.signal.aborted) return;
      }
      // The tiers either request set, or kept as the person set them.
      const setTiers = new Set([
        ...(second?.got ? [...got.set, ...second.got.set] : []).map((x) => x.tier),
        ...(second?.got ? [...got.kept, ...second.got.kept] : []),
      ]);
      const merged = second?.got
        ? {
            ...second.got,
            say: got.say,
            asks: got.asks || second.got.asks,
            set: [
              ...got.set.filter((x) => !second.got.set.some((y) => y.key === x.key)),
              ...second.got.set,
            ],
            // Not set by either request, each with its line (RP34 M1): a
            // tier the second answer leaves out is still one the first could
            // not set.
            dropped: [...new Set([...got.dropped, ...second.got.dropped])].filter(
              (tier) => !setTiers.has(tier),
            ),
            noChoice: [...(got.noChoice ?? []), ...(second.got.noChoice ?? [])].filter(
              (y, i, all) => !setTiers.has(y.tier) && all.findIndex((z) => z.key === y.key) === i,
            ),
            kept: [...new Set([...got.kept, ...second.got.kept])],
            held: [...(got.held ?? []), ...(second.got.held ?? [])],
            unknown: got.unknown + second.got.unknown,
            textFromWords: [...got.textFromWords, ...second.got.textFromWords],
            followed: [...(got.followed ?? []), ...(second.got.followed ?? [])],
            noticed: got.noticed,
          }
        : got;
      // Rows still clashing go back to how they were before the turn, not
      // chosen where nobody had set them, and count as to choose.
      const settled = undoClashes(latest.current, before, merged.set);
      if (settled.undone.length) {
        latest.current = settled.table;
        setTable(settled.table);
      }
      const undone = new Set(settled.undone);
      // The table as it stands, every answer of every pattern on it.
      got = {
        ...merged,
        set: merged.set.filter((x) => !undone.has(x.key)),
        table: latest.current,
      };
      conversation.current = [...conversation.current, turnEntry(got)];
      setNoticed((byGroup) => keepNoticed(byGroup, got));
      over();
      mark(id, n, { phase: 'done', ended: Date.now() });
      // Each pattern done counts the rows of its own that the run has set so
      // far, by any turn, as the chat says them.
      for (const k of undone) setKeys.delete(k);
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
        files: first.request.files,
        say: got.say,
        asks: got.asks,
        set: got.set,
        dropped: got.dropped,
        noChoice: got.noChoice ?? [],
        kept: got.kept,
        held: got.held ?? [],
        unknown: got.unknown,
        textFromWords: got.textFromWords,
        followed: got.followed ?? [],
      });
      show();
    };
    try {
      // Two patterns in flight at once, never more, in order.
      let next = 0;
      const worker = async () => {
        while (next < ids.length && !controller.signal.aborted) {
          const index = next;
          next += 1;
          await turnOf(ids[index], index);
        }
      };
      await Promise.all([worker(), worker()]);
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
    ...tableView(table),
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
     * No more turns. Every run, the first read too, keeps what its finished
     * turns set, and names the structures not read, with Retry.
     */
    stop: () => {
      out.current?.abort();
      out.current = null;
      if (unread.current?.ids.length) {
        const { ids, replied } = unread.current;
        // A structure not read gets its first read on Retry.
        for (const id of ids) turned.current.delete(id);
        setMessages((m) => [...m, { by: 'stopped', ids, replied }]);
      }
      setWorking(false);
      setFirstRead(false);
      setReading(null);
      setLines([]);
    },
  };
}
