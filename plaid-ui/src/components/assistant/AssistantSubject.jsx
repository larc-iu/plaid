import { useCallback, useEffect, useMemo, useState } from 'react';
import { SubjectContext } from './subject.js';

// The shell wraps the app in this once: `useAssistantSubject` writes to it and
// `useAssistantScope` reads it, and `useAskAssistant` / `useAssistantFocus`
// carry the other direction (both in subject.js, with the contract).
export const AssistantSubjectProvider = ({ children }) => {
  const [subject, setSubject] = useState(null);
  // What a screen pointed at, as {ref, label}. It lives here rather than in
  // either shell because both ends of it are here: a screen anywhere under the
  // provider can point, and the one panel in the shell picks it up.
  const [focus, setFocus] = useState(null);
  const ask = useCallback((detail) => setFocus(detail || null), []);
  const clearFocus = useCallback(() => setFocus(null), []);
  // A new conversation a screen asked for, as `{seq}` with `seq` new for each
  // press, so pressing again after the panel took the first is a request of
  // its own.
  const [fresh, setFresh] = useState(null);
  const startConversation = useCallback(() => {
    setFresh((was) => ({ seq: (was?.seq || 0) + 1 }));
  }, []);
  const clearFresh = useCallback(() => setFresh(null), []);
  // A screen's own Assistant button, pressed: a number new for each press, so
  // the shell opens the dock again after the reader shut it.
  const [opened, setOpened] = useState(0);
  // The conversation a press asked the panel to show, as {projectId,
  // conversationId}, until the panel takes it. Null for a press that named
  // none, which leaves the panel on whatever it holds. Read off an object, so
  // a click event passed straight in names nothing.
  const [openOn, setOpenOn] = useState(null);
  const openAssistant = useCallback(({ projectId = null, conversationId = null } = {}) => {
    setOpened((n) => n + 1);
    setOpenOn(projectId && conversationId ? { projectId, conversationId } : null);
  }, []);
  const clearOpenOn = useCallback(() => setOpenOn(null), []);

  // A reference into a document the reader has since left means nothing, so it
  // does not travel with them.
  const subjectId = subject?.id;
  useEffect(() => {
    setFocus(null);
  }, [subjectId]);

  const value = useMemo(
    () => ({
      subject,
      setSubject,
      focus,
      ask,
      clearFocus,
      fresh,
      startConversation,
      clearFresh,
      opened,
      openAssistant,
      openOn,
      clearOpenOn,
    }),
    [
      subject,
      focus,
      ask,
      clearFocus,
      fresh,
      startConversation,
      clearFresh,
      opened,
      openAssistant,
      openOn,
      clearOpenOn,
    ],
  );
  return <SubjectContext.Provider value={value}>{children}</SubjectContext.Provider>;
};
