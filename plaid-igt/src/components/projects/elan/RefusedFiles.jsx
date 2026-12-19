// ELAN files and the other annotation files (Praat TextGrids, subtitles) are
// imported on two screens. Each screen reads its own kind, and names a file
// of the other kind it was given with a link to the screen that reads it.

import { Link } from 'react-router-dom';
import { Panel } from '../ImportPanels.jsx';
import { msg, t, tm } from '@ui/lib/i18n.js';

/**
 * The files of the other kind last chosen, by name, and a link to the
 * screen that reads them. Nothing when there are none.
 */
export const RefusedFiles = ({ names, to, linkLabel }) =>
  names.length > 0 ? (
    <Panel title={t('Not read: {files}', { files: names.join(', ') })}>
      <p className="mt-1 text-xs">
        <Link to={to} className="underline underline-offset-2">
          {linkLabel}
        </Link>
      </p>
    </Panel>
  ) : null;

const FLEX = [
  [/\.fwbackup$/i, '/projects/import', msg('Import from FLEx (.fwbackup)')],
  [/\.flextext$/i, '/projects/import-flextext', msg('Import from FLEx (.flextext)')],
];

// Up to this many files not read are named in the line. More are counted,
// with their kinds, and named in a fold.
const NAMED = 5;
// The kinds of file names, by their ending, each once: "PitchTier, xml".
const kindsOf = (names) =>
  [...new Set(names.map((n) => /\.([^./]+)$/.exec(n)?.[1] ?? n))].join(', ');

/**
 * The files of the last choice that were not read, each `{name, why}`: one
 * line for those neither ELAN files nor recordings, and one for each file
 * that could not be read, with its reason. Nothing when there are none.
 */
export const UnreadFiles = ({ files }) => {
  const other = files.filter((f) => !f.why).map((f) => f.name);
  const broken = files.filter((f) => f.why);
  if (!files.length) return null;
  return (
    <>
      {other.length > 0 && (
        <Panel
          title={
            other.length > NAMED
              ? t('Not read: {n, plural, one {# file} other {# files}} ({kinds})', {
                  n: other.length,
                  kinds: kindsOf(other),
                })
              : t('Not read: {files}', { files: other.join(', ') })
          }
        >
          {/* A whole folder's other files are counted, their names folded. */}
          {other.length > NAMED && (
            <details className="mt-1 text-xs">
              <summary className="cursor-pointer">{t('File names')}</summary>
              <p className="mt-1 break-words">{other.join(', ')}</p>
            </details>
          )}
          <p className="mt-1 text-xs">
            {t(
              '{n, plural, one {Not an ELAN file or a recording.} other {Not ELAN files or recordings.}}',
              { n: other.length },
            )}
          </p>
          {/* FLEx files make a project of their own, on its own screen. */}
          {FLEX.filter(([re]) => other.some((name) => re.test(name))).map(([, to, label]) => (
            <p key={to} className="mt-1 text-xs">
              <Link to={to} className="underline underline-offset-2">
                {tm(label)}
              </Link>
            </p>
          ))}
        </Panel>
      )}
      {broken.map((f) => (
        <Panel key={f.name} title={t('Not read: {files}', { files: f.name })}>
          <p className="mt-1 text-xs">{tm(f.why)}</p>
        </Panel>
      ))}
    </>
  );
};
