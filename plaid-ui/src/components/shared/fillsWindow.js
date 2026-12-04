import { createContext, useContext } from 'react';

// Whether the page under the app header is one that fills the window to its
// bottom edge rather than growing with its content: the Assistant tab, whose
// chat box takes whatever height the bands above it leave. The shell decides
// it (AppShell, on the app's Assistant route) and lays its own part out as a
// flex column. Each container between it and the chat box reads this and joins
// that column (ProjectTabPage), so the box's height comes from what is really
// above it, in every app, and no other screen's layout changes.
export const FillsWindowContext = createContext(false);

export const useFillsWindow = () => useContext(FillsWindowContext);
