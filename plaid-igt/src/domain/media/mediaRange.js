// A few bytes of a recording read through its link, beside the player.

/**
 * Bytes `from` to `to` of the file at `url`, and its whole length:
 * `{ bytes, size }`. Null when the server does not answer a range with 206
 * (that response is stopped, not read), a read fails or `signal` aborts.
 */
export async function readRange(url, from, to, { signal } = {}) {
  if (signal?.aborted) return null;
  const controller = new AbortController();
  const stop = () => controller.abort();
  signal?.addEventListener('abort', stop);
  try {
    // Past the browser's cache. Chrome lets one request at a time use a
    // URL's cache entry, and this is the player's own link: the reads
    // went one round trip after another, and a seek of the player's,
    // queued behind them, played seconds late. Each is read once.
    const response = await fetch(url, {
      headers: { Range: `bytes=${from}-${to - 1}` },
      cache: 'no-store',
      signal: controller.signal,
    });
    const range = response.headers?.get('Content-Range') ?? '';
    const size = Number(/\/(\d+)$/.exec(range)?.[1]);
    if (response.status !== 206 || !(size > 0)) {
      controller.abort();
      return null;
    }
    const bytes = new Uint8Array(await response.arrayBuffer());
    return bytes.length === Math.min(to, size) - from ? { bytes, size } : null;
  } catch {
    return null;
  } finally {
    signal?.removeEventListener('abort', stop);
  }
}
