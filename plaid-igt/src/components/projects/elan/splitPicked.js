// ELAN files and the other annotation files (Praat TextGrids, subtitles) are
// imported on two screens, each reading its own kind (RefusedFiles.jsx).

const EAF = /\.eaf$/i;
const OTHER = /\.(textgrid|srt|vtt)$/i;

const split = (picked, refuse) => {
  const all = [...(picked || [])];
  return {
    kept: all.filter((f) => !refuse.test(f.name)),
    refused: all.filter((f) => refuse.test(f.name)).map((f) => f.name),
  };
};

/** The picked files but the .eaf files, and those by name. */
export const withoutEaf = (picked) => split(picked, EAF);

/** The picked files but the TextGrids and subtitles, and those by name. */
export const withoutOthers = (picked) => split(picked, OTHER);
