// The codings of a WAV read straight from its bytes, with no decoder: integer
// PCM of 8 to 32 bits and 32-bit float.

const WAV_PCM = 0x0001;
const WAV_FLOAT = 0x0003;

const readerOf = ({ tag, bitsPerSample }) => {
  if (tag === WAV_FLOAT && bitsPerSample === 32) return (v, at) => v.getFloat32(at, true);
  if (tag !== WAV_PCM) return null;
  if (bitsPerSample === 8) return (v, at) => (v.getUint8(at) - 128) / 128;
  if (bitsPerSample === 16) return (v, at) => v.getInt16(at, true) / 32768;
  if (bitsPerSample === 24)
    return (v, at) =>
      (v.getUint8(at) | (v.getUint8(at + 1) << 8) | (v.getInt8(at + 2) << 16)) / 8388608;
  if (bitsPerSample === 32) return (v, at) => v.getInt32(at, true) / 2147483648;
  return null;
};

/**
 * `(view, at) => number`, the sample at byte `at` of a DataView as -1 to 1, as
 * a decoder gives it, for the WAV `info` (readWavInfo) describes. Null for a
 * coding or a layout that is not read so, which is decoded.
 */
export function wavSampleReader(info) {
  const { channels, blockAlign, bitsPerSample, dataOffset } = info;
  const plain = dataOffset != null && channels > 0 && blockAlign === (channels * bitsPerSample) / 8;
  return plain ? readerOf(info) : null;
}
