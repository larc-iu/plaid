/**
 * The server bundles: the server's facts and health, the instance admin
 * controls, the instance-wide audit log, the announcements and each
 * person's notifications, each a factory of the client (client.js installs
 * them).
 */

import { apiPath } from "./path.js";
import { auditQuery, bodyOf } from "./families.js";
import { iterPages, listAll, listPage } from "./pagination.js";
import { transformResponse } from "./transforms.js";
import { PlaidClient } from "./client.js";

/**
 * How long `admin.backup()` waits for the server to finish writing a backup:
 * minutes on a large database, past the usual per-request timeout.
 */
export const BACKUP_TIMEOUT_MS = 30 * 60 * 1000;

/**
 * @typedef {import("./types.js").TextEditOp} TextEditOp
 * @typedef {import("./types.js").TextGap} TextGap
 * @typedef {import("./types.js").MetadataOp} MetadataOp
 * @typedef {import("./types.js").LayerConstraint} LayerConstraint
 * @typedef {import("./types.js").ConstraintWriteOptions} ConstraintWriteOptions
 * @typedef {import("./types.js").ConstraintViolation} ConstraintViolation
 * @typedef {import("./types.js").Requester} Requester
 * @typedef {import("./types.js").BatchRef} BatchRef
 * @typedef {import("./types.js").ServiceParam} ServiceParam
 * @typedef {import("./types.js").ServiceInfo} ServiceInfo
 * @typedef {import("./types.js").DiscoveredService} DiscoveredService
 * @typedef {import("./types.js").ResponseHelper} ResponseHelper
 * @typedef {import("./types.js").ServiceRegistration} ServiceRegistration
 * @typedef {import("./types.js").ServiceStatusEvent} ServiceStatusEvent
 * @typedef {import("./types.js").OperationGroupsBundle} OperationGroupsBundle
 * @typedef {import("./types.js").PlaidClientOptions} PlaidClientOptions
 * @typedef {import("./types.js").OperationKind} OperationKind
 * @typedef {import("./types.js").KeySeed} KeySeed
 * @typedef {import("./types.js").PlaidBatch} PlaidBatch
 * @typedef {import("./types.js").AuditPageOptions} AuditPageOptions
 * @typedef {import("./types.js").VocabItemRestoreSummary} VocabItemRestoreSummary
 * @typedef {import("./types.js").UserDataEntry} UserDataEntry
 * @typedef {import("./types.js").AdminUserDataEntry} AdminUserDataEntry
 * @typedef {import("./types.js").UserDataSize} UserDataSize
 * @typedef {import("./types.js").ActivityTallyRow} ActivityTallyRow
 * @typedef {import("./types.js").ConstraintRepair} ConstraintRepair
 * @typedef {import("./types.js").ValueSetRule} ValueSetRule
 * @typedef {import("./types.js").RefusedValues} RefusedValues
 * @typedef {import("./types.js").CommentableType} CommentableType
 * @typedef {import("./types.js").Comment} Comment
 * @typedef {import("./types.js").Guideline} Guideline
 * @typedef {import("./types.js").ClientEventType} ClientEventType
 * @typedef {import("./types.js").ClientEvent} ClientEvent
 * @typedef {import("./types.js").Invite} Invite
 * @typedef {import("./types.js").Announcement} Announcement
 * @typedef {import("./types.js").Notification} Notification
 * @typedef {import("./types.js").NotificationPage} NotificationPage
 * @typedef {import("./types.js").ServerLimits} ServerLimits
 * @typedef {import("./types.js").ServerHealth} ServerHealth
 * @typedef {import("./types.js").RateLimitBucket} RateLimitBucket
 * @typedef {import("./types.js").RateLimitSnapshot} RateLimitSnapshot
 * @typedef {import("./types.js").BackupStatus} BackupStatus
 * @typedef {import("./types.js").ServerReport} ServerReport
 * @typedef {import("./types.js").LiveLog} LiveLog
 * @typedef {import("./types.js").SSEConnection} SSEConnection
 * @typedef {import("./types.js").SSEStats} SSEStats
 * @typedef {import("./types.js").AtomicValue} AtomicValue
 * @typedef {import("./types.js").Created} Created
 * @typedef {import("./types.js").Project} Project
 * @typedef {import("./types.js").ProjectTextLayer} ProjectTextLayer
 * @typedef {import("./types.js").ProjectTokenLayer} ProjectTokenLayer
 * @typedef {import("./types.js").ProjectSpanLayer} ProjectSpanLayer
 * @typedef {import("./types.js").ProjectRelationLayer} ProjectRelationLayer
 * @typedef {import("./types.js").ProjectVocab} ProjectVocab
 * @typedef {import("./types.js").PlaidDocument} PlaidDocument
 * @typedef {import("./types.js").DocumentTextLayer} DocumentTextLayer
 * @typedef {import("./types.js").DocumentTokenLayer} DocumentTokenLayer
 * @typedef {import("./types.js").DocumentSpanLayer} DocumentSpanLayer
 * @typedef {import("./types.js").PlaidText} PlaidText
 * @typedef {import("./types.js").TextReshape} TextReshape
 * @typedef {import("./types.js").Token} Token
 * @typedef {import("./types.js").Span} Span
 * @typedef {import("./types.js").Relation} Relation
 * @typedef {import("./types.js").VocabItem} VocabItem
 * @typedef {import("./types.js").VocabLink} VocabLink
 * @typedef {import("./types.js").VocabLayer} VocabLayer
 * @typedef {import("./types.js").TextLayer} TextLayer
 * @typedef {import("./types.js").TokenLayer} TokenLayer
 * @typedef {import("./types.js").SpanLayer} SpanLayer
 * @typedef {import("./types.js").RelationLayer} RelationLayer
 * @typedef {import("./types.js").MetadataRecords} MetadataRecords
 * @typedef {import("./types.js").LayerRecords} LayerRecords
 * @typedef {import("./types.js").User} User
 * @typedef {import("./types.js").ProjectListEntry} ProjectListEntry
 * @typedef {import("./types.js").DocumentListEntry} DocumentListEntry
 * @typedef {import("./types.js").ApiToken} ApiToken
 * @typedef {import("./types.js").AuditUser} AuditUser
 * @typedef {import("./types.js").AuditTarget} AuditTarget
 * @typedef {import("./types.js").AuditOp} AuditOp
 * @typedef {import("./types.js").AuditEntry} AuditEntry
 * @typedef {import("./types.js").AuditRowChange} AuditRowChange
 * @typedef {import("./types.js").AuditUndoSummary} AuditUndoSummary
 * @typedef {import("./types.js").LockGrant} LockGrant
 * @typedef {import("./types.js").DocumentRestoreSummary} DocumentRestoreSummary
 * @typedef {import("./types.js").RestoreCounts} RestoreCounts
 * @typedef {import("./types.js").OperationGroup} OperationGroup
 * @typedef {import("./types.js").QueryResult} QueryResult
 */

/**
 * @template [T=any]
 * @typedef {import("./types.js").Page<T>} Page
 */

// Server-level facts. Read once, and again only when they may have
// changed: after this client's connection to the server was lost and came
// back (a restart, the only way the limits change, always drops it), or
// after the server refused a private data write as too large. A caller
// asking "will this file be accepted" does not pay a round trip to find
// out. The facts live on the client (`_serverFacts`), so a batch opened
// on it reads the same.
/** @param {import("./client.js").PlaidClient} client */
export function serverApi(client) {
  return {
    /**
     * This server's version and the limits it enforces, e.g.
     * `{ limits: { mediaFileBytes, jsonBodyBytes, batchOperations, … } }`.
     * Sizes are in bytes. Unauthenticated.
     * @returns {Promise<{limits: ServerLimits}>}
     */
    info: () => {
      const facts = client._serverFacts;
      if (!facts.info) {
        const asked = client._request("GET", "/api/v1/info").catch((err) => {
          // A failure must not be kept: a client that starts before the
          // server is up would never see the limits at all.
          if (facts.info === asked) facts.info = null;
          throw err;
        });
        facts.info = asked;
      }
      return facts.info;
    },
    /**
     * Read `GET /info` again and resolve to it. Until it answers, a reader
     * waits for it. The facts known before are kept when the server does
     * not answer, and the error is thrown.
     * @returns {Promise<{limits: ServerLimits}>}
     */
    refresh: () => {
      const facts = client._serverFacts;
      const before = facts.info;
      facts.stale = false;
      const fresh = client._request("GET", "/api/v1/info");
      const held = fresh.catch((err) => {
        if (facts.info === held) facts.info = before;
        if (before) return before;
        throw err;
      });
      held.catch(() => {});
      facts.info = held;
      return fresh;
    },
    /**
     * Just the limits, which is what a caller almost always wants.
     * @returns {Promise<ServerLimits>}
     */
    limits: async () => {
      // Through `self`: tsc types a bundle that names itself as
      // `this.server` in its own methods `any` in the declarations.
      const self = client;
      return (await self.server.info()).limits;
    },
    /**
     * Liveness, version and database size. Unauthenticated, and served
     * outside the REST router at /health, so it answers even while the API
     * is refusing requests. Never cached — the point is that it is current.
     * @returns {Promise<ServerHealth>}
     */
    health: () => PlaidClient.health(client.baseUrl, { timeout: client.timeout }),
  };
}

/** @param {import("./client.js").PlaidClient} client */
export function adminApi(client) {
  return {
    /**
     * Everything about the server in one read: version, the commit the build
     * was made from and JVM uptime, database size, per-table row counts and
     * the migrations applied, media directory usage, backup
     * configuration, the backups on disk and how the last run since the
     * server started ended (`backup.lastRun`), and the settings an operator
     * gets asked to confirm. Carries no secrets. Runs a count per table and
     * walks the media directory, so open it, do not poll it. Admin only.
     * @returns {Promise<ServerReport>}
     */
    server: () => client._request("GET", "/api/v1/admin/server"),
    /**
     * Take a database backup right now, outside the nightly schedule.
     * Resolves to the backup block, with `ok` true, once the backup is
     * written. A backup the server could not write rejects with status 500,
     * and the error's `responseData` is the backup block with `ok` false (the
     * reason is in the server log). Uses VACUUM INTO, which only reads, so it
     * is safe while people are working. Admin only.
     *
     * The server answers once the backup is written, which takes minutes on
     * a large database, so this waits up to `BACKUP_TIMEOUT_MS` (30 minutes)
     * rather than the client's usual timeout. A proxy in front of the server
     * may still give up first (a 504): the backup goes on, and its file
     * shows in `server().backup.backups` once it is written.
     * @returns {Promise<BackupStatus>}
     *
     * outOfBand, as every admin action on the server itself is: none of them
     * writes project data (see the note at the top of http.js).
     */
    backup: () =>
      client._request("POST", "/api/v1/admin/backup", {
        outOfBand: true,
        timeout: BACKUP_TIMEOUT_MS,
      }),
    /**
     * Documents currently held by an editing lock, with who holds each and
     * when it expires on its own (epoch milliseconds). Each entry names its
     * document, the document's project and the holder, null for whichever is
     * gone. Admin only.
     * @returns {Promise<{entries: Array<{documentId: string, documentName: string | null,
     *   projectId: string | null, projectName: string | null, userId: string,
     *   userName: string | null, expiresAt: number}>}>}
     */
    locks: () => client._request("GET", "/api/v1/admin/locks"),
    /**
     * Drop the lock on a document whoever holds it. Idempotent. For a client
     * that went away without releasing one. Admin only.
     * @param {string} documentId - The document ID
     * @returns {Promise<{result: string}>}
     */
    releaseLock: (documentId) =>
      client._request("DELETE", apiPath`/api/v1/admin/locks/${documentId}`, {
        outOfBand: true,
      }),
    /**
     * Live login and invite rate-limit buckets: the address, the account
     * where there is one, failures inside the window, the limit, and whether
     * it is currently blocking. Admin only.
     * @returns {Promise<RateLimitSnapshot>}
     */
    rateLimits: () => client._request("GET", "/api/v1/admin/rate-limits"),
    /**
     * Forget recorded rate-limit failures. With `ip`, clears that address,
     * narrowed to one account with `userId`. With neither, clears every
     * bucket. Only ever unblocks. Admin only.
     * @param {object} [opts]
     * @param {string} [opts.ip] - Clear only this address
     * @param {string} [opts.userId] - Narrow to one account on that address
     * @returns {Promise<{result: string}>}
     */
    clearRateLimits: ({ ip, userId } = {}) =>
      client._request("DELETE", "/api/v1/admin/rate-limits", {
        outOfBand: true,
        queryParams: { ip, "user-id": userId },
      }),
    /**
     * What the server has logged, structured and filtered, from an in-memory
     * buffer kept whether or not a log file is configured. `requests` is one
     * entry per HTTP request (method, path, status, duration, and who made
     * it), `events` is everything else, with a stack trace where there was
     * one. They are buffered separately so a burst of requests cannot evict
     * an error. Both come newest first, `matched` counts what passed the
     * filters, and request `stats` describe the filtered set. Covers Plaid's
     * own log stream since the last restart: for library messages and older
     * history, see `logFile`. Admin only.
     * @param {object} [opts]
     * @param {number} [opts.limit] - Max entries per kind (default 200, max 2000)
     * @param {string} [opts.q] - Substring of any field, case-insensitive
     * @param {string} [opts.level] - Minimum level for events, e.g. "warn"
     * @param {string} [opts.status] - "2xx".."5xx", an exact code, or "failures"
     * @param {string} [opts.user] - Only requests made by this account
     * @param {string} [opts.method] - Only requests with this HTTP method
     * @returns {Promise<LiveLog>}
     */
    logs: ({ limit, q, level, status, user, method } = {}) =>
      client._request("GET", "/api/v1/admin/logs", {
        queryParams: { limit, q, level, status, user, method },
      }),
    /**
     * The tail of the configured log file, as text lines. The only place
     * third-party library messages and anything from before the last restart
     * can be read. Resolves with an `error` string instead of lines when no
     * log file is configured or it does not exist yet. Admin only.
     * @param {object} [opts]
     * @param {number} [opts.lines] - How many lines (default 200, max 2000)
     * @returns {Promise<{file: (string|null), lines: string[], error?: string}>}
     */
    logFile: ({ lines } = {}) =>
      client._request("GET", "/api/v1/admin/logs/file", {
        queryParams: { lines },
      }),
    /**
     * Private user-data entries across every account, each carrying its
     * `userId`. `/users/:userId/data` has always been owner-or-admin; this
     * is the same reach across accounts at once. Transparently follows
     * pagination cursors and returns the full flat array. Admin only.
     *
     * Narrow with `prefix` (the literal head of a key) and/or `pattern`, a
     * GLOB over the whole key (`*` any run, `?` one character) — the way to
     * ask for a key convention identified by a segment in the middle, e.g.
     * `igt:assistant:*:meta:*`. Values come only with `includeValues`, and
     * are recased like any other body (see `userData.put`).
     * @param {object} [opts]
     * @param {string} [opts.prefix] - Only keys starting with this
     * @param {string} [opts.pattern] - Only keys matching this GLOB
     * @param {boolean} [opts.includeValues] - Also return each entry's value
     * @returns {Promise<AdminUserDataEntry[]>}
     */
    userData: ({ prefix, pattern, includeValues } = {}) =>
      listAll(client, "/api/v1/admin/user-data", {
        query: {
          prefix,
          pattern,
          "include-values": includeValues,
        },
      }),
    /**
     * One page of private user-data entries across accounts, ordered by
     * (user, key). Admin only.
     * @param {object} [opts]
     * @param {string} [opts.prefix] - Only keys starting with this
     * @param {string} [opts.pattern] - Only keys matching this GLOB
     * @param {boolean} [opts.includeValues] - Also return each entry's value
     * @param {number} [opts.limit] - Page size (1..1000; server default 100)
     * @param {string} [opts.cursor] - Opaque cursor from a previous page
     * @returns {Promise<Page<AdminUserDataEntry>>}
     */
    userDataPage: ({ prefix, pattern, includeValues, limit, cursor } = {}) =>
      listPage(client, "/api/v1/admin/user-data", {
        limit,
        cursor,
        query: {
          prefix,
          pattern,
          "include-values": includeValues,
        },
      }),
    /**
     * How much private user data each account holds: one entry per account
     * with any, with how many entries and their total size in bytes (the
     * stored JSON, UTF-8). Assistant conversations and their attachments are
     * kept there. Admin only.
     * @returns {Promise<UserDataSize[]>}
     */
    userDataSizes: async () =>
      (await client._request("GET", "/api/v1/admin/user-data/sizes")).entries,
    /**
     * Every project's assistant jobs, newest first, each as a project's job
     * list gives it (no documents, no report, `documentCount`) with
     * `projectName`, the name of its project. Transparently follows
     * pagination cursors and returns the full flat array. Admin only.
     * @returns {Promise<import("./types.js").Job[]>}
     */
    jobs: () => listAll(client, "/api/v1/admin/jobs"),
    /**
     * One page of every project's assistant jobs, newest first. Admin only.
     * @param {object} [opts]
     * @param {number} [opts.limit] - Page size (1..1000; server default 100)
     * @param {string} [opts.cursor] - Opaque cursor from a previous page
     * @returns {Promise<import("./types.js").Page<import("./types.js").Job>>}
     */
    jobsPage: ({ limit, cursor } = {}) =>
      listPage(client, "/api/v1/admin/jobs", { limit, cursor }),
  };
}

/** @param {import("./client.js").PlaidClient} client */
export function auditApi(client) {
  return {
    /**
     * The audit log across every project, oldest first. Same fold, window
     * and op-type filter as the per-project read, with the entity scope
     * dropped. Admin only. Transparently follows pagination cursors and
     * returns the full flat array.
     * @param {object} [opts]
     * @param {string} [opts.startTime] - Only operations at or after this instant
     * @param {string} [opts.endTime] - Only operations at or before this instant
     * @param {string[]|string} [opts.opTypes] - Only these op types (e.g.
     *   `['span-layer/create']`). An entry appears when one of its operations
     *   matches, carrying only the ones that did.
     * @param {string[]|string} [opts.kinds] - Only the entries of operations
     *   of these kinds (e.g. `['review']`), each whole
     * @returns {Promise<AuditEntry[]>}
     */
    list: ({ startTime, endTime, opTypes, kinds } = {}) =>
      listAll(client, "/api/v1/audit", {
        query: auditQuery({ startTime, endTime, opTypes, kinds }),
      }),
    /**
     * Fetch a single page of the instance-wide audit log. Admin only.
     * @param {object} [opts]
     * @param {string} [opts.startTime] - Only entries at or after this instant
     * @param {string} [opts.endTime] - Only entries at or before this instant
     * @param {string[]|string} [opts.opTypes] - Only these op types
     * @param {OperationKind[]|string} [opts.kinds] - Only the entries of operations of these kinds, each whole
     * @param {"asc"|"desc"} [opts.order] - "desc" pages newest-first, which
     *   is what a feed wants. A cursor belongs to the direction that made it.
     * @param {number} [opts.limit] - Page size (1..1000; server default 100)
     * @param {string} [opts.cursor] - Opaque cursor from a previous page
     * @param {number} [opts.opsLimit] - Keep only each entry's oldest N
     *   operations in `ops` (1..1000). `opCount` on every entry says how
     *   many it has
     * @param {string} [opts.entryId] - Read only this entry, not a page. An
     *   operation's id inside an entry reads that operation alone, its `partOf`
     *   naming the entry
     * @returns {Promise<Page<AuditEntry>>}
     */
    listPage: ({ startTime, endTime, opTypes, kinds, order, limit, cursor, opsLimit, entryId } = {}) =>
      listPage(client, "/api/v1/audit", {
        limit,
        cursor,
        query: auditQuery({ startTime, endTime, opTypes, kinds, order, opsLimit, entryId }),
      }),
    /**
     * Async-iterate the instance-wide audit log page by page. Admin only.
     * @param {object} [opts]
     * @param {string} [opts.startTime] - Only entries at or after this instant
     * @param {string} [opts.endTime] - Only entries at or before this instant
     * @param {string[]|string} [opts.opTypes] - Only these op types
     * @param {OperationKind[]|string} [opts.kinds] - Only the entries of operations of these kinds, each whole
     * @param {number} [opts.pageSize] - Per-request page size
     * @returns {AsyncGenerator<AuditEntry[]>}
     */
    iterPages: ({ startTime, endTime, opTypes, kinds, pageSize } = {}) =>
      iterPages(client, "/api/v1/audit", {
        pageSize,
        query: auditQuery({ startTime, endTime, opTypes, kinds }),
      }),
    /**
     * What one audit entry changed, row by row: every row of a document or a
     * vocabulary its operations wrote, with the row just before the entry's
     * first write to it (`before`, absent when the entry made it) and just
     * after its last (`after`, absent when the entry deleted it), each the
     * entity a document or vocabulary read serves. `changedSince` says an
     * operation after the entry changed the row, `changedBetween` that one
     * outside it did between the entry's first and last write. A row that
     * shows the same before and after is left out, and so is a row of a
     * document or vocabulary the caller cannot read. Follows every page.
     * @param {string} entryId - An entry's `id` (a group, a batch or one operation), or an
     *   operation's id inside one, for what that operation alone changed
     * @param {object} [opts]
     * @param {string} [opts.documentId] - Only the rows of this document
     * @param {string} [opts.vocabLayerId] - Only the rows of this vocabulary
     * @returns {Promise<AuditRowChange[]>}
     */
    changes: (entryId, { documentId, vocabLayerId } = {}) =>
      listAll(client, apiPath`/api/v1/audit/entries/${entryId}/changes`, {
        query: { "document-id": documentId, "vocab-layer-id": vocabLayerId },
      }),
    /**
     * One page of the same rows, in a fixed order that later writes do not
     * disturb. With `ceiling`, the first page (no `cursor`) also has `over`:
     * whether the entry wrote more than `ceiling` rows there in documents and
     * vocabularies the caller may read, counted before the rows that show no
     * change are left out, so a reader can stop at the first page of an entry
     * too large to show.
     * @param {string} entryId - An entry's `id`, or an operation's id inside one
     * @param {object} [opts]
     * @param {string} [opts.documentId] - Only the rows of this document
     * @param {string} [opts.vocabLayerId] - Only the rows of this vocabulary
     * @param {number} [opts.limit] - Page size (1..1000; server default 100)
     * @param {string} [opts.cursor] - Opaque cursor from a previous page
     * @param {number} [opts.ceiling] - A row count the first page says the entry is `over` or not
     * @returns {Promise<Page<AuditRowChange> & {over?: boolean}>}
     */
    changesPage: (entryId, { documentId, vocabLayerId, limit, cursor, ceiling } = {}) =>
      listPage(client, apiPath`/api/v1/audit/entries/${entryId}/changes`, {
        limit,
        cursor,
        query: { "document-id": documentId, "vocab-layer-id": vocabLayerId, ceiling },
      }),
    /**
     * Undo one audit entry, as one operation: every row it wrote is put back
     * as it was just before it, in its documents and its vocabularies
     * together. A row it made is deleted, one it deleted comes back under its
     * old id, one it changed is set back. A row someone wrote since, built
     * on, or that cannot come back is left as it is and listed under
     * `skipped` with its reason (`changed-since`, `changed-between`,
     * `not-permitted`, `locked`, `not-undone`, `built-on`, `needs`,
     * `text-changed-since`, `name-taken`, `place-taken`, `does-not-fit`,
     * `value-not-allowed`). A row in a document or vocabulary the caller
     * cannot read is neither counted nor listed. Changes to a project, its layers, a
     * vocabulary's name or settings, users and memberships are not undone:
     * `notUndone` lists the entry's operations that made them. Undoing an
     * entry again finds nothing left and writes nothing. The undo is itself an
     * entry (`operation`), so it can be undone in turn, except a job's undo
     * (`jobs.undo`), which is final: its entry or operation is refused 422
     * with code `job-undo-final`, dry or not, and nothing is written.
     * Maintainers only, row
     * by row: a row of a document needs its project's maintainer, an entry
     * its vocabulary's home's. It holds the write lock for its whole run,
     * as a batch does, so it waits as long as a batch (`batchTimeout`), and
     * a lost answer is sent again under its Idempotency-Key, which answers
     * the stored summary and undoes nothing twice.
     * @param {string} entryId - An entry's `id`: a group, a batch or one operation
     * @param {object} [opts]
     * @param {boolean} [opts.dryRun] - Write nothing and say what would be done
     * @param {string} [opts.documentId] - Only the rows of this document
     * @param {string} [opts.vocabLayerId] - Only this vocabulary's entries and
     *   the links that name one of them
     * @returns {Promise<AuditUndoSummary>}
     */
    undo: (entryId, { dryRun, documentId, vocabLayerId } = {}) =>
      client._request("POST", apiPath`/api/v1/audit/entries/${entryId}/undo`, {
        queryParams: {
          "dry-run": dryRun ? "true" : undefined,
          "document-id": documentId,
          "vocab-layer-id": vocabLayerId,
        },
        timeout: client.batchTimeout,
        // An entry of its own, never part of a logical operation the page has
        // open: joined, History would fold it into that edit, and it would
        // take a key from that operation's seed.
        noOperation: true,
      }),
    /**
     * Undo several audit entries as ONE operation (`undo`'s summary, with
     * `entries` in place of `entry`): the rows of all of them, each put back
     * as it was before the earliest of them wrote it. Its dry run is exact
     * where one undo per entry is not (each would see the others' rows as
     * built on). The same access row by row and the same limit over all the
     * rows (413). A job is undone with `jobs.undo`. A list naming a job's
     * undo is refused whole, 422 `job-undo-final`.
     * @param {string[]} entryIds - The entries' ids
     * @param {object} [opts]
     * @param {boolean} [opts.dryRun] - Write nothing and say what would be done
     * @returns {Promise<AuditUndoSummary>}
     */
    undoEntries: (entryIds, { dryRun } = {}) =>
      client._request("POST", "/api/v1/audit/undo", {
        body: { entries: entryIds },
        queryParams: { "dry-run": dryRun ? "true" : undefined },
        timeout: client.batchTimeout,
        noOperation: true,
      }),
    /**
     * Per-user activity counts. `changes` is the number of logical actions,
     * folded the way the audit feed folds them, so one "Confirm word
     * analysis" counts once however many rows it wrote; `operations` is the
     * unfolded row count. Only users who did something appear — subtract
     * from the roster you already hold to find the ones who did not.
     *
     * With `projectId`, scoped to that project and open to its maintainers.
     * Without one, instance-wide and admin only.
     * @param {object} [opts]
     * @param {string} [opts.projectId] - Scope to one project
     * @param {string} [opts.userId] - Only this person's row
     * @param {string} [opts.startTime] - Only count at or after this instant
     * @param {string} [opts.endTime] - Only count at or before this instant
     * @param {boolean} [opts.daily] - Also return `byDay`, a list of
     *   `{date, changes}` per user, oldest first, at the cost of a second
     *   grouped scan
     * @returns {Promise<ActivityTallyRow[]>}
     */
    tally: async ({ projectId, userId, startTime, endTime, daily } = {}) => {
      const path = projectId
        ? apiPath`/api/v1/projects/${projectId}/audit/tally`
        : "/api/v1/audit/tally";
      const result = await client._request("GET", path, {
        queryParams: {
          "user-id": userId,
          "start-time": startTime,
          "end-time": endTime,
          daily,
        },
      });
      return result.entries;
    },
  };
}

/** @param {import("./client.js").PlaidClient} client */
export function announcementsApi(client) {
  return {
    /**
     * List announcements, newest first, each with `read` and `readAt` for
     * the caller. Leaves out those whose `expiresAt` has passed unless
     * `includeExpired`. Transparently follows pagination cursors and
     * returns the full flat array. Any signed-in user.
     * @param {object} [opts]
     * @param {boolean} [opts.includeExpired] - Include expired announcements too
     * @returns {Promise<Announcement[]>}
     */
    list: ({ includeExpired } = {}) =>
      listAll(client, "/api/v1/announcements", {
        query: { "include-expired": includeExpired },
      }),
    /**
     * Fetch a single page of announcements, newest first.
     * @param {object} [opts]
     * @param {number} [opts.limit] - Page size (1..1000; server default 100)
     * @param {string} [opts.cursor] - Opaque cursor from a previous page
     * @param {boolean} [opts.includeExpired] - Include expired announcements too
     * @returns {Promise<Page<Announcement>>}
     */
    listPage: ({ limit, cursor, includeExpired } = {}) =>
      listPage(client, "/api/v1/announcements", {
        limit,
        cursor,
        query: { "include-expired": includeExpired },
      }),
    /**
     * Async-iterate announcements page by page, newest first; yields each
     * page's entries array.
     * @param {object} [opts]
     * @param {number} [opts.pageSize] - Per-request page size
     * @param {boolean} [opts.includeExpired] - Include expired announcements too
     * @returns {AsyncGenerator<Announcement[]>}
     */
    iterPages: ({ pageSize, includeExpired } = {}) =>
      iterPages(client, "/api/v1/announcements", {
        pageSize,
        query: { "include-expired": includeExpired },
      }),
    /**
     * Read one announcement, expired or not, with the caller's read state.
     * @param {string} id - The announcement id
     * @returns {Promise<Announcement>}
     */
    get: (id) => client._request("GET", apiPath`/api/v1/announcements/${id}`),
    /**
     * Post an announcement to every user of the server. Admin only. Not
     * audited, so it never joins an open operation.
     * @param {string} title - Plain text (1..200 characters)
     * @param {string} body - Markdown (1..20000 characters)
     * @param {object} [opts]
     * @param {boolean} [opts.important] - Ask the apps to show it in a dialog once per user
     * @param {string | null} [opts.expiresAt] - An ISO-8601 instant after which the list leaves it out, null for never
     * @param {string} [opts.id] - The new announcement's id, minted by the caller (see uuidv7)
     * @returns {Promise<Announcement>}
     */
    create: (title, body, { important, expiresAt, id } = {}) =>
      client._request("POST", "/api/v1/announcements", {
        noOperation: true,
        body: bodyOf({ id, title, body, important, "expires-at": expiresAt }),
      }),
    /**
     * Change an announcement. Admin only. A field left out is unchanged,
     * and `expiresAt: null` clears the expiry. Read state is kept.
     * @param {string} id - The announcement id
     * @param {object} fields
     * @param {string} [fields.title] - The new title
     * @param {string} [fields.body] - The new Markdown body
     * @param {boolean} [fields.important] - Whether the apps show it in a dialog
     * @param {string | null} [fields.expiresAt] - A new expiry, or null to clear it
     * @returns {Promise<Announcement>}
     */
    update: (id, { title, body, important, expiresAt } = {}) =>
      client._request("PATCH", apiPath`/api/v1/announcements/${id}`, {
        noOperation: true,
        body: bodyOf({ title, body, important, "expires-at": expiresAt }),
      }),
    /**
     * Delete an announcement and every user's read state for it. Admin only.
     * @param {string} id - The announcement id
     * @returns {Promise<void>}
     */
    delete: (id) =>
      client._request("DELETE", apiPath`/api/v1/announcements/${id}`, { noOperation: true }),
    /**
     * Mark an announcement read for the caller. The first call records the
     * time, and calling it again changes nothing. Resolves to the
     * announcement.
     * @param {string} id - The announcement id
     * @returns {Promise<Announcement>}
     */
    markRead: (id) =>
      client._request("POST", apiPath`/api/v1/announcements/${id}/read`, { noOperation: true }),
  };
}

// A notice's `data` is the sender's own object, passed verbatim like
// `metadata`, so its keys read the same in every client. The rest of the
// notice is re-cased as usual. Anything else (a batch's `{batched: true}`)
// is passed on as it came.
const noticeOf = (raw) => {
  if (!raw || typeof raw !== "object" || !("notification/data" in raw)) return raw;
  const { "notification/data": data = null, ...rest } = raw;
  return { ...transformResponse(rest), data };
};

const noticePageOf = (raw) =>
  raw && Array.isArray(raw.entries)
    ? { ...transformResponse({ ...raw, entries: [] }), entries: raw.entries.map(noticeOf) }
    : transformResponse(raw);

/** @param {import("./client.js").PlaidClient} client */
export function notificationsApi(client) {
  const path = "/api/v1/notifications";
  return {
    /**
     * List the caller's notices, newest first, each with `read` and
     * `readAt`. Transparently follows pagination cursors and returns the
     * full flat array. A person keeps their 100 newest.
     * @returns {Promise<Notification[]>}
     */
    list: () => listAll(client, path, { decode: noticePageOf }),
    /**
     * Fetch a single page of the caller's notices, newest first. The page
     * also carries `unreadCount`, how many of all the caller's notices are
     * unread.
     * @param {object} [opts]
     * @param {number} [opts.limit] - Page size (1..1000; server default 100)
     * @param {string} [opts.cursor] - Opaque cursor from a previous page
     * @returns {Promise<NotificationPage>}
     */
    listPage: ({ limit, cursor } = {}) =>
      listPage(client, path, { limit, cursor, decode: noticePageOf }),
    /**
     * Async-iterate the caller's notices page by page, newest first; yields
     * each page's entries array.
     * @param {object} [opts]
     * @param {number} [opts.pageSize] - Per-request page size
     * @returns {AsyncGenerator<Notification[]>}
     */
    iterPages: ({ pageSize } = {}) => iterPages(client, path, { pageSize, decode: noticePageOf }),
    /**
     * Mark one of the caller's notices read. The first call records the
     * time, and calling it again changes nothing. Resolves to the notice.
     * Another person's notice is 404.
     * @param {string} id - The notification id
     * @returns {Promise<Notification>}
     */
    markRead: (id) =>
      client
        ._request("POST", apiPath`/api/v1/notifications/${id}/read`, {
          noOperation: true,
          skipResponseTransform: true,
        })
        .then(noticeOf),
    /**
     * Mark every notice of the caller read. Resolves to `{count}`, how many
     * were unread.
     * @returns {Promise<{count: number}>}
     */
    markAllRead: () =>
      client._request("POST", "/api/v1/notifications/read-all", { noOperation: true }),
    /**
     * Delete one of the caller's notices. Another person's notice is 404.
     * @param {string} id - The notification id
     * @returns {Promise<void>}
     */
    delete: (id) =>
      client._request("DELETE", apiPath`/api/v1/notifications/${id}`, { noOperation: true }),
  };
}
