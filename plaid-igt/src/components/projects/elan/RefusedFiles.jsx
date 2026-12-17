// ELAN files and the other annotation files (Praat TextGrids, subtitles) are
// imported on two screens. Each screen reads its own kind, and names a file
// of the other kind it was given with a link to the screen that reads it.

import { Link } from 'react-router-dom';
import { Panel } from '../ImportPanels.jsx';
import { t } from '@ui/lib/i18n.js';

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
