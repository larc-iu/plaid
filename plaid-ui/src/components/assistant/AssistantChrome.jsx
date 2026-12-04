import { useCallback, useEffect, useState } from 'react';
import { Button } from '../ui/button.jsx';
import { assistantGate } from './assistantGate.js';
import { AssistantDock } from './AssistantDock.jsx';
import { AssistantRail } from './AssistantRail.jsx';
import { AssistantMark } from './PlaidMarks.jsx';
import { ProjectPicker } from './ProjectPicker.jsx';
import { readDockOpen, saveDockOpen } from './panelWidth.js';
import {
  useAssistantFocus,
  useAssistantFresh,
  useAssistantOpenOn,
  useAssistantOpenRequest,
} from './subject.js';
import { useAssistantAvailable } from './useAssistantAvailable.js';
import { useDockWidth } from './useDock.js';
import { useSlide, SLIDE_CLASSES } from '../../hooks/useSlide.js';
import { cn } from '../../lib/utils.js';
import { t } from '../../lib/i18n.js';

// The dock's width, set as `--plaid-dock-width` on the toaster alone, by a rule
// of its own (index.css reads it there). Set on <html>, the property was
// inherited by every element of the page, so each change made the browser work
// out the style of all of them again: about 200 ms on a page of Analyze, on
// opening the panel and again on closing it.
const DOCK_WIDTH_STYLE_ID = 'plaid-dock-width';
const publishDockWidth = (px) => {
  let el = document.getElementById(DOCK_WIDTH_STYLE_ID);
  if (!el) {
    el = document.createElement('style');
    el.id = DOCK_WIDTH_STYLE_ID;
    document.head.appendChild(el);
  }
  el.textContent = `[data-sonner-toaster] { --plaid-dock-width: ${px}px; }`;
};

// The assistant as part of an app's chrome: the header chip, the edge rail,
// the docked panel, and the gutter the page leaves for it.
//
// Both shells held a copy of this, ninety lines apiece differing in prose. It
// lives here instead, and an app hands it the four things it alone knows: its
// adapter, its client, its user, and the subject its current screen published.
// Everything else about the panel is the same in every app, including the
// decision that it survives a navigation, which is the whole point of it being
// chrome.
//
// The page's own markup comes back as a RENDER PROP, because the chip belongs
// in the app's header, among the app's own controls, and only the app knows
// where that is. The padded wrapper is here so the gutter and the dock cannot
// disagree about whether there is a panel.
//
// The panel's project comes from whatever screen published a subject, and the
// LAST one seen is kept when the reader walks onto a screen that has none (a
// vocabulary list, /admin, /profile). The assistant is per project all the way
// down (discovery, the conversation records, the agent's workspace), so
// "always available" can only mean the panel keeps the thread it has rather
// than becoming a project-less chat, which would be a chat with 2 of its 64
// tools.
export const AssistantChrome = ({
  adapter,
  client,
  user,
  // What the screen on show published, or null. Passed WHOLE: splitting it
  // into a document id, a document name, a lexicon id and a lexicon name meant
  // the shell knew one app's kinds and the panel put them back together again.
  // Its callbacks (onApplied, onFocusHere, mentions) ride along on it.
  subject = null,
  // Whether the route is itself under a project, which is what keeps the
  // project picker off the new-project wizard and the importers.
  routeHasProject = false,
  // Whether the screen on show IS the app's Assistant tab. Each app spells its
  // own: IGT's is a `?tab=`, UD's a route segment.
  assistantRoute = false,
  className,
  children,
}) => {
  // --- the dock -------------------------------------------------------------
  // Where the reader left it, within the session and across a load: a thread
  // they were in the middle of is the likeliest reason they came back. A reader
  // who has never opened it gets it shut (see panelWidth.js).
  const [open, setOpen] = useState(readDockOpen);
  const { width, resize, wide } = useDockWidth();
  // The project last picked in the picker below, until the panel is hidden or
  // a screen publishes a project. Only that one is said to have no assistant:
  // a project the panel holds because the reader walked through it was not
  // asked about.
  const [pickedId, setPickedId] = useState(null);
  const setDockOpen = useCallback((next) => {
    setOpen(next);
    saveDockOpen(next);
    if (!next) setPickedId(null);
  }, []);

  // The project the panel is about. A screen with no project of its own leaves
  // the thread where it was rather than closing it, and one chosen in the
  // picker below is held the same way. A picked project carries no permissions
  // with it, so plans cannot be applied until the reader opens the project
  // itself, which is where those facts are read: it is a floor, not a fence,
  // and the server is the one that decides either way.
  //
  // What the reader may DO travels with the project, not with the screen. Both
  // are facts about the project, and reading them off the current subject meant
  // a thread could apply a plan while its own project screen was open and not
  // while the reader was on the vocabulary list, which is the same thread and
  // the same permission.
  const [held, setHeld] = useState(null);
  useEffect(() => {
    if (!subject?.projectId) return;
    setPickedId(null);
    setHeld({
      projectId: subject.projectId,
      projectName: subject.projectName,
      canWrite: subject.canWrite,
      contributor: subject.contributor,
    });
  }, [subject?.projectId, subject?.projectName, subject?.canWrite, subject?.contributor]);
  const project = subject?.projectId ? subject : held;
  const projectId = project?.projectId || null;
  const available = useAssistantAvailable(client, projectId, adapter.app);
  const gate = assistantGate({
    wide,
    open,
    projectId,
    available,
    projectScreen: !!subject?.projectId || routeHasProject,
    picked: !!projectId && pickedId === projectId,
    assistantRoute,
  });

  // Whether the dock stands in the picker for the chat, as it was when the
  // dock was last shown. A closing dock slides out with what it showed, rather
  // than turning into a chat (with no project, a discovery the server refuses)
  // for the length of the slide. React's render-phase adjustment, as in the
  // shared Combobox.
  const [pickerShown, setPickerShown] = useState(gate.showPicker);
  if (gate.showDock && pickerShown !== gate.showPicker) setPickerShown(gate.showPicker);

  // What the reader pointed at, as {ref, label}: "Ask", beside a sentence or an
  // entry. Pointing at something opens the panel, because it is how you start
  // asking.
  const { focus, clearFocus } = useAssistantFocus();
  useEffect(() => {
    if (focus) setDockOpen(true);
  }, [focus, setDockOpen]);
  // A screen asked for a new conversation about itself: the panel opens on it.
  const { fresh, clearFresh } = useAssistantFresh();
  useEffect(() => {
    if (fresh) setDockOpen(true);
  }, [fresh, setDockOpen]);
  // A screen's own Assistant button: the panel opens as the chip opens it.
  const opened = useAssistantOpenRequest();
  useEffect(() => {
    if (opened) setDockOpen(true);
  }, [opened, setDockOpen]);
  // The conversation that press named, if it named one, handed to the panel.
  const { openOn, clearOpenOn } = useAssistantOpenOn();

  // Published for anything painted outside this tree that must not sit under
  // the dock. The toaster is mounted at the root, above the router, so it
  // cannot read this from React (see plaid-ui's index.css).
  const dockWidth = gate.showDock ? width : 0;
  const slide = useSlide(gate.showDock);
  useEffect(() => {
    publishDockWidth(dockWidth);
    return () => publishDockWidth(0);
  }, [dockWidth]);

  // In the place app-level controls live, and offered on every screen: the
  // rail at the right edge is the same gesture in the place the panel comes
  // from, but it is a sliver that says nothing until it is hovered, and the
  // assistant should not have to be hunted for. An icon beside the bell, named
  // for a screen reader and on hover.
  //
  // It carries no dot for a running turn or a plan waiting: the chip shows
  // only while the dock is shut, and then no chat is mounted to know either.
  const chip = gate.showHandle ? (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      onClick={() => setDockOpen(true)}
      aria-label={t('Assistant')}
      title={t('Assistant')}
    >
      <AssistantMark className="h-4 w-4" />
    </Button>
  ) : null;

  return (
    <div
      className={cn(
        className,
        // The page's gutter slides with the dock (useSlide.js), and follows a
        // drag of the dock's edge at once.
        'transition-[padding] [html[data-plaid-resizing]_&]:transition-none',
        SLIDE_CLASSES,
      )}
      style={{ paddingRight: slide.entered ? width : undefined }}
    >
      {children({ chip })}
      {gate.showHandle && <AssistantRail onOpen={() => setDockOpen(true)} />}
      {slide.mounted && (
        <AssistantDock
          entered={slide.entered}
          inert={!gate.showDock}
          width={width}
          onResize={resize}
          onClose={() => setDockOpen(false)}
          projectId={projectId}
          projectName={project?.projectName || null}
          client={client}
          userId={user?.id}
          canWrite={!!project?.canWrite}
          contributor={!!project?.contributor}
          adapter={adapter}
          subject={subject}
          focus={focus}
          onClearFocus={clearFocus}
          fresh={fresh}
          onFreshTaken={clearFresh}
          openOn={openOn}
          onOpenOnTaken={clearOpenOn}
          picker={
            pickerShown ? (
              <ProjectPicker
                client={client}
                onPick={(p) => {
                  setHeld({ projectId: p.id, projectName: p.name });
                  setPickedId(p.id);
                }}
                onHide={() => setDockOpen(false)}
                noAssistantFor={gate.noAssistant ? project?.projectName || null : null}
              />
            ) : null
          }
        />
      )}
    </div>
  );
};
