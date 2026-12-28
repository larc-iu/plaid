import { useRef, useState } from 'react';
import { FileStack, Paperclip, Send, X } from 'lucide-react';
import { Button } from '../ui/button.jsx';
import { Textarea } from '../ui/textarea.jsx';
import { cn } from '../../lib/utils.js';
import { isEnter, isImeKey } from '../../lib/chords.js';
import { ACCEPT, MAX_FILES } from './attachments.js';
import { AttachmentChip } from './AttachmentChip.jsx';
import { ProjectFilePicker } from '../files/ProjectFilePicker.jsx';
import { AddProject, ProjectChip } from './ProjectChips.jsx';
import { AssistantPicker } from './ConversationList.jsx';
import { MentionList } from './MentionList.jsx';
import { gauge } from './usage.js';
import { chipRemoveLabels } from './projectReach.js';
import { useMentions } from './useMentions.js';
import { t, tx } from '../../lib/i18n.js';

// Pasted text past this many characters goes in with the direction fixed.
const LONG_PASTE = 50_000;

// The foot of the chat: what has to be read before the next message is typed,
// the box it is typed into, and the `@` list over it.
//
// The keys are arbitrated HERE, in the composer's own onKeyDown, before the
// Enter that sends: with the `@` list open Enter takes the highlighted row and
// Escape closes the list, and neither sends. That is the one real risk in the
// gesture, and both apps' specs assert it directly.
export const AssistantComposer = ({
  client,
  projectId,
  // Who answers and whether the reader still has a choice about it, as
  // useAssistantChoice reports it.
  choice,
  // The message being typed. It belongs to the chat: sending clears it, and
  // Ask writes a reference into it from outside.
  text,
  setText,
  // The box's height in rows: 2, or what a first message handed to it took
  // (draftRows), set once.
  rows = 2,
  // The textarea itself, so the chat can put the caret back when a turn lands.
  inputRef,
  canSend,
  // Whether the box takes typing: also while a file is read for the message,
  // which waits to be sent.
  canType = canSend,
  // A plan is waiting to be approved or discarded, which the placeholder says.
  pendingPlan = false,
  // Why the last message or decision was not taken (work under way in
  // another tab, the conversation deleted), said above the box. `offerNew`
  // offers a new conversation beside it, which takes the typed text along.
  notice = null,
  offerNew = false,
  // Another tab or device holds the conversation: it is shown read-only, and
  // Continue here takes it (hold.js).
  held = false,
  onContinueHere = null,
  // How full the thread is, from the newest reply that reported it.
  usage = null,
  // The stored record's size against the server's cap, as {bytes, cap}.
  record = null,
  // Starts a new conversation, offered when this one is full.
  onStartNew = null,
  // What the user pointed at in the editor, as {ref, label}.
  focus = null,
  onClearFocus,
  // What the screen behind the chat offers to `@` (see subject.js).
  mentionOffer = null,
  // The files waiting to go with this message, and the ways one arrives: the
  // paperclip, the button beside it for one of the project's files, a drop
  // anywhere on this box, and a paste. The chat owns them, the way it owns the
  // message; this owns the gestures.
  attachments = [],
  onAttach = null,
  onRemoveAttachment = null,
  attaching = false,
  // The other projects this conversation reads, as [{id, name}], and how the
  // reader changes them (see projectReach.js). `maxProjects` is what the
  // answering assistant advertises: without it the assistant reads one project
  // and the button is not offered.
  projects = [],
  maxProjects = null,
  // Whether the assistant can read a project: only those are offered.
  opensProject = null,
  projectLanguage = null,
  onAddProject = null,
  onRemoveProject = null,
  onSend,
  // A narrow column: tighter padding.
  compact = false,
}) => {
  const { service } = choice;
  const removeLabels = chipRemoveLabels(projects);
  const mentions = useMentions({
    client,
    projectId,
    enabled: canType,
    text,
    setText,
    inputRef,
    offer: mentionOffer,
  });

  // Both limits. A record that cannot take another message is full, and
  // nothing is sent into it: the write would be refused.
  const g = gauge(usage, record);
  const full = g.full;

  const onKeyDown = (e) => {
    // A key pressed while an input method composes is the input method's:
    // its Enter confirms a candidate and neither sends nor picks a row.
    if (isImeKey(e)) return;
    if (mentions.handleKeyDown(e)) return;
    if (isEnter(e) && !e.shiftKey) {
      e.preventDefault();
      if (!full && !offerNew && !held) onSend();
    }
  };

  const fileInput = useRef(null);
  // The project whose files are listed to choose from, or null.
  const [choosingFrom, setChoosingFrom] = useState(null);
  const chose = useRef(false);
  const [over, setOver] = useState(false);
  const canAttach = !!onAttach && canSend;

  // A drop anywhere on the composer, not only on a target drawn for it: the
  // box IS the target, and a reader dragging a file at a chat box aims at the
  // box. `dragover` has to be prevented or the browser opens the file instead.
  // So also while no file can be attached, where the drop does nothing.
  const onDrop = (e) => {
    if (e.dataTransfer?.types?.includes('Files')) e.preventDefault();
    if (!canAttach) return;
    setOver(false);
    if (e.dataTransfer?.files?.length) onAttach(e.dataTransfer.files);
  };

  return (
    <div
      className={cn('border-t', compact ? 'px-3 py-2' : 'px-4 py-3')}
      onDragOver={(e) => {
        if (!e.dataTransfer?.types?.includes('Files')) return;
        e.preventDefault();
        if (canAttach) setOver(true);
        else e.dataTransfer.dropEffect = 'none';
      }}
      onDragLeave={(e) => {
        // Only the drag actually leaving the composer, not one crossing from
        // the box to the button inside it.
        if (!e.currentTarget.contains(e.relatedTarget)) setOver(false);
      }}
      onDrop={onDrop}
    >
      {/* The conversation's own assistant is gone. Rather than answer in a
          different voice without saying so, name the replacement, and let
          the user choose it where there is more than one. */}
      {choice.wentOffline && service && (
        <div className="mx-auto mb-2 flex max-w-3xl flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <span>
            {tx(
              'The assistant this conversation started with is offline. Replies now come from <span>{name}</span>.',
              {
                name: service.serviceName,
                span: (c) => <span className="font-medium text-foreground">{c}</span>,
              },
            )}
          </span>
          {choice.canChoose && (
            <AssistantPicker
              assistants={choice.assistants}
              value={service.serviceId}
              onChange={choice.choose}
              disabled={!canSend}
            />
          )}
        </div>
      )}
      {/* Nothing manages the window for the reader, so a thread that runs
          long eventually fails a turn outright. Said here, where the next
          message is about to be typed, and with the remedy named: the new
          conversation button is a few pixels away in the header. The stored
          record has a limit of its own, the server's cap, and the note names
          whichever limit is close. A full record offers the new conversation
          right here, since nothing more can be sent into it. */}
      {held ? (
        <div
          role="status"
          className="mx-auto mb-2 flex max-w-3xl flex-wrap items-center gap-2 text-xs text-muted-foreground"
        >
          <span>{t('Open in another tab.')}</span>
          {onContinueHere && (
            <Button type="button" size="sm" variant="outline" onClick={onContinueHere}>
              {t('Continue here')}
            </Button>
          )}
        </div>
      ) : notice ? (
        <div
          role="status"
          className="mx-auto mb-2 flex max-w-3xl flex-wrap items-center gap-2 text-xs text-warning-foreground"
        >
          <span>{notice}</span>
          {offerNew && onStartNew && (
            <Button type="button" size="sm" variant="outline" onClick={onStartNew}>
              {t('New conversation')}
            </Button>
          )}
        </div>
      ) : full ? (
        <div className="mx-auto mb-2 flex max-w-3xl flex-wrap items-center gap-2 text-xs text-warning-foreground">
          <span>{t('This conversation is full.')}</span>
          {onStartNew && (
            <Button type="button" size="sm" variant="outline" onClick={onStartNew}>
              {t('New conversation')}
            </Button>
          )}
        </div>
      ) : g.nearlyFull && g.which === 'storage' ? (
        <p className="mx-auto mb-2 max-w-3xl text-xs text-warning-foreground">
          {t(
            "This conversation's storage is {pct}% full. Start a new conversation to keep going.",
            { pct: Math.round(g.share * 100) },
          )}
        </p>
      ) : g.nearlyFull ? (
        <p className="mx-auto mb-2 max-w-3xl text-xs text-warning-foreground">
          {t('This conversation is {pct}% full. Start a new one.', {
            pct: Math.round(g.share * 100),
          })}
        </p>
      ) : null}
      {focus && (
        <div className="mx-auto mb-2 flex max-w-3xl items-center gap-1">
          <span className="inline-flex items-center gap-1.5 rounded-full border bg-muted/50 py-1 pl-2.5 pr-1 text-xs">
            <span className="font-medium">{focus.label}</span>
            <span className="text-muted-foreground">{focus.ref}</span>
            <button
              type="button"
              onClick={() => onClearFocus?.()}
              title={t('Remove')}
              className="rounded-full p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              <X className="h-3 w-3" />
            </button>
          </span>
        </div>
      )}
      {/* `relative`, because the `@` list hangs off the top of this box
          rather than off the caret: measuring a character position inside a
          textarea needs a mirror element and breaks on wrap and on resize,
          and the composer is never far from the caret anyway. */}
      {(attachments.length > 0 || projects.length > 0) && (
        <div className="mx-auto mb-2 flex max-w-3xl flex-wrap items-center gap-1.5">
          {projects.map((p, k) => (
            <ProjectChip
              key={p.id}
              project={p}
              label={removeLabels[k]}
              onRemove={onRemoveProject}
            />
          ))}
          {attachments.map((f) => (
            <AttachmentChip key={f.id} file={f} onRemove={onRemoveAttachment} />
          ))}
        </div>
      )}
      <div
        className={cn(
          'relative mx-auto flex max-w-3xl items-end gap-2 rounded-lg border bg-background p-2 focus-within:ring-1 focus-within:ring-ring',
          over && 'border-primary ring-1 ring-primary',
        )}
      >
        {mentions.open && (
          <MentionList
            groups={mentions.groups}
            activeId={mentions.activeId}
            onPick={mentions.pick}
            onHover={mentions.setActiveId}
            loading={mentions.loading}
          />
        )}
        <Textarea
          ref={inputRef}
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            mentions.noteCaret(e.target.selectionStart);
          }}
          onKeyUp={mentions.trackCaret}
          onSelect={mentions.trackCaret}
          onKeyDown={onKeyDown}
          onPaste={(e) => {
            // A file pasted from the desktop. Pasted TEXT is left alone: it is
            // already in the box, which is where someone pasting it wants it.
            // So are cells copied from a spreadsheet, which come as text with
            // a picture of themselves beside it.
            const files = Array.from(e.clipboardData?.files ?? []);
            const pasted = e.clipboardData?.getData?.('text/plain') ?? '';
            const picture = files.every((f) => f.type?.startsWith('image/')) && !!pasted;
            if (canAttach && files.length && !picture) {
              e.preventDefault();
              onAttach(e.clipboardData.files);
            } else if (pasted.length > LONG_PASTE) {
              // Chrome reads the whole box again for each pasted line to find
              // its direction (2 MB of cells took two minutes), so the
              // direction is fixed while the text goes in.
              const field = e.currentTarget;
              field.dir = 'ltr';
              setTimeout(() => {
                field.dir = 'auto';
              });
            }
          }}
          placeholder={
            !service
              ? choice.settling
                ? t('Looking for an assistant…')
                : t('No assistant online')
              : held
                ? t('Read-only in this tab')
                : pendingPlan
                  ? full
                    ? t('Approve or discard the plan above')
                    : t('Approve or discard the plan above, or keep talking')
                  : t('Message the assistant… (Shift+Enter for a new line)')
          }
          aria-label={t('Message')}
          // Read-only rather than disabled while a turn runs: a disabled box
          // loses the keyboard focus, and the reader would have to find it
          // again after every answer.
          readOnly={!canType}
          aria-disabled={!canType || undefined}
          rows={rows}
          className="min-h-[2.5rem] flex-1 resize-none border-0 bg-transparent p-1 shadow-none focus-visible:ring-0 aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
        />
        <div className="flex shrink-0">
          {onAttach && (
            <>
              <input
                ref={fileInput}
                type="file"
                multiple
                accept={ACCEPT.join(',')}
                className="hidden"
                onChange={(e) => {
                  onAttach(e.target.files);
                  // So the same file picked twice in a row is picked twice.
                  e.target.value = '';
                }}
              />
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="px-2"
                onClick={() => fileInput.current?.click()}
                disabled={!canAttach}
                title={t('Attach')}
                aria-label={t('Attach a file')}
              >
                <Paperclip className="h-4 w-4" />
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="px-2"
                onClick={() => setChoosingFrom(projectId)}
                disabled={!canAttach}
                title={t('Attach from project files')}
                aria-label={t('Attach from project files')}
              >
                <FileStack className="h-4 w-4" />
              </Button>
              {choosingFrom === projectId && (
                <ProjectFilePicker
                  client={client}
                  projectId={projectId}
                  full={attachments.length >= MAX_FILES}
                  onPick={(file) => {
                    chose.current = true;
                    setChoosingFrom(null);
                    onAttach([file]);
                  }}
                  onClose={() => setChoosingFrom(null)}
                  onCloseAutoFocus={(e) => {
                    // Closed with none chosen, the keyboard goes back to the button.
                    if (!chose.current) return;
                    chose.current = false;
                    e.preventDefault();
                    inputRef?.current?.focus();
                  }}
                />
              )}
            </>
          )}
          {onAddProject && !!maxProjects && (
            <AddProject
              client={client}
              homeId={projectId}
              joined={projects}
              max={maxProjects}
              opens={opensProject}
              language={projectLanguage}
              disabled={!canSend}
              onPick={onAddProject}
            />
          )}
        </div>
        <Button
          type="button"
          size="sm"
          onClick={() => onSend()}
          disabled={!canSend || !text.trim() || attaching || full || offerNew || held}
          title={t('Send')}
        >
          <Send className="h-4 w-4" />
        </Button>
      </div>
    </div>
  );
};
