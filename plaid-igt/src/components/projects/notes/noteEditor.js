import { lazyNamed } from '@ui/lib/lazyNamed';

// The guideline editor, and so its Markdown. It is the only thing here that
// loads Tiptap, so it is no part of the page itself.
const importEditor = () => import('@ui/components/guidelines/GuidelineEditor.jsx');
const LazyEditor = lazyNamed(importEditor, 'GuidelineEditor');
let loadedEditor = null;

/** Loads the editor. An open note calls it before a text opens, since what is
 * typed until the editor stands goes nowhere. */
export const loadEditor = () => {
  importEditor().then(
    (module) => {
      loadedEditor = module.GuidelineEditor;
    },
    // One that fails is said when the text opens.
    () => {},
  );
};

/** The editor as it can be drawn now. React shows a lazy part a moment late even
 * when its module is there, so one that is there is answered itself. */
export const editorNow = () => loadedEditor ?? LazyEditor;
