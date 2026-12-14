/**
 * Cursor-pagination helpers for collection endpoints.
 *
 * The server's collection endpoints return a paginated envelope shaped like
 * `{ entries: [...], nextCursor: "<opaque-string>" | null }` (the wire key
 * `next-cursor` is camelCased to `nextCursor` by transformResponse). These
 * helpers paper over the cursoring so callers can either get the full flat
 * array transparently, request a single page, or iterate page-by-page.
 *
 * Each helper threads the client through to `client._request`, so auth
 * headers, base URL, and response transforms all apply exactly as for any
 * other request.
 *
 * A page is a read, so it goes over the wire even when the helper is handed a
 * batch (see the note at the top of http.js): each page is answered from the
 * pool, in order, against the state no batch has committed yet.
 */

// Merge caller query params with paging params, dropping undefined/null so we
// don't emit empty query string values.
function buildQueryParams(query, limit, cursor) {
  const params = { ...query };
  if (limit !== undefined && limit !== null) params.limit = limit;
  if (cursor !== undefined && cursor !== null) params.cursor = cursor;
  return params;
}

// Every collection endpoint answers with the envelope. A bare array or any
// other shape is a broken endpoint, so name it and stop rather than return a
// silently truncated result.
function entriesOf(response, path) {
  if (!response || !Array.isArray(response.entries)) {
    throw new Error(
      `GET ${path} did not return a paginated envelope (no 'entries' array)`,
    );
  }
  return response.entries;
}

/**
 * Fetch every page and return the full flat array of entries, transparently
 * following `nextCursor` until it is null. This is what `.list()` calls.
 *
 * @param {object} client - PlaidClient instance
 * @param {string} path - API path, e.g. '/api/v1/projects'
 * @param {object} [opts]
 * @param {number} [opts.pageSize=1000] - Per-request page size (limit)
 * @param {object} [opts.query={}] - Extra query params (e.g. { 'as-of': asOf })
 * @param {(raw: any) => any} [opts.decode] - Reads each raw page in place of the response transform
 * @returns {Promise<Array>} The concatenated entries across all pages
 */
export async function listAll(client, path, { pageSize = 1000, query = {}, decode } = {}) {
  const all = [];
  for await (const entries of iterPages(client, path, { pageSize, query, decode })) all.push(...entries);
  return all;
}

/**
 * Fetch a single page and return the raw envelope.
 *
 * @param {object} client - PlaidClient instance
 * @param {string} path - API path
 * @param {object} [opts]
 * @param {number} [opts.limit] - Page size (1..1000; server default 100)
 * @param {string} [opts.cursor] - Opaque cursor from a previous page
 * @param {object} [opts.query={}] - Extra query params
 * @param {(raw: any) => any} [opts.decode] - Reads each raw page in place of the response transform
 * @returns {Promise<{entries: Array, nextCursor: (string|null)}>}
 */
export async function listPage(client, path, { limit, cursor, query = {}, decode } = {}) {
  return getPage(client, path, buildQueryParams(query, limit, cursor), decode);
}

// One page, through the response transform, or through `decode` in its
// place when the endpoint's entries hold a payload that must not be re-cased.
async function getPage(client, path, queryParams, decode) {
  if (!decode) return client._request('GET', path, { queryParams });
  return decode(await client._request('GET', path, { queryParams, skipResponseTransform: true }));
}

/**
 * Async generator yielding each page's entries array in turn, following
 * `nextCursor` until it is null.
 *
 * @param {object} client - PlaidClient instance
 * @param {string} path - API path
 * @param {object} [opts]
 * @param {number} [opts.pageSize=1000] - Per-request page size (limit)
 * @param {object} [opts.query={}] - Extra query params
 * @param {(raw: any) => any} [opts.decode] - Reads each raw page in place of the response transform
 * @yields {Array} The entries array for each page
 */
export async function* iterPages(client, path, { pageSize = 1000, query = {}, decode } = {}) {
  let cursor = null;
  let prevCursor;
  do {
    const response = await getPage(client, path, buildQueryParams(query, pageSize, cursor), decode);
    const entries = entriesOf(response, path);
    // Suppress the trailing empty page that the server emits when a collection's
    // size is an exact multiple of the page size (a final full page with a
    // non-null cursor, then an empty page). Still follow the cursor below.
    if (entries.length > 0) {
      yield entries;
    }
    prevCursor = cursor;
    cursor = response.nextCursor;
    // Guard against a buggy server/proxy that returns a constant non-null
    // cursor, which would otherwise loop forever.
    if (cursor !== null && cursor !== undefined && cursor === prevCursor) {
      throw new Error(
        'Pagination cursor did not advance; aborting to avoid an infinite loop.',
      );
    }
  } while (cursor !== null && cursor !== undefined);
}
