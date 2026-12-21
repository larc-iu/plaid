// The page's small shell around the app's ELAN screen (ElanScreen.jsx),
// mounted by screen.jsx: the files read with no project, no recordings and
// no assistant, the screen with its tabs as buttons, and the page's own
// output format, Convert and download in the screen's action card, the
// screen saying "converted" where the app says "imported" (hostWords.js).

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { partitionPicked } from '@/import/elan/session';
import { ElanScreen } from '@/components/projects/elan/ElanScreen.jsx';
import { screenSet, useImportChanges } from '@/components/projects/elan/screenState.js';
import { personsKept, useElanImport } from '@/components/projects/elan/useElanImport';
import { CONVERT_WORDS } from '@/components/projects/elan/hostWords.js';
import { CHANGE } from '@/import/elan/changes';
import { choicesOf, NO_PROJECT } from './choices.js';
import { t, tm } from '@ui/lib/i18n.js';

/** The page's own element `node`, kept inside the card while the screen is up. */
const Slot = ({ node, home }) => {
  const ref = useRef(null);
  useLayoutEffect(() => {
    ref.current?.append(node);
    return () => home.append(node);
  }, [node, home]);
  return <div ref={ref} className="mt-4" />;
};

// The changes of recordings: the screen reads none on the page, so it would
// say every file is without its recording.
const RECORDINGS = new Set([
  CHANGE.NO_RECORDING,
  CHANGE.RECORDINGS_NOT_CHOSEN,
  CHANGE.RECORDING_NOT_USED,
]);

/**
 * The files the page could not read, each `{name, why}`, a line each. Not
 * the app's UnreadFiles, whose panels bring the app's toasts and their
 * inline styles, which the page's policy refuses.
 */
const UnreadFiles = ({ files }) =>
  files.map((f) => (
    <div key={f.name} className="mb-2 rounded-md border border-border bg-muted/40 p-3 text-sm">
      <p className="font-medium">{t('{files} not read', { files: f.name })}</p>
      <p className="mt-1 text-xs">{tm(f.why)}</p>
    </div>
  ));

/**
 * The screen of `files`, see mountScreen (screen.jsx) for the rest. A file
 * the screen cannot read, such as one with no tiers, is said above it, and
 * Convert stays off.
 */
export const PageScreen = ({ files, title, slot, home, onState, start }) => {
  const tbl = useElanImport({ options: NO_PROJECT });
  const [read, setRead] = useState(false);
  // The settings of an earlier screen, those of tiers in these files, set
  // once the files are read and before anything is shown.
  const [started, setStarted] = useState(!start);
  const [unread, setUnread] = useState([]);
  const readFiles = useRef(tbl.readFiles);
  useEffect(() => {
    readFiles
      .current(partitionPicked(files).eafs)
      .then(setUnread)
      .finally(() => setRead(true));
  }, [files]);
  const replace = useRef(tbl.replace);
  useEffect(() => {
    if (!read || started) return;
    replace.current(personsKept(tbl.files, start.chosen, start.by, false));
    setStarted(true);
  }, [read, started, start, tbl.files]);
  const all = useImportChanges(tbl);
  const changes = all.filter((c) => !RECORDINGS.has(c.kind));
  // Convert takes the choices, never the screen's build, so it waits for
  // no build to catch up: a box's blur on the press assigns what it held
  // first, and Convert works on that press.
  const ready = screenSet(tbl) && !unread.length;
  const choices = JSON.stringify(choicesOf(tbl.settings, tbl.files, tbl.summary));
  const { chosen, by } = tbl;
  useEffect(() => {
    if (started) onState({ ready, choices: JSON.parse(choices), settings: { chosen, by } });
  }, [started, ready, choices, chosen, by, onState]);
  if (!read || !started) return null;
  if (!tbl.files.length) return <UnreadFiles files={unread} />;
  return (
    <>
      <UnreadFiles files={unread} />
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
    </>
  );
};
