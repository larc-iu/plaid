// The page's small shell around the app's ELAN screen (ElanScreen.jsx),
// mounted by screen.jsx: the files read with no project, no recordings and
// no assistant, the screen with its tabs as buttons, and the page's own
// output format, Convert and download in the screen's action card, the
// screen saying "converted" where the app says "imported" (hostWords.js).

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { partitionPicked } from '@/import/elan/session';
import { ElanScreen } from '@/components/projects/elan/ElanScreen.jsx';
import { screenReady, useImportChanges } from '@/components/projects/elan/screenState.js';
import { useElanImport } from '@/components/projects/elan/useElanImport';
import { CONVERT_WORDS } from '@/components/projects/elan/hostWords.js';
import { choicesOf, NO_PROJECT } from './choices.js';

/** The page's own element `node`, kept inside the card while the screen is up. */
const Slot = ({ node, home }) => {
  const ref = useRef(null);
  useLayoutEffect(() => {
    ref.current?.append(node);
    return () => home.append(node);
  }, [node, home]);
  return <div ref={ref} className="mt-4" />;
};

/**
 * The screen of `files`, see mountScreen (screen.jsx) for the rest.
 */
export const PageScreen = ({ files, title, slot, home, onState }) => {
  const tbl = useElanImport({ options: NO_PROJECT });
  const [read, setRead] = useState(false);
  const readFiles = useRef(tbl.readFiles);
  useEffect(() => {
    readFiles.current(partitionPicked(files).eafs).finally(() => setRead(true));
  }, [files]);
  const changes = useImportChanges(tbl);
  const ready = screenReady(tbl);
  const choices = JSON.stringify(choicesOf(tbl.settings));
  useEffect(() => {
    onState({ ready, choices: JSON.parse(choices) });
  }, [ready, choices, onState]);
  if (!read || !tbl.files.length) return null;
  return (
    <ElanScreen
      tbl={tbl}
      options={NO_PROJECT}
      editable
      links={false}
      title={title}
      changes={changes}
      words={CONVERT_WORDS}
      action={<Slot node={slot} home={home} />}
    />
  );
};
