import { useDetailParam } from '../../hooks/useDetailParam.js';

// Which conversation the Assistant tab is showing, kept in the URL
// (`?conversation=<id>`), so a thread can be shared, opened in a new tab, and
// backed out of. No conversation in the URL is a new one.
//
// The docked panel keeps its own in state instead: it lives on whatever route
// the reader is on, and that URL is the document's, not the assistant's.
export const useConversationParam = () => useDetailParam('conversation');

// A first message for a new conversation on the Assistant tab, handed over in
// the navigation state of a link to it (`<Link state={assistantDraftState(text)}>`).
// The tab opens a new conversation with the text in the box, for the reader
// to read, change and send. A link opened in a new browser tab has no state,
// and opens the tab as it is.
const DRAFT = 'assistantDraft';
export const assistantDraftState = (text) => ({ [DRAFT]: text });
export const draftOf = (state) => (typeof state?.[DRAFT] === 'string' ? state[DRAFT] : null);
