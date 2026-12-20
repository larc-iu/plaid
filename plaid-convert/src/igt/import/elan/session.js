// The files of an ELAN, TextGrid or subtitle import: picking them out of
// a choice of files and reading each, and the constants the import stores.

import { readEaf } from './readEaf.js';
import { readTextGridFile } from './readTextGrid.js';
import { readSubtitles } from '../subtitles/readSubtitles.js';
import { readTextFile } from '../../../ui/lib/textFile.js';

/** The import record's kind for the ELAN, TextGrid and subtitle screen. Stored, not shown. */
export const ELAN_IMPORT_KIND = 'ELAN'; // i18n-ignore: stored

/** Whether each document records the name of its recording, until the person says otherwise. */
export const RECORD_MEDIA_NAME_BY_DEFAULT = true;

/** A new project's name until the person gives one. Stored, not shown. */
export const ELAN_PROJECT_NAME = 'ELAN corpus'; // i18n-ignore: a default project name, stored

// An annotation file: an .eaf, or a Praat TextGrid or subtitles, which
// readTextGrid and readSubtitles read into the same shape.
const ANNOTATION = /\.(eaf|textgrid|srt|vtt)$/i;
const TEXTGRID = /\.textgrid$/i;
const SUBTITLES = /\.(srt|vtt)$/i;

/** Split a picked file list into the annotation files and everything else. */
export const partitionPicked = (fileList) => {
  const all = [...(fileList || [])];
  return {
    eafs: all.filter((f) => ANNOTATION.test(f.name)),
    media: all.filter((f) => !ANNOTATION.test(f.name)),
  };
};

/** Read one annotation file (a File) by its name: .eaf, .TextGrid, .srt or .vtt. */
export const readAnnotationFile = async (file) =>
  TEXTGRID.test(file.name)
    ? readTextGridFile(file)
    : SUBTITLES.test(file.name)
      ? readSubtitles(await readTextFile(file, file.name), file.name)
      : readEaf(await readTextFile(file, file.name), file.name);
