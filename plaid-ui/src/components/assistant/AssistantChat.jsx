import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useFollowEnd } from './useFollowEnd.js';
import { replyLanded } from './replyLanded.js';
import { primeTurnSignals } from './turnSignal.js';
import { RotateCcw, X, Loader2, PanelRightClose } from 'lucide-react';
import { Link } from 'react-router-dom';
import { Button } from '../ui/button.jsx';
import { cn } from '../../lib/utils.js';
import { notifyError, notifyWarning } from '../../lib/notify.js';
import { humanizeError } from '../../lib/errors.js';
import { saveBlob } from '../../lib/download.js';
import { KeepMenu } from '../files/KeepMenu.jsx';
import { AssistantComposer } from './AssistantComposer.jsx';
import { draftRows } from './draftRows.js';
import { AssistantMarkdown } from './AssistantMarkdown.jsx';
import { answeredLast, hidesStopped, retryNote, stoppedIn } from './resume.js';
import { itemTime } from './itemTime.js';
import {
  atProjectCap,
  closedTurns,
  couldNotOpen,
  lastProjects,
  notServedThere,
  notThere,
  projectsToSend,
} from './projectReach.js';
import {
  MAX_FILES,
  blobOf,
  readAttachment,
  readStoredFile,
  refOf,
  refuse,
  textName,
  valueBudget,
} from './attachments.js';
import { assertAdapter } from './adapterContract.js';
import { AssistantMark } from './PlaidMarks.jsx';
import { DisclosureButton, DisclosureNotice } from './AssistantDisclosure.jsx';
import { latestUsage, totalSpend } from './usage.js';
import { UsageMeter } from './UsageMeter.jsx';
import { useNarrower } from './useNarrower.js';
import { RetryLine } from './RetryLine.jsx';
import { authService } from '../../services/auth.js';
import { t } from '../../lib/i18n.js';
import { turnContext } from './transcript.js';
import { useReadable, useRounds } from './rounds.js';
import { TraceSteps } from './WorkTrace.jsx';
import { roundSince as roundSinceOf } from './roundClock.js';
import { Turn } from './Turn.jsx';
import { formatElapsed } from '../../hooks/useRunProgress.js';
import { useAssistantChoice } from './useAssistantChoice.js';
import { useConversationList } from './useConversationList.js';
import { useResumeConversation } from './useResumeConversation.js';
import {
  DELETED,
  aboutOf,
  ask,
  attachJob,
  changesTheView,
  followable,
  jobFor,
  metaOf,
  newConversation,
  readConv,
  settleApplyToasts,
  planOperation,
  startApply,
  startTurn,
  stopJob,
  jobListeners,
  jobs,
  takeReturned,
  typed,
} from './jobs.js';
import { useHold } from './hold.js';

// A chat with whatever `assist` service(s) the operator runs (see
// ../../../../plaid-agent): the transcript, the composer, the plans it comes
// back with, and the work in flight for any of it.
//
// This is the half that is the same wherever the assistant appears. What the
// surface around it puts there -- a rail of past conversations, an export menu,
// a history popover, a way to hide it -- comes in as the four render props
// below, each handed the same bag of what the chat knows. AssistantTab and
// AssistantPanel are the two surfaces.
//
// The foot of it is AssistantComposer: the box a message is typed into, the `@`
// list over it, and everything said just above it. It owns the keyboard, this
// owns the message.
//
// The record is the conversation. It lives in the user's key/value store
// (client.userData) under `igt:assistant:<project>:...`: one small `meta`
// entry per conversation for the sidebar, with `pending` while work is under
// way, and one `conv` entry with the model-facing transcript (`messages`,
// tool calls and results included) and what the person sees (`display`).
// Conversations are private to the user and follow them across devices.
//
// Who writes it: the assistant service, and nothing else. This sends a
// request for everything the reader does (a message, a retry, an approval, a
// discard, a file, a rename, a delete, holding the conversation) and reads the
// record (jobs.js). The service appends the message, works, and writes the
// outcome back BEFORE reporting the request done. So the reply lands whether
// or not this page is still open; the request stream only carries progress,
// and its end is the cue to read the record again. A page that comes back to
// a pending conversation rejoins the request by id. One tab acts on a
// conversation at a time, and the others show it read-only with Continue here
// (hold.js).
//
// The assistant never writes during a turn; a turn that would change data
// comes back with a plan, shown as a list of concrete changes with Approve /
// Discard. Approving submits the plan's id back; the service applies it under
// the user's own account (it delegates, so Plaid mints the user a short-lived
// token per request) and settles the plan in the record.

export const AssistantChat = ({
  projectId,
  // What to call the project, on a message that reads it alone.
  projectName = null,
  client,
  userId,
  canWrite,
  contributor = false,
  adapter,
  // What the screen behind the chat is showing, exactly as it published it
  // (see subject.js). Null where the surface is about the project at large.
  // Its callbacks (onApplied, onFocusHere, mentions) travel with it.
  subject = null,
  // Which conversation is open, and how to open another. The tab keeps this in
  // the URL; the panel keeps it in state. A surface that tracks neither still
  // gets called: deleting the open conversation and following a link to one
  // that is gone both clear it.
  conversationId = null,
  onConversationId = () => {},
  // Come back to the project's most recent thread rather than opening new (see
  // useResumeConversation).
  resumeNewest = false,
  // Whether a plan that lands says so in a toast. The docked panel does not
  // need one: its plan card is on screen beside the document, where it turns
  // green and says "Applied" in place, under the reader's eyes.
  toastOnApply = true,
  // What the user pointed at in the editor, as {ref, label}. It rides on the
  // next message and then clears: nothing is attached that was not chosen.
  focus = null,
  onClearFocus,
  // A new conversation a screen asked for (subject.js `useStartConversation`),
  // as `{seq}` with `seq` new for each press, and how to let go of it once
  // taken. With `draft`, a first message put in the box for the reader to
  // send (the Assistant tab's `assistantDraftState`), never sent for them.
  fresh = null,
  onFreshTaken,
  // Put the chat away. Rendered as the last thing in the header, where the
  // surface that can be put away asks for it.
  onHide = null,
  // A narrow column: tighter padding, and no card border of its own because
  // the dock around it draws one.
  compact = false,
  // What this surface puts around the chat. Each is handed the same bag: the
  // open conversation and its sidebar entry, what a list of conversations
  // needs, which assistant answers, and how to start or send one.
  renderSidebar = null,
  // Who is answering, named the way this surface names it. It is the one render
  // prop the header calls only where an assistant is online, so the bag's
  // `service` is never null inside it.
  renderIdentity = null,
  renderActions = null,
  renderEmpty = null,
}) => {
  // Both surfaces come through here, so this is the one place the app's adapter
  // has to be whole. Development only, and at render rather than in an effect:
  // a missing member shows up as a blank or a crash further down, and the
  // sooner it is named the shorter the hunt.
  if (import.meta.env.DEV) assertAdapter(adapter);
  // Where the reader is, in the shape the SERVICE takes, and the one that
  // travels with each turn. A screen that is about the project at large
  // publishes no kind, and then a turn names no place. What the RECORD stores
  // as where the conversation began is derived from this once, in jobs.js.
  const subjectKind = subject?.kind || null;
  const subjectId = subject?.id || null;
  const subjectName = subjectKind ? subject?.name || null : null;
  const where = useMemo(
    () =>
      subjectKind && subjectId ? { kind: subjectKind, id: subjectId, name: subjectName } : null,
    [subjectKind, subjectId, subjectName],
  );
  // The listener below is mounted once, so it reaches the caller's latest
  // handler through a ref rather than re-subscribing on every render.
  const onApplied = subject?.onApplied;
  const onAppliedRef = useRef(onApplied);
  onAppliedRef.current = onApplied;

  // Which conversation is open. Everything below reaches it through the refs,
  // because the effects that decide it are mounted once (see the TDZ note in
  // subject.js: everything a hook here names has to be declared above it).
  const convId = conversationId;
  const setConvId = onConversationId;
  const convIdRef = useRef(convId);
  convIdRef.current = convId;
  const setConvIdRef = useRef(setConvId);
  setConvIdRef.current = setConvId;

  const [active, setActive] = useState(newConversation); // {id, messages, display, draft?}
  const [opening, setOpening] = useState(null); // id being fetched
  const activeRef = useRef(active);
  activeRef.current = active;
  // The latest open() request, so a stale read is ignored. Whatever else moves
  // it on also ends `opening`: the read under way no longer decides anything,
  // and the composer waits on `opening`.
  const openSeq = useRef(0);
  // This tab's id (hold.js), for the requests made from callbacks declared
  // above the hold itself.
  const tabRef = useRef(null);
  // Below this width the header's gauge drops its number (UsageMeter).
  const headerRef = useRef(null);
  const narrowHeader = useNarrower(headerRef, NARROW_HEADER);
  // A send storing its files: a second press in that moment is the same send,
  // not another one.
  const sendingRef = useRef(false);
  // Why the last thing asked of this conversation was not done, said above the
  // composer: work under way elsewhere, or the conversation deleted. Held with
  // its conversation, as {convId, text, gone}.
  const [notice, setNotice] = useState(null);

  const list = useConversationList({
    client,
    userId,
    app: adapter.app,
    projectId,
    onRemoved: (id) => {
      if (activeRef.current?.id !== id) return;
      openSeq.current++;
      setOpening(null);
      setActive(newConversation());
      setConvIdRef.current(null, { replace: true });
    },
  });
  const { store } = list;
  const activeMeta = list.rows.find((m) => m.id === active?.id) || null;
  const choice = useAssistantChoice({
    client,
    userId,
    projectId,
    app: adapter.app,
    meta: activeMeta,
  });
  const { service } = choice;
  // How many projects the answering assistant reads at once, home included. An
  // assistant that says nothing reads one, and then the conversation reads one.
  const maxProjects = service?.extras?.maxProjects || null;
  // The operator's own statement about this assistant, when they gave one.
  const disclosure = service?.extras?.disclosure?.trim() || null;

  // --- the job in flight for the shown conversation ----------------------
  // What was typed here and not sent, and its files, outlive this component:
  // the panel is unmounted when it is hidden, and the tab and the panel are
  // two of them. One message for each project, as there is one thread.
  const typedKey = `${userId}:${projectId}`;
  const [input, setInput] = useState(() => typed.get(typedKey)?.text ?? '');
  // A first message was handed over (`fresh.draft`): the box opens to show
  // it, its height set once, until a message is sent or another
  // conversation is opened or started. Null for the usual height.
  const [tall, setTall] = useState(null);
  // The files picked for the message being typed, each holding its own text
  // until the message is sent. Nothing of them is stored before that: a file
  // picked and then thought better of leaves nothing behind, and the parts are
  // written under the conversation the message actually joins.
  const [attachments, setAttachments] = useState(() => typed.get(typedKey)?.files ?? []);
  // Counted up when the files are let go of, so one still being read then is
  // not attached to whatever comes after.
  const filesSeq = useRef(0);
  const typedAt = useRef(typedKey);
  useEffect(() => {
    if (typedAt.current !== typedKey) {
      typedAt.current = typedKey;
      filesSeq.current++;
      const kept = typed.get(typedKey);
      setInput(kept?.text ?? '');
      setAttachments(kept?.files ?? []);
      return;
    }
    if (input || attachments.length) typed.set(typedKey, { text: input, files: attachments });
    else typed.delete(typedKey);
  }, [typedKey, input, attachments]);
  // The browser asks before a reload or a closed window takes it.
  const typing = !!input.trim() || attachments.length > 0;
  useEffect(() => {
    if (!typing) return undefined;
    const ask = (e) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', ask);
    return () => window.removeEventListener('beforeunload', ask);
  }, [typing]);
  const [attaching, setAttaching] = useState(null); // 'reading' or 'storing' one
  // The other projects the reader added to this conversation, held with the
  // conversation they were added to. Until the reader changes them, they are
  // whatever the conversation's last message carried, so opening a thread
  // brings its projects back and a new one starts with none.
  const [reachEdit, setReachEdit] = useState({ convId: null, projects: [] });
  // Each other project's name as the project list gives it now, read when a
  // conversation that reads some is opened. A chip shows it and the next
  // message carries it, while the messages already sent keep the names they
  // were sent with. A project that is gone keeps its chip under its last name,
  // and the reply then says it could not be opened.
  const [liveNames, setLiveNames] = useState(() => new Map());
  const edited = reachEdit.convId === active?.id;
  // Held to the cap of the assistant answering now, home included, so one
  // that reads fewer than the last one shows and sends only as many.
  const reach = (!maxProjects ? [] : edited ? reachEdit.projects : lastProjects(active?.display))
    .slice(0, Math.max(0, (maxProjects ?? 1) - 1))
    .map((p) => {
      const now = liveNames.get(p.id);
      return now && now !== p.name ? { ...p, name: now } : p;
    });
  const namesWanted = !!maxProjects && lastProjects(active?.display).length > 0;
  useEffect(() => {
    if (!namesWanted) return undefined;
    let alive = true;
    client.projects
      .list()
      .then((all) => {
        if (!alive) return;
        setLiveNames(
          new Map((all || []).filter((p) => p?.id && p.name).map((p) => [p.id, p.name])),
        );
      })
      .catch((e) => console.warn('[Assistant] could not read the project names', e));
    return () => {
      alive = false;
    };
  }, [client, active?.id, namesWanted]);
  const reachRef = useRef(reach);
  reachRef.current = reach;
  // The assistant answering now and how many projects it reads, for an
  // answer that arrives after the reader chose another one.
  const serviceIdRef = useRef(null);
  serviceIdRef.current = service?.serviceId ?? null;
  const serviceNameRef = useRef(null);
  serviceNameRef.current = service?.serviceName ?? null;
  const maxProjectsRef = useRef(maxProjects);
  maxProjectsRef.current = maxProjects;
  // Chips the reader added were checked against the assistant answering at
  // the time. When another one takes over in the same conversation (chosen in
  // a new thread, or standing in for one that went offline), each is checked
  // again against it, and one it does not run on is taken off and said so.
  const checkedWith = useRef({ convId: undefined, serviceId: null });
  const answeringId = service?.serviceId ?? null;
  useEffect(() => {
    const convId = active?.id;
    const was = checkedWith.current;
    if (!answeringId) return;
    checkedWith.current = { convId, serviceId: answeringId };
    if (was.convId !== convId || !was.serviceId || was.serviceId === answeringId) return;
    // Chips brought back from the record went with the conversation's own
    // assistant, and are checked by the service on every turn.
    if (!edited) return;
    const toCheck = reachRef.current;
    if (!toCheck.length) return;
    Promise.all(
      toCheck.map((p) =>
        client.messages
          .discoverServices(p.id)
          .then((found) => notThere(found, answeringId, serviceNameRef.current, p.name))
          .catch(() => notServedThere(serviceNameRef.current, p.name)),
      ),
    ).then((why) => {
      if (activeRef.current?.id !== convId || serviceIdRef.current !== answeringId) return;
      const gone = toCheck.filter((_p, k) => why[k]);
      if (!gone.length) return;
      for (const line of why) if (line) notifyError(line);
      const ids = new Set(gone.map((p) => p.id));
      setReachEdit((prev) => {
        const now =
          prev.convId === convId ? prev.projects : lastProjects(activeRef.current?.display);
        return { convId, projects: now.filter((p) => !ids.has(p.id)) };
      });
    });
    // `edited` is read as it stands when the assistant changes, not a reason
    // to check again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [answeringId, active?.id, client]);
  const [busy, setBusy] = useState(null); // null | 'turn' | 'apply'
  const [progress, setProgress] = useState('');
  const [liveTrace, setLiveTrace] = useState([]); // a turn's steps so far
  const [partial, setPartial] = useState(''); // the reply so far, while it is written
  const [liveThinking, setLiveThinking] = useState(''); // the end of the model's reasoning, as it streams
  // When the model call under way began, while the model works on it with no
  // step and no text yet (roundClock.js), else null.
  const [roundSince, setRoundSince] = useState(null);
  const [stopping, setStopping] = useState(false);
  // The turn the reader stopped by hand, as {convId}: the banner that follows
  // says so rather than reporting a failure that did not happen. What the
  // turn got through is on its stored item. Held WITH its conversation, see
  // `stoppedIn` in resume.js.
  const [stopped, setStopped] = useState(null);
  // How long the current turn has been going. A turn that sits on "Writing…"
  // for eleven minutes is indistinguishable from a dead one without this.
  const [elapsedMs, setElapsedMs] = useState(0);
  // When the job on screen was requested, so a turn rejoined after a reload
  // shows how long it has really been going.
  const [startedAt, setStartedAt] = useState(null);
  const inputRef = useRef(null);
  const sectionRef = useRef(null);
  // The listener below is mounted once, so the project it compares against
  // travels by ref.
  const projectIdRef = useRef(projectId);
  projectIdRef.current = projectId;
  // Bumped whenever a job in another project reports, so the count below is
  // recomputed. The jobs themselves live outside React.
  const [elsewhereTick, setElsewhereTick] = useState(0);

  // Half-second tick, the same cadence and format the service runs use.
  useEffect(() => {
    if (!busy) return undefined;
    const t0 = startedAt ?? Date.now();
    setElapsedMs(Math.max(0, Date.now() - t0));
    const id = setInterval(() => setElapsedMs(Math.max(0, Date.now() - t0)), 500);
    return () => clearInterval(id);
  }, [busy, startedAt]);

  // Reflect a job on screen. It does NOT clear the stop record: this runs on
  // every progress event, including the one `stopJob` fires the instant the
  // reader presses Stop, so clearing here wiped what had just been recorded.
  // A new piece of work clears it (see send and approve).
  const showJob = (j) => {
    setBusy(j.kind);
    setStartedAt(j.startedAt ?? null);
    setProgress(j.progress);
    setLiveTrace(j.trace || []);
    setPartial(j.partial || '');
    setLiveThinking(j.thinking || '');
    setRoundSince(roundSinceOf(j));
    setStopping(!!j.stopping);
  };
  const clearJob = () => {
    setBusy(null);
    setStartedAt(null);
    setProgress('');
    setLiveTrace([]);
    setPartial('');
    setLiveThinking('');
    setRoundSince(null);
    setStopping(false);
  };

  // Open a saved conversation. Work its record says is under way, with
  // nothing here following it, is rejoined: the record gets the outcome
  // either way, this shows it landing.
  const applyMeta = list.applyMeta;
  const forgetRow = list.forget;
  const open = useCallback(
    async (id) => {
      if (activeRef.current?.id === id) return;
      const seq = ++openSeq.current;
      setTall(null);
      const j = jobFor(id);
      if (j) {
        setOpening(null);
        setActive(j.done ? j.result.conv : j.conv);
        return;
      }
      setOpening(id);
      try {
        const { conv, meta } = await readConv(store, id);
        // A later click (or "+") won the race: its choice stands.
        if (seq !== openSeq.current) return;
        setActive(conv);
        // The record is newer than the list (a reply may have landed since).
        if (meta) applyMeta(meta);
        if (followable(meta?.pending) && !jobFor(id)) {
          attachJob({ store, conv, meta, docked: !toastOnApply, tab: tabRef.current });
        }
      } catch (e) {
        if (seq === openSeq.current) {
          notifyError(humanizeError(e, t('Failed to open that conversation.')));
          // A link to a conversation that is gone: back to a new one.
          if (convIdRef.current === id) setConvIdRef.current(null, { replace: true });
        }
      } finally {
        if (seq === openSeq.current) setOpening(null);
      }
    },
    [store, applyMeta, toastOnApply],
  );
  const openRef = useRef(open);
  openRef.current = open;

  // Opening one from a list, a shared link, and the browser's back button all
  // arrive here. Nothing open is a new conversation.
  useEffect(() => {
    if (convId) {
      if (convId !== activeRef.current?.id) openRef.current(convId);
      else {
        // Back to the one on screen: a read of another no longer decides.
        openSeq.current++;
        setOpening(null);
      }
    } else {
      // A read still under way is for a conversation the address no longer names.
      openSeq.current++;
      setOpening(null);
      if (activeRef.current && !activeRef.current.draft) setActive(newConversation());
    }
  }, [convId]);

  // The project a screen asked for a new conversation in: the newest thread is
  // not resumed over it (see the effect below `startNew`).
  const freshFor = useRef(null);
  // For as long as the panel is on that project: coming back to it later is
  // an ordinary return.
  useEffect(
    () => () => {
      freshFor.current = null;
    },
    [projectId],
  );
  useResumeConversation({
    keepNew: () => freshFor.current === projectIdRef.current,
    projectId,
    conversationId: convId,
    onConversationId: setConvId,
    reload: list.reload,
    resumeNewest,
    onNothingOpen: () => {
      if (activeRef.current && !activeRef.current.draft) setActive(newConversation());
    },
    openConversationId: () => {
      const a = activeRef.current;
      return a && !a.draft ? a.id : null;
    },
  });

  // A message the record never took was not sent. It comes back to the
  // composer, unless something new has been typed since, once its
  // conversation is on screen. So do the files it carried, stored already and
  // stored again on the next send.
  const putBack = () => {
    const back = activeRef.current && takeReturned(store, activeRef.current);
    if (!back) return;
    setInput((now) => now || back.text);
    if (back.files.length) setAttachments((now) => (now.length ? now : back.files));
    if (back.notice) setNotice(back.notice);
  };
  const putBackRef = useRef(putBack);
  putBackRef.current = putBack;
  useEffect(() => putBackRef.current(), [active?.id]);

  // Reflect jobs as they progress and finish, for whichever conversation is
  // shown; a finished job always refreshes the sidebar entry.
  useEffect(() => {
    const onJob = (j) => {
      // A job outlives the screen it was started from and the registry is
      // global, so once the panel stopped being unmounted on a navigation, a
      // job in ANOTHER project began arriving here while it runs. Its sidebar
      // row belongs to that project's list and its writes did not touch
      // anything on screen in this one. Counted, so the way back to it can be
      // offered, and otherwise left alone.
      if (j.projectId !== projectIdRef.current) {
        setElsewhereTick((n) => n + 1);
        return;
      }
      if (j.done && j.result.meta) applyMeta(j.result.meta);
      else if (j.done && j.outcome?.meta) applyMeta({ ...j.outcome.meta, projectId: j.projectId });
      // A conversation deleted elsewhere leaves the list.
      // So does the row of a first message that was never taken.
      if (j.done && (j.gone || j.result.conv.draft)) forgetRow(j.id);
      // A plan that landed changed the project, so whatever is showing it
      // (the document beside this panel) is now stale (see changesTheView).
      if (changesTheView(j) && !j.declined) onAppliedRef.current?.();
      if (activeRef.current?.id !== j.id) return;
      if (j.done) {
        activeRef.current = j.result.conv;
        setActive(j.result.conv);
        clearJob();
        // Turned down: why, above the composer. Anything else that settles
        // here ends what the line was about.
        if ((j.declined || j.gone) && j.why)
          setNotice({ convId: j.id, text: j.why, gone: !!j.gone });
        else if (!j.declined) setNotice((n) => (n?.gone ? n : null));
        putBackRef.current();
        // Back to the composer only from inside the panel: an answer or an
        // applied plan never takes the keys from the page, where the reader
        // may be typing or using the page's own keys (H13-1, REV-HFA-10).
        if (sectionRef.current?.contains(document.activeElement)) inputRef.current?.focus();
      } else {
        // The message went after what had landed meanwhile (`startTurn`).
        if (j.rebased && activeRef.current !== j.conv) {
          activeRef.current = j.conv;
          setActive(j.conv);
        }
        showJob(j);
      }
    };
    jobListeners.add(onJob);
    return () => jobListeners.delete(onJob);
  }, [applyMeta, forgetRow]);

  // Switching conversations: pick up a job in flight for the new one.
  useEffect(() => {
    const j = jobFor(active?.id);
    if (j && !j.done) showJob(j);
    else if (busy) clearJob();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active?.id]);

  // `keep`: what was typed, and the files attached to it, go with the reader
  // into the new conversation.
  const startNew = ({ keep = false } = {}) => {
    openSeq.current++;
    setOpening(null);
    // Already sitting in an untouched new conversation: nothing to start.
    if (!activeRef.current?.draft || activeRef.current.display.length) {
      setActive(newConversation());
      if (!keep) {
        filesSeq.current++;
        setInput('');
        setAttachments([]);
      }
      setTall(null);
    }
    if (convIdRef.current) setConvId(null);
    inputRef.current?.focus();
  };

  // A screen asked for a new conversation about itself (a job's page): one is
  // started, as the New conversation button starts one, and the request let
  // go. The panel may have just opened for it, and its first read of the list
  // would then resume the newest thread over this one, which `keepNew` stops.
  useEffect(() => {
    if (!fresh) return;
    freshFor.current = projectIdRef.current;
    startNew();
    if (typeof fresh.draft === 'string') {
      setInput(fresh.draft);
      setTall(draftRows(fresh.draft, compact));
    }
    onFreshTaken?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fresh]);

  // --- turns -----------------------------------------------------------------
  // Turns still running in another project. Navigating never stops one (the
  // record gets the outcome either way), and a reader who walked away from a
  // question should not have to remember which project they asked it in.
  const elsewhere = useMemo(() => {
    void elsewhereTick;
    return [...jobs.values()].filter((j) => !j.done && j.projectId && j.projectId !== projectId);
  }, [elsewhereTick, projectId]);

  // How full this thread is, from the newest reply that reported it.
  const usage = useMemo(() => latestUsage(active?.display), [active?.display]);
  const spend = useMemo(() => totalSpend(active?.display), [active?.display]);

  // How full the stored record is, as the service last wrote it on the entry
  // (`size`, the server's own count against its cap on one value).
  const sizeBytes = activeMeta?.size?.bytes;
  const sizeCap = activeMeta?.size?.cap;
  const record = useMemo(
    () => (sizeCap > 0 && sizeBytes > 0 ? { bytes: sizeBytes, cap: sizeCap } : null),
    [sizeBytes, sizeCap],
  );

  // The record changed underneath (another tab or device worked in it): read
  // again, unless a job here is about to read it anyway.
  const reread = useCallback(() => {
    const id = activeRef.current?.id;
    if (!id || activeRef.current?.draft || jobFor(id)) return;
    readConv(store, id)
      .then(({ conv, meta }) => {
        if (activeRef.current?.id !== id || jobFor(id)) return;
        activeRef.current = conv;
        setActive(conv);
        if (meta) applyMeta(meta);
      })
      .catch(() => {});
  }, [store, applyMeta]);
  const held = useHold({
    store,
    service,
    convId: active?.draft ? null : (active?.id ?? null),
    saved: !!active && !active.draft,
    meta: activeMeta,
    applyMeta,
    onChanged: reread,
    onGone: () => {
      const id = activeRef.current?.id;
      if (!id) return;
      forgetRow(id);
      setNotice({ convId: id, text: t(DELETED), gone: true });
    },
    docked: !toastOnApply,
  });
  const readOnly = held.readOnly;
  tabRef.current = held.tab;
  const continueHere = async () => {
    setNotice(null);
    const result = await held.continueHere();
    const id = activeRef.current?.id;
    const m = result?.meta;
    if (result?.kind === 'done' && id && followable(m?.pending) && !jobFor(id)) {
      try {
        const read = await readConv(store, id);
        if (activeRef.current?.id === id && followable(read.meta?.pending) && !jobFor(id)) {
          showJob(
            attachJob({
              store,
              conv: read.conv,
              meta: read.meta,
              docked: !toastOnApply,
              tab: tabRef.current,
            }),
          );
        }
      } catch {
        // The next check reads it.
      }
    }
  };

  // Not while a conversation is being opened: the message would go into the
  // new one on screen until the record arrives, not the one being opened.
  // Typing goes on while a file is read. Not while one is stored: that is a
  // message being sent, and the box is emptied once it is.
  const canType = !!service && !busy && attaching !== 'storing' && !readOnly && !opening;
  const canSend = canType && !attaching;

  // What clicking the notification of a turn that ended while the page was
  // hidden does besides focusing the window: shows its conversation, when
  // this panel is still on the project it belongs to.
  const revealOf = (j) => () => {
    if (projectIdRef.current === j.projectId) setConvIdRef.current(j.id);
  };
  const send = async (textOverride) => {
    const message = (textOverride ?? input).trim();
    if (!message || !canSend || sendingRef.current) return;
    sendingRef.current = true;
    // Sent from the panel (Enter, the Send button, an example): the
    // composer has the keys for the answer, where the button would drop
    // them to the page as it disables itself.
    inputRef.current?.focus();
    primeTurnSignals();
    thread.toEnd();
    try {
      await sendNow(message);
    } finally {
      sendingRef.current = false;
    }
  };
  const sendNow = async (message) => {
    setStopped(null);
    setNotice(null);
    // The chip is the reference the question is about, said the way the
    // assistant addresses one. It always goes first: whether the typed text
    // names it already cannot be told (s1 in "s12", an entry "a").
    const text = focus ? `${focus.ref}: ${message}` : message;
    const base = activeRef.current ?? newConversation();
    const tab = held.tab;
    const pending = attachments;
    if (pending.length) {
      // The files before the message: a file that cannot be stored stops the
      // send, and the composer is left exactly as it was, with the file still
      // on it, so pressing Enter again is the whole of the retry.
      setAttaching('storing');
      try {
        for (const f of pending) {
          const result = await ask(
            store,
            service,
            base.id,
            'attach',
            {
              file: { id: f.id, name: f.name, bytes: f.bytes, lines: f.lines, parts: f.parts },
            },
            { tab },
          );
          if (result?.kind === 'refused') {
            const m = metaOf(store, result);
            if (m) applyMeta(m);
            setNotice({ convId: base.id, text: result.message, gone: result.why === 'gone' });
            return;
          }
        }
      } catch (e) {
        notifyError(humanizeError(e, t('Failed to attach the file. Nothing was sent.')));
        return;
      } finally {
        setAttaching(null);
      }
      // The reader moved to another conversation while the file was being
      // stored. Its parts are under the conversation they were meant for, and
      // sending this message into a different thread would point it at them.
      if (activeRef.current?.id !== base.id) return;
    }
    // Let go of here too: with the panel hidden meanwhile, no effect does.
    typed.delete(typedKey);
    setInput('');
    setTall(null);
    setAttachments([]);
    onClearFocus?.();
    // The display item carries the place as data, for the chip on the message.
    // The model's copy is stamped by the service, which owns every word the
    // model reads, and only when the place has changed since the last turn.
    const sent = pending.map(refOf);
    // The other projects this message reads. The service reads them off the
    // last user message and nowhere else.
    const joined = projectsToSend(reach, projectId);
    const asked = {
      kind: 'user',
      text,
      createdAt: itemTime(),
      ...(where ? { where } : {}),
      ...(sent.length ? { files: sent } : {}),
      ...(joined.length ? { projects: joined } : {}),
    };
    // Shown at once, as the service will store it.
    const conv = {
      id: base.id,
      messages: [...base.messages, { role: 'user', content: text }],
      display: [...base.display, asked],
    };
    const prevMeta = list.rows.find((m) => m.id === conv.id);
    openSeq.current++; // sending settles which conversation is open
    activeRef.current = conv;
    setActive(conv);
    if (convIdRef.current !== conv.id) setConvId(conv.id, { replace: true });
    const j = startTurn({
      store,
      service,
      conv,
      where,
      text,
      files: sent,
      projects: joined,
      create: !!base.draft,
      tab,
    });
    j.unsentFiles = pending;
    j.reveal = revealOf(j);
    applyMeta(shownMeta(prevMeta, conv, projectId, service, where, tab, j));
    showJob(j);
  };

  // Files picked, dropped or pasted. They are READ here and stored nowhere:
  // the text is held with the message being typed until it is sent, so a file
  // added and then removed leaves nothing behind anywhere. Answers whether any
  // was attached.
  const addFiles = async (picked) => {
    const chosen = Array.from(picked || []);
    if (!chosen.length) return false;
    setAttaching('reading');
    const seq = filesSeq.current;
    try {
      const budget = await valueBudget(client);
      const read = [];
      for (const file of chosen) {
        if (attachments.length + read.length >= MAX_FILES) {
          notifyWarning(
            t(
              'A message carries at most {max, plural, one {# file} other {# files}}. {name} was left out.',
              { max: MAX_FILES, name: file.name },
            ),
          );
          break;
        }
        const no = refuse(file);
        if (no) {
          notifyError(no);
          continue;
        }
        // One at a time, in the order they were picked: the note the service
        // writes lists them in this order too. A file that cannot be read is
        // said so by name and the rest are still attached.
        try {
          read.push(await readAttachment(file, budget));
        } catch (e) {
          notifyError(humanizeError(e, t('Failed to read {name}.', { name: file.name })));
        }
      }
      if (!read.length || seq !== filesSeq.current) return false;
      setAttachments((prev) => [...prev, ...read]);
      return true;
    } catch (e) {
      notifyError(humanizeError(e, t('Failed to read that file.')));
      return false;
    } finally {
      setAttaching(null);
    }
  };

  // A chip's remove button goes with the chip, so the caret goes back to the
  // message box rather than falling to the page.
  const removeAttachment = (id) => {
    setAttachments((prev) => prev.filter((a) => a.id !== id));
    inputRef.current?.focus();
  };

  // A project joins only where the assistant answering this conversation runs
  // too. That is asked here, before the chip appears: a read, and no write, so
  // there is nothing to show before the answer. Answers true when it joined,
  // and otherwise the line that says why not, which the list shows.
  const addProject = async (p) => {
    const at = activeRef.current?.id;
    let found;
    try {
      found = await client.messages.discoverServices(p.id);
    } catch {
      return couldNotOpen([p]);
    }
    // Asked of the assistant answering NOW: the reader may have chosen
    // another one while this was being looked up.
    const why = notThere(found, serviceIdRef.current, serviceNameRef.current, p.name);
    if (why) return why;
    // The reader moved to another conversation while this was asked.
    if (activeRef.current?.id !== at) return false;
    setReachEdit((prev) => {
      const now = prev.convId === at ? prev.projects : lastProjects(activeRef.current?.display);
      if (now.some((q) => q.id === p.id) || atProjectCap(now, maxProjectsRef.current)) return prev;
      return { convId: at, projects: [...now, { id: p.id, name: p.name }] };
    });
    return true;
  };

  const removeProject = (id) => {
    setReachEdit({ convId: active?.id, projects: reach.filter((p) => p.id !== id) });
    inputRef.current?.focus();
  };

  // A file a reply made (the assistant's save_file), saved to the user's disk.
  const downloadFile = useCallback(
    async (file) => {
      const convId = active?.id;
      if (!convId) return;
      try {
        saveBlob(blobOf(file.name, await readStoredFile(store, convId, file)), file.name);
      } catch (e) {
        notifyError(humanizeError(e, t('Failed to download {name}.', { name: file.name })));
      }
    },
    [store, active?.id],
  );

  // What someone who may add files to the project can do with a file of the
  // conversation. It goes to the conversation's own project.
  const fileMenu = canWrite
    ? (file) => (
        <KeepMenu
          client={client}
          projectId={projectId}
          source={`${adapter.app}:conversation:${active.id}:${file.id}`}
          name={file.name}
          read={async () => ({
            blob: blobOf(file.name, await readStoredFile(store, active.id, file)),
            name: textName(file.name),
          })}
          onDownload={file.made ? () => downloadFile(file) : null}
        />
      )
    : null;

  // Send the user's last message again, whether the turn was lost (its
  // request went away with the server or the service), failed or was stopped.
  // The attempt stays in the conversation above the message sent again: the
  // service rewinds the record and asks it again.
  const retryTurn = () => {
    const conv = activeRef.current;
    if (!conv || conv.draft || !canSend) return;
    setStopped(null);
    setNotice(null);
    primeTurnSignals();
    const j = startTurn({ store, service, conv, retry: true, tab: held.tab });
    j.reveal = revealOf(j);
    showJob(j);
    // The Retry button goes with the line it stood on: the keyboard goes to
    // the composer, not to the page.
    inputRef.current?.focus();
  };

  // Stop a turn: the service is asked to stop, and does so between steps.
  // Only turns can be stopped: an apply's writes are already under way, and
  // abandoning one would hide what landed.
  const stopTurn = async () => {
    // A turn another tab asked is that tab's to stop.
    if (readOnly) return;
    // Remember that the silence after this was asked for. Without it the retry
    // banner below tells the user "No answer came back for this message", which
    // blames the model for the user's own click.
    const asked = { convId: activeRef.current?.id ?? null };
    setStopped(asked);
    const stopped = await stopJob(client, projectId, jobFor(asked.convId));
    if (stopped === false) setStopped((now) => (now === asked ? null : now));
  };

  const approve = (plan, { asHuman = false, asUnverified = false } = {}, proposer = null) => {
    const conv = activeRef.current;
    if (!conv || !canSend) return;
    setStopped(null);
    setNotice(null);
    showJob(
      startApply({
        store,
        service,
        conv,
        plan,
        asHuman,
        asUnverified,
        docked: !toastOnApply,
        tab: held.tab,
        // On a client of its own (tracked by the session, its retries shown
        // as the shared one's), so the write is an operation of its own.
        writeFirst:
          adapter.writeFirst && adapter.writesFirst?.(plan)
            ? () =>
                adapter.writeFirst({
                  client: authService.clientApart(client),
                  projectId,
                  plan,
                  operation: planOperation(conv.id, plan, proposer || service.serviceId),
                  approval: {
                    client,
                    userId,
                    serviceId: proposer || service.serviceId,
                  },
                })
            : null,
      }),
    );
  };

  // Shown at once, then asked of the service, which settles the plan in the
  // record, or turns it down (an approval of it under way, a plan that may be
  // partly written, the conversation deleted), and the record is shown as it
  // is.
  const discard = async (index) => {
    const conv = activeRef.current;
    const item = conv?.display[index];
    const planId = item?.plan?.id;
    if (!conv || !planId || !service || readOnly) return;
    const shown = shownDiscarded(conv, index);
    if (shown) {
      activeRef.current = shown;
      setActive(shown);
    }
    setNotice(null);
    // The buttons go with the decision: the keyboard goes to the composer,
    // where the next step is, not to the page.
    inputRef.current?.focus();
    // `undecided`: the plan was not discarded, so when the record cannot be
    // read either, the card goes back to what it was.
    const back = async (undecided = false) => {
      try {
        const read = await readConv(store, conv.id);
        if (activeRef.current?.id !== conv.id) return;
        activeRef.current = read.conv;
        setActive(read.conv);
        if (read.meta) applyMeta(read.meta);
      } catch (e) {
        if (e?.status === 404 && activeRef.current?.id === conv.id) {
          forgetRow(conv.id);
          activeRef.current = conv;
          setActive(conv);
          setNotice({ convId: conv.id, text: t(DELETED), gone: true });
        } else if (undecided && shown && activeRef.current === shown) {
          activeRef.current = conv;
          setActive(conv);
        }
      }
    };
    let result;
    try {
      result = await ask(store, service, conv.id, 'discard', { planId }, { tab: held.tab });
    } catch (e) {
      notifyError(humanizeError(e, t('Failed to discard the plan.')), t('Not discarded'));
      await back(true);
      return;
    }
    const m = metaOf(store, result);
    if (m) applyMeta(m);
    if (result?.kind === 'refused') {
      if (result.why === 'decided') {
        notifyWarning(result.message, t('Not discarded'));
      } else {
        setNotice({ convId: conv.id, text: result.message, gone: result.why === 'gone' });
      }
    }
    await back(result?.kind === 'refused');
  };

  // How a job card ended, once the page started its job (or core refused it,
  // or the user discarded the card): shown at once, then asked of the
  // service, which records it and tells the model, and the record is shown
  // as it is.
  // `convId` and `card` are those the button was drawn for: the card asks core
  // first, and the reader may have opened another conversation by the time it
  // answers.
  const settleJob = async (
    convId,
    card,
    { outcome, brief = null, reason = null, activeJob = null },
  ) => {
    if (!service || readOnly) return;
    const conv = activeRef.current;
    const index = conv?.id === convId ? conv.display.findIndex((d) => d.job?.id === card.id) : -1;
    if (index >= 0) {
      const shown = shownJobEnded(conv, index, { outcome, brief, reason, activeJob });
      activeRef.current = shown;
      setActive(shown);
      setNotice(null);
    }
    let result;
    try {
      result = await ask(
        store,
        service,
        convId,
        'job',
        { cardId: card.id, outcome, reason, activeJob },
        { tab: held.tab },
      );
    } catch (e) {
      notifyError(humanizeError(e, t('Failed to record the job card.')), t('Not recorded'));
      result = null;
    }
    const m = metaOf(store, result);
    if (m) applyMeta(m);
    if (result?.kind === 'refused') notifyWarning(result.message, t('Not recorded'));
    try {
      const read = await readConv(store, convId);
      if (activeRef.current?.id !== convId) return;
      activeRef.current = read.conv;
      setActive(read.conv);
      if (read.meta) applyMeta(read.meta);
    } catch {
      // The card stays as shown: the next read of the conversation says.
    }
  };

  const display = active?.display || [];
  // A plan's card that now says how its approval ended closes the error
  // toast that approval raised.
  useEffect(() => {
    settleApplyToasts(active?.display);
  }, [active?.display]);
  // A reply that lands is said once to a screen reader, from a region that is
  // always there. Opening a conversation says nothing: only a turn this panel
  // was waiting on.
  const [landed, setLanded] = useState('');
  const turnSeen = useRef({ busy: null, id: null, length: 0 });
  useEffect(() => {
    const id = active?.id ?? null;
    const items = active?.display || [];
    if (busy) setLanded('');
    else if (replyLanded(turnSeen.current, { busy, id, display: items }))
      setLanded(t('Reply ready'));
    turnSeen.current = { busy, id, length: items.length };
  }, [busy, active?.id, active?.display]);
  // The turn that landed while this tab watched it keeps its work open here,
  // by `${conversation}:${created_at}` of its item.
  const [openTraces, setOpenTraces] = useState(() => new Set());
  const watched = useRef(null);
  useEffect(() => {
    const id = active?.id ?? null;
    const items = active?.display || [];
    if (busy === 'turn') {
      if (watched.current?.id !== id) watched.current = { id, length: items.length };
      return;
    }
    const w = watched.current;
    if (busy || !w) return;
    if (w.id !== id) {
      watched.current = null;
      return;
    }
    if (items.length <= w.length) return;
    watched.current = null;
    const last = items.at(-1);
    if (last && last.kind !== 'user')
      setOpenTraces((was) => new Set(was).add(`${id}:${last.createdAt}`));
  }, [busy, active?.id, active?.display]);
  // What a step opens to: the conversation's stored rounds.
  const rounds = useRounds(store?.client, store?.userId, store?.app, projectId, active?.id);
  // A turn that read a project the reader cannot open now shows its step
  // labels only (`closedTurns`), as the web page export does.
  const readable = useReadable(client, active?.display);
  const closedAt = useMemo(
    () => closedTurns(active?.display, (id) => !id || id === projectId || !!readable?.has(id)),
    [active?.display, projectId, readable],
  );
  // A list of conversations puts an unsent one at the top, so a new
  // conversation is a real place to be rather than a blank screen. It belongs
  // to the project on screen, like every other row: nothing in a list of
  // conversations is from nowhere.
  const rows = active?.draft
    ? [{ id: active.id, projectId, title: t('New conversation'), draft: true }, ...list.rows]
    : list.rows;
  // What either surface needs to draw that list: the rail in the tab, the
  // header's popover in the panel.
  const listProps = {
    rows,
    activeId: active?.id,
    projectId,
    projectNames: list.projectNames,
    opening,
    loading: list.loading,
    hrefFor: (m) => adapter.convHref(m.projectId, m.id),
    onDelete: (m) => list.remove(m, { tab: held.tab }),
    onRename: service ? (m, title) => list.rename(m, title, { tab: held.tab }) : null,
  };
  // What the composer invites while a plan waits: a decision. Not on a plan a
  // later reply's job card stands after: the conversation moved on to the job
  // (RP-2).
  const lastCard = display.findLastIndex((d) => d.job);
  const pendingPlan = display.some((d, i) => d.plan && d.status === null && i > lastCard);
  // Nothing is running for this conversation, so anything left mid-flight in
  // it was lost rather than in progress.
  const idle = !busy && !jobFor(active?.id);
  const lastKind = display.at(-1)?.kind;
  // An answer that came back but could not be saved is no failed turn: the
  // line under it says so, and the turn is not offered again there.
  // Nor is a question with an answer after it.
  // Nor is anything in a conversation deleted elsewhere.
  const canRetryTurn =
    idle &&
    !answeredLast(display) &&
    !(notice?.gone && notice.convId === active?.id) &&
    (lastKind === 'user' || (lastKind === 'error' && !display.at(-1).unsaved));
  // Nothing follows a discarded plan until the reader writes: the assistant is
  // not asked anything by it, which the line under the card says, since the
  // card alone reads as a reply still to come.
  const lastItem = display.at(-1);
  const discardedLast =
    idle && !!lastItem?.plan && (lastItem.status === 'discarded' || !!lastItem.dismissed);
  // The thread keeps to its newest text only while the reader is at the end
  // of it, and scrolls only itself, never the page. Everything Plaid itself
  // draws at the end is named here, or its last lines (a plan's buttons) stay
  // below the box. What the reader folds open is not: it stays where they
  // opened it.
  const thread = useFollowEnd([
    active?.display.length,
    busy,
    progress,
    partial,
    liveTrace,
    liveThinking,
    roundSince,
    openTraces,
    discardedLast,
    readOnly,
  ]);
  useLayoutEffect(() => {
    thread.toEnd();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active?.id]);
  const noticeHere = notice && notice.convId === active?.id ? notice : null;
  const stoppedHere = stoppedIn(stopped, active?.id);
  const applyingPlanId = busy === 'apply' ? jobFor(active?.id)?.planId || null : null;
  // The newest plan, when it was refused as out of date and a turn runs now:
  // the new plan asked for in its place is being made.
  const lastPlanAt = display.findLastIndex((d) => d.plan);
  const replanningAt =
    busy === 'turn' && lastPlanAt >= 0 && display[lastPlanAt].replanned ? lastPlanAt : -1;
  // The plan the record says is being applied, with nothing here following
  // it: another tab's approval, or one whose assistant stopped and has not
  // yet been told so. Never offered as undecided meanwhile.
  const markedPlanId =
    activeMeta?.pending?.kind === 'apply' ? activeMeta.pending.planId || null : null;
  const applyingHere = (d) =>
    !!d.plan && (applyingPlanId === d.plan.id || (markedPlanId === d.plan.id && d.status == null));
  // A plan or a job card is decided through the assistant, so its buttons
  // wait while none is online, as they do while something else is under way.
  const cardsWait = !!busy || !service || !!attaching || !!opening;
  // What the surface's own chrome is drawn from.
  const chrome = {
    conversation: active,
    meta: activeMeta,
    listProps,
    allProjects: list.allProjects,
    setAllProjects: list.setAllProjects,
    startNew,
    choice,
    // The assistant answering, which is null until one is online. renderIdentity
    // is the one place it is a service for certain, because the header calls it
    // in the branch where there is one.
    service,
    busy: !!busy,
    canSend,
    // Whether a message is begun, which an example would send away.
    typing,
    send,
  };

  return (
    <>
      {renderSidebar?.(chrome)}
      <section
        ref={sectionRef}
        className={cn(
          'flex min-h-0 min-w-0 flex-1 flex-col bg-card',
          !compact && 'rounded-lg border',
        )}
      >
        {/* As tall as the app header's band and its rule, so the two bars
            line up where the dock sits beside it. Unconditional rather than a
            flag: a slightly taller bar costs nothing where there is nothing to
            line up with. One row at every dock width: the model's name gives
            way (it truncates, its title has it whole) and the controls keep
            their room, with the icon buttons at 32px. */}
        <header
          ref={headerRef}
          className="flex min-h-[var(--plaid-sticky-top)] items-center gap-2 border-b px-3 py-2 text-sm"
        >
          <AssistantMark className="h-4 w-4 shrink-0" />
          <div className="flex min-w-0 flex-1 items-center gap-2">
            {choice.settling || (choice.discovering && !choice.services.length) ? (
              <span className="truncate text-muted-foreground">
                {t('Looking for an assistant…')}
              </span>
            ) : !service ? (
              <span className="truncate text-muted-foreground">{t('No assistant online.')}</span>
            ) : (
              renderIdentity?.(chrome)
            )}
          </div>
          <div className="flex shrink-0 items-center gap-1 [&_button]:px-2">
            {elsewhere.length > 0 && (
              <Link
                to={adapter.convHref(elsewhere[0].projectId, elsewhere[0].id)}
                className="flex shrink-0 items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
                title={t('Go to the turn still running')}
              >
                <Loader2 className="h-3 w-3 animate-spin" />
                {t('{n, plural, one {# running elsewhere} other {# running elsewhere}}', {
                  n: elsewhere.length,
                })}
              </Link>
            )}
            <UsageMeter usage={usage} spend={spend} record={record} barOnly={narrowHeader} />
            <DisclosureButton text={disclosure} />
            {renderActions?.(chrome)}
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={choice.refresh}
              disabled={choice.discovering}
              title={t('Refresh assistants')}
            >
              <RotateCcw className={cn('h-4 w-4', choice.discovering && 'animate-spin')} />
            </Button>
            {onHide && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={onHide}
                title={t('Hide the assistant')}
              >
                <PanelRightClose className="h-4 w-4" />
              </Button>
            )}
          </div>
        </header>

        <div
          ref={thread.ref}
          onScroll={thread.onScroll}
          className={cn('flex-1 overflow-y-auto', compact ? 'px-3 py-3' : 'px-4 py-4')}
        >
          <div className="mx-auto flex max-w-3xl flex-col gap-5">
            {display.length === 0 && !busy && <DisclosureNotice text={disclosure} />}
            {display.length === 0 && !busy && renderEmpty?.(chrome)}
            {display.map((d, i) =>
              canRetryTurn &&
              hidesStopped(display, i) &&
              !d.steps?.length &&
              !d.partial &&
              !d.replyRound ? null : (
                // Keyed by conversation as well as place: a turn's own state
                // (a plan card's human-made box, what is folded open) is not
                // carried to the turn at the same place in another one.
                <Turn
                  key={`${active?.id}:${i}`}
                  item={d}
                  projectId={projectId}
                  adapter={adapter}
                  onFocusHere={subject?.onFocusHere}
                  rounds={closedAt.has(i) ? null : rounds}
                  roundsGone={!!(notice?.gone && notice.convId === active?.id)}
                  traceOpen={openTraces.has(`${active?.id}:${d.createdAt}`)}
                  hideLine={canRetryTurn && hidesStopped(display, i)}
                  {...turnContext(display, i)}
                  homeName={projectName}
                  canWrite={canWrite && !readOnly}
                  viewingPast={!!subject?.viewingPast}
                  readOnly={readOnly}
                  contributor={contributor}
                  busy={cardsWait || applyingHere(d)}
                  applying={applyingHere(d)}
                  replanning={i === replanningAt}
                  onDownloadFile={downloadFile}
                  fileMenu={fileMenu}
                  onApprove={(opts) => approve(d.plan, opts, d.service)}
                  onDiscard={() => discard(i)}
                  client={client}
                  conversationId={active?.id ?? null}
                  onGrow={thread.follow}
                  onSettleJob={d.job ? (ended) => settleJob(active.id, d.job, ended) : null}
                  onOpenPlan={() =>
                    client.events?.record?.('plan.opened', {
                      projectId,
                      targetId: d.plan.id,
                      data: { conversation: active?.id ?? null },
                    })
                  }
                />
              ),
            )}
            {canRetryTurn && (
              <RetryLine
                note={retryNote(display, stoppedHere)}
                onRetry={retryTurn}
                disabled={!canSend}
              />
            )}
            {discardedLast && (
              <RetryLine
                note={t('Nothing written. The assistant is waiting for your next message.')}
              />
            )}
            {/* What the turn has done so far, then the reply as it is being
                written, then what it is doing now: the same order the turn
                happened in, so the text lands under the steps it followed. */}
            {busy && (
              <div className="flex flex-col gap-3">
                {busy === 'turn' && (liveTrace.length > 0 || liveThinking || roundSince) && (
                  <div className="flex gap-3">
                    <AssistantMark ring className="mt-1 h-7 w-7 shrink-0" />
                    <div className="min-w-0 flex-1 text-xs text-muted-foreground">
                      <TraceSteps
                        steps={liveTrace}
                        thinking={liveThinking}
                        roundSince={roundSince}
                        rounds={rounds}
                        live
                        firstRound={liveTrace[0]?.round}
                      />
                    </div>
                  </div>
                )}
                {busy === 'turn' && partial && (
                  <div className="flex gap-3">
                    <AssistantMark ring className="mt-1 h-7 w-7 shrink-0" />
                    <div className="min-w-0 flex-1">
                      <AssistantMarkdown>{partial}</AssistantMarkdown>
                    </div>
                  </div>
                )}
                <div className="flex items-center gap-2 text-sm text-muted-foreground">
                  <Loader2 className="h-4 w-4 animate-spin" />
                  {/* While the trace says the model is thinking, and for how
                      long, this line does not show it again, but still says it
                      to a screen reader (the counting row is no live region). */}
                  <span role="status" className="animate-pulse">
                    {roundSince ? (
                      <span className="sr-only">{t('Thinking')}</span>
                    ) : (
                      progress || (busy === 'apply' ? t('Applying changes…') : t('Thinking…'))
                    )}
                  </span>
                  {/* The only moving part when the service goes quiet, and the
                    difference between "this is slow" and "this is dead". */}
                  <span className="tabular-nums text-xs">{formatElapsed(elapsedMs)}</span>
                  {busy === 'turn' && !readOnly && (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={stopTurn}
                      disabled={stopping}
                      className="h-6 px-2 text-xs"
                    >
                      <X className="h-3 w-3" /> {stopping ? t('Stopping…') : t('Stop')}
                    </Button>
                  )}
                </div>
              </div>
            )}
            <span role="status" className="sr-only">
              {landed}
            </span>
          </div>
        </div>

        <AssistantComposer
          client={client}
          projectId={projectId}
          choice={choice}
          text={input}
          setText={setInput}
          rows={tall ?? undefined}
          inputRef={inputRef}
          canSend={canSend}
          canType={canType}
          pendingPlan={pendingPlan}
          notice={noticeHere?.text ?? null}
          held={readOnly && !!service}
          onContinueHere={continueHere}
          offerNew={!!noticeHere?.gone}
          usage={usage}
          record={record}
          onStartNew={() => startNew({ keep: true })}
          focus={focus}
          onClearFocus={onClearFocus}
          mentionOffer={subject?.mentions}
          attachments={attachments}
          onAttach={addFiles}
          onRemoveAttachment={removeAttachment}
          attaching={!!attaching}
          projects={reach}
          maxProjects={maxProjects}
          opensProject={adapter.opensProject}
          projectLanguage={adapter.projectLanguage}
          onAddProject={addProject}
          onRemoveProject={removeProject}
          onSend={send}
          compact={compact}
        />
      </section>
    </>
  );
};

// The header width below which the gauge shows its bar alone (Luke, 2026-10-16).
const NARROW_HEADER = 400;

const TITLE_MAX = 60;

const titleFrom = (text) => {
  const s = text.replace(/\s+/g, ' ').trim();
  return s.length > TITLE_MAX ? `${s.slice(0, TITLE_MAX - 1)}…` : s;
};

// The sidebar row for a message just sent, drawn at once as the service will
// write it (plaid_agent/core/conversation.py `build_meta`): the title from the
// first message, where it began, this tab holding it, the turn under way.
const shownMeta = (prev, conv, projectId, service, where, tab, j) => {
  const now = new Date().toISOString();
  return {
    ...(prev || {}),
    id: conv.id,
    projectId,
    // A question Plaid asked (`auto`) is not the user's: not a title, not a turn.
    title:
      prev?.title || titleFrom(conv.display.find((d) => d.kind === 'user' && !d.auto)?.text || ''),
    createdAt: prev?.createdAt || now,
    updatedAt: now,
    serviceId: prev?.serviceId || service?.serviceId || null,
    model: prev?.model || service?.extras?.model || null,
    turns: conv.display.filter((d) => d.kind === 'user' && !d.auto).length,
    about: prev?.about || aboutOf(where),
    holder: { tab, at: now },
    pending: {
      kind: 'turn',
      requestId: j.requestId,
      serviceId: service?.serviceId,
      startedAt: now,
    },
  };
};

// The conversation with the job card at `index` shown ended, as the service
// will record it: a start under the card's own id with the brief as sent.
const shownJobEnded = (conv, index, { outcome, brief, reason, activeJob }) => {
  const d = conv.display[index];
  const job = { ...d.job, status: outcome, settledAt: itemTime() };
  if (outcome === 'started') Object.assign(job, { jobId: d.job.id, sentBrief: brief ?? '' });
  if (outcome === 'failed') Object.assign(job, { reason, activeJob });
  const display = [...conv.display];
  display[index] = { ...d, job };
  return { ...conv, display };
};

// The conversation with the plan at `index` shown discarded, as the service
// will settle it: an undecided plan discarded, one out of date dismissed.
// Null when there is nothing to show.
const shownDiscarded = (conv, index) => {
  const d = conv.display[index];
  if (!d?.plan) return null;
  const at = itemTime();
  let next;
  if (d.status === 'stale') {
    if (d.dismissed) return null;
    next = { ...d, dismissed: true, dismissedAt: at };
  } else if (d.status == null) {
    next = { ...d, status: 'discarded', settledAt: at };
  } else {
    return null;
  }
  const display = [...conv.display];
  display[index] = next;
  return { ...conv, display };
};
