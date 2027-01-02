// The worker side of soundAnalysis.js: a stretch of sound in, what its tile
// holds out.

import { analyseTile, TILE_SECONDS } from './soundTiles.js';
import { COLUMNS_PER_SECOND, SPECTROGRAM_ROWS } from './spectrogram.js';

// The ink as black that lets the paper through where it is light, so that one
// image does for both themes.
const imageOf = (ink) => {
  const width = TILE_SECONDS * COLUMNS_PER_SECOND;
  const image = new ImageData(width, SPECTROGRAM_ROWS);
  for (let i = 0; i < ink.length; i += 1) image.data[i * 4 + 3] = ink[i];
  return createImageBitmap(image);
};

self.onmessage = async ({ data }) => {
  try {
    const { ink, pitches } = analyseTile(data);
    const image = ink ? await imageOf(ink) : null;
    self.postMessage({ id: data.id, image, pitches }, [
      ...(image ? [image] : []),
      ...pitches.map((p) => p.buffer),
    ]);
  } catch (error) {
    self.postMessage({ id: data.id, error: String(error?.message ?? error) });
  }
};
