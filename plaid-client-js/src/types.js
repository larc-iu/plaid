/**
 * The shapes the Plaid API answers with and takes, as JSDoc typedefs, for
 * editors and for the declarations `npm run types` generates (types.d.ts).
 * The package root re-exports every one of them. No runtime code.
 */

/**
 * @typedef {import("./textEdits.js").TextEditOp} TextEditOp
 * @typedef {import("./textEdits.js").TextGap} TextGap
 * @typedef {import("./metadataOps.js").MetadataOp} MetadataOp
 * @typedef {import("./constraints.js").LayerConstraint} LayerConstraint
 * @typedef {import("./constraints.js").ConstraintWriteOptions} ConstraintWriteOptions
 * @typedef {import("./constraints.js").ConstraintViolation} ConstraintViolation
 * @typedef {import("./requester.js").Requester} Requester
 * @typedef {import("./batchRef.js").BatchRef} BatchRef
 * @typedef {import("./serviceSchema.js").ServiceParam} ServiceParam
 * @typedef {import("./serviceSchema.js").ServiceInfo} ServiceInfo
 * @typedef {import("./serviceSchema.js").DiscoveredService} DiscoveredService
 * @typedef {import("./services.js").ResponseHelper} ResponseHelper
 * @typedef {import("./services.js").ServiceRegistration} ServiceRegistration
 * @typedef {import("./services.js").ServiceStatusEvent} ServiceStatusEvent
 * @typedef {import("./client.js").PlaidClient["operationGroups"]} OperationGroupsBundle
 */

/**
 * A single page of a cursor-paginated collection.
 * @template [T=any]
 * @typedef {{entries: T[], nextCursor: string | null}} Page
 */

/**
 * Client options.
 * @typedef {object} PlaidClientOptions
 * @property {number | null} [timeout] Per-request timeout in ms (default
 *   30000, 0 or null disables it).
 * @property {number | null} [batchTimeout] Timeout for batch submissions in
 *   ms (default 180000, 0 or null disables it). Aborting a batch does NOT
 *   stop the server, which keeps running the transaction and holding the
 *   write lock. Defaults to `timeout` when that is given and this is not.
 * @property {number[]} [retryDelaysMs] Delays in ms before sending a keyed
 *   write again when its answer was lost (no response, 502 or 504). Default
 *   [1000, 3000, 9000].
 * @property {((error: Error) => void) | null} [onAuthError] Fired once when
 *   a request returns HTTP 401 (missing, expired or invalid token). 403 does
 *   NOT trigger it.
 */

/**
 * What kind of operation a logical-operation group is (`?group-kind=`).
 * @typedef {"assistant-plan" | "service-run" | "import" | "bulk-edit"
 *   | "guess-adoption" | "repair" | "review" | "job"} OperationKind
 */

/**
 * Idempotency-Key seed for an operation run more than once (`client.keySeed()`).
 * With `every`, a keyed request that joins no operation (a comment) takes the
 * next key too.
 * @typedef {{seed: string, stamps: Map<number, number | null>, every?: boolean}} KeySeed
 */

/**
 * A batch: the client's bundles, on which every write of project data queues
 * until `submit()`. See `PlaidClient.batch()`. `submit()` resolves to one
 * result per operation, in order. `ref(opIndex, index)` stands for the id a
 * queued operation will create, in the body of a later write on this batch.
 * @typedef {import("./client.js").PlaidClient & {
 *   readonly client: import("./client.js").PlaidClient,
 *   readonly operations: Array<{path: string, method: string, body?: any}>,
 *   submit(): Promise<any[]>,
 *   abort(): void,
 *   ref(opIndex?: number, index?: number): BatchRef,
 * }} PlaidBatch
 */

/**
 * Options for a single page of any audit log. `kinds` keeps only the entries
 * of operations of these kinds, each whole. `order: "desc"` pages newest
 * first, and a cursor belongs to the direction that made it. `opsLimit` keeps
 * only each entry's oldest N operations in `ops` (1..1000), and every entry
 * has `opCount`. `entryId` reads only that entry rather than a page.
 * @typedef {object} AuditPageOptions
 * @property {string} [startTime]
 * @property {string} [endTime]
 * @property {string[] | string} [opTypes]
 * @property {OperationKind[] | string} [kinds]
 * @property {"asc" | "desc"} [order]
 * @property {number} [limit]
 * @property {string} [cursor]
 * @property {number} [opsLimit]
 * @property {string} [entryId]
 */

/**
 * What `vocabLayers.restoreItem` did, or with `dryRun` would do.
 * @typedef {object} VocabItemRestoreSummary
 * @property {boolean} inserted The entry was gone and came back under its old id.
 * @property {boolean} form A living entry's form was set back.
 * @property {boolean} metadata A living entry's fields were set back.
 * @property {number} total 0 when nothing changes.
 */

/**
 * One private data entry. `version` is raised by one on every write of the
 * entry, and a new entry is 1.
 * @typedef {{key: string, updatedAt: string, version: number, value?: any}} UserDataEntry
 */

/** @typedef {UserDataEntry & {userId: string}} AdminUserDataEntry */

/**
 * How much private user data one account holds (`admin.userDataSizes`).
 * @typedef {{userId: string, entries: number, bytes: number}} UserDataSize
 */

/**
 * One user's activity over a scope and window (`audit.tally`).
 * @typedef {object} ActivityTallyRow
 * @property {{id: string, displayName?: string}} user
 * @property {number} operations
 * @property {number} changes
 * @property {number} delegatedChanges - Of `changes`, how many a job or a service made for the person (on a delegated token)
 * @property {number} documents
 * @property {string} firstTs
 * @property {string} lastTs
 * @property {Array<{date: string, changes: number}>} [byDay]
 */

/**
 * What a constraint repair did in one document.
 * @typedef {{document: string, constraint: string, deleted: number, joined: number}} ConstraintRepair
 */

/**
 * A value-set rule as `refusedValues` takes it: the list, the characters a
 * value is split on, and whether every part (`"all"`, the default) or only
 * the first must be listed.
 * @typedef {{values: string[], delimiters?: string, parts?: "all" | "first"}} ValueSetRule
 */

/**
 * What a value-set rule would refuse in a layer's stored values: how many,
 * how many distinct, and the most frequent with the parts not listed.
 * @typedef {object} RefusedValues
 * @property {number} count
 * @property {number} valueCount
 * @property {Array<{value: any, parts: string[], count: number}>} values
 */

/**
 * Entities that can carry a comment.
 * @typedef {"document" | "text" | "token" | "span" | "relation" | "vocab-item"} CommentableType
 */

/**
 * One comment. `projectId` and `documentId` are null for a comment on a
 * vocabulary entry, and `vocabLayerId` is set only for one. `anchorLabel` is
 * what the comment is about, in words, captured when it was posted: a
 * comment outlives its anchor. `edited` is true once the body has been
 * rewritten since it was posted.
 * @typedef {object} Comment
 * @property {string} id
 * @property {string | null} projectId
 * @property {string | null} documentId
 * @property {string | null} vocabLayerId
 * @property {CommentableType} entityType
 * @property {string} entityId
 * @property {string | null} anchorLabel
 * @property {string} authorId
 * @property {string} body
 * @property {string} createdAt
 * @property {string} updatedAt
 * @property {boolean} edited
 */

/**
 * One entry in a project's annotation manual. `body` is present on a single
 * read and on a list made with `includeBodies`, `bodyChars` on a list made
 * without. `pinned`: the assistant is given this one in full on every turn.
 * @typedef {object} Guideline
 * @property {string} id
 * @property {string} projectId
 * @property {string} title
 * @property {string} [body]
 * @property {number} [bodyChars]
 * @property {boolean} pinned
 * @property {string} createdAt
 * @property {string} updatedAt
 */

/**
 * One file a project holds. `type` is the media type the server read from the
 * file, `size` its bytes, `sha256` their hash in hex, and `createdBy` a user
 * id. `document` is there when the file is that document's recording, and
 * `duration` is a recording's length in seconds, when the server could read it.
 * @typedef {object} ProjectFile
 * @property {string} id
 * @property {string} project
 * @property {string} name
 * @property {string} type
 * @property {number} size
 * @property {string} sha256
 * @property {string} createdBy
 * @property {string} createdAt
 * @property {{id: string, name: string}} [document]
 * @property {number} [duration]
 */

/**
 * A message a server admin posted to every user. `body` is Markdown.
 * `important`: the apps show it in a dialog once per user. `expiresAt` is
 * null for one that never expires. `read` and `readAt` are the caller's own
 * read state.
 * @typedef {object} Announcement
 * @property {string} id
 * @property {string} title
 * @property {string} body
 * @property {boolean} important
 * @property {string | null} expiresAt
 * @property {string} createdAt
 * @property {string} createdBy
 * @property {string} updatedAt
 * @property {boolean} read
 * @property {string | null} readAt
 */

/**
 * A notice to one person, shown in the bell. `kind` is the sender's short
 * name for what happened, which an app may render itself from `data`.
 * `title` and `body` are plain text. `link` is a path inside the apps.
 * `projectName` is the name of `project` now. `read` and `readAt` are the
 * person's own read state.
 * @typedef {object} Notification
 * @property {string} id
 * @property {string} recipient
 * @property {string | null} project
 * @property {string | null} projectName
 * @property {string} kind
 * @property {string} title
 * @property {string | null} body
 * @property {string | null} link
 * @property {object | null} data
 * @property {string} createdAt
 * @property {string} createdBy
 * @property {boolean} read
 * @property {string | null} readAt
 */

/**
 * One page of a person's notices, with how many of all their notices are
 * unread.
 * @typedef {{entries: Notification[], nextCursor: string | null, unreadCount: number}} NotificationPage
 */

/**
 * A document's row of a job, in the job's order. `name` is the document's
 * name now, null once it is deleted. `counts` holds `translations`,
 * `refreshed`, `words`, `links`, `entries`, `changed`, `proposed`,
 * `analyzed`, `changes`, `deletions`, `repeated`, `peoplesValuesChanged`
 * and `textChanges`.
 * `lastSentence` is the cursor, the id of the last sentence the
 * job finished.
 * @typedef {object} JobDocument
 * @property {string} documentId
 * @property {string | null} [name]
 * @property {number} position
 * @property {"waiting" | "working" | "deferred" | "done" | "in-use" | "gone" | "not-reached"} state
 * @property {number | null} sentences
 * @property {number | null} targets
 * @property {number | null} done
 * @property {string | null} lastSentence
 * @property {number} defers
 * @property {Record<string, number>} counts
 * @property {JobSkipped[]} skipped
 * @property {string | null} glossGroup
 * @property {string | null} harmonizeGroup
 * @property {string} updatedAt
 */

/**
 * A sentence a job passed over: `sentence` as the job read it (`s12`), its
 * id, why (`too-long`, `failed`, `changed`, `interrupted`: the job's write
 * there was cut off and nothing of it is there now) and, for `failed`, how
 * (`budget`, `context`, `output`, `repeating`, `refused`: the model's provider
 * refused the call).
 * @typedef {object} JobSkipped
 * @property {string} sentence
 * @property {string} sentenceId
 * @property {"too-long" | "failed" | "changed" | "interrupted"} reason
 * @property {"budget" | "context" | "output" | "repeating" | "refused" | null} kind
 */

/**
 * A place still blank of what a job fills, in a sentence it worked: a word
 * (`ref` `s3.w2` as the job read it, `begin` its offset, `form` its
 * spelling) or a sentence (`ref` `s3`, `begin` and `form` null), in the
 * sentence `sentenceId`. `targets` names what of the job's plan it is blank
 * for (segmentation, or a field's name).
 * @typedef {object} JobLeft
 * @property {string} ref
 * @property {string} sentenceId
 * @property {number | null} begin
 * @property {string | null} form
 * @property {string[]} targets
 */

/**
 * What a worker sets on a document's row (`jobs.updateDocument`). A field
 * left out is left as it is.
 * @typedef {object} JobDocumentFields
 * @property {JobDocument["state"]} [state]
 * @property {number | null} [sentences]
 * @property {number | null} [targets]
 * @property {number | null} [done]
 * @property {string | null} [lastSentence]
 * @property {number} [defers]
 * @property {Record<string, number>} [counts]
 * @property {JobSkipped[]} [skipped]
 * @property {string | null} [glossGroup]
 * @property {string | null} [harmonizeGroup]
 */

/**
 * The report a job's worker stores when the job ends (the core manual,
 * "Jobs"). Its lists are cut at 500 entries, and each `...More` count says
 * how many were left out. `stopped` is `"without-worker"` on the report core
 * writes itself, for a job stopped while no worker held it.
 * @typedef {object} JobReport
 * @property {string} state
 * @property {string | null} reason
 * @property {string | null} instructions
 * @property {string} startedBy
 * @property {string | null} model
 * @property {string | null} startedAt
 * @property {string | null} finishedAt
 * @property {number | null} pausedForPeopleS
 * @property {number | null} pausedForModelS
 * @property {"without-worker" | null} stopped
 * @property {Record<string, number>} totals
 * @property {Array<{documentId: string, name: string | null, state: string, sentences: number | null, targets: number | null, done: number | null, counts: Record<string, number>, skipped: JobSkipped[], glossGroup: string | null, harmonizeGroup: string | null, left?: JobLeft[], leftMore?: number, leftUnread?: boolean}>} documents
 * @property {{changed: object[], left: object[], changedMore: number, leftMore: number}} harmonize
 * @property {{created: object[], unlinked: object[], createdMore: number, unlinkedMore: number, lexicons: string[]}} entries
 * @property {string | null} [summary] the final context's prose
 * @property {object | null} [plan] the job's plan; its `fillsNames`, what the plan fills by the names the project
 *   gives its targets (an empty list for a plan that fills nothing, absent for a plan that names no fills)
 * @property {object[]} [proposed] changes the job proposed, with `proposedMore`
 * @property {object[]} [notes] each piece's note, with `notesMore`
 * @property {object[]} [tables] tables the job's code made, with `tablesMore`
 *   A document's `left` and `leftMore`: the places the job left blank, each a word, a morpheme or a sentence
 *   field with the targets it is blank for (absent from a report core writes, and where nothing was counted:
 *   a plan that fills nothing, a document deleted or unread). A document's `leftUnread`: true when its blanks
 *   could not be read for the report (then no `left`, and its `counts` hold no `left`, `notReached` or
 *   `blank`). Its `counts.blank`: per thing the job fills, `{target, unit, left, notReached, skipped}`, how many
 *   places (a word, a morpheme or a sentence, `unit`) are still blank in the sentences it worked, in those it
 *   did not reach (a document it never reached too) and in those it skipped, the last two counted and never
 *   listed (`totals.blank` sums them). Its `counts.left` and `counts.notReached`: the words and morphemes among
 *   them. Its `counts.leftUnits`: `[{unit, left}]`, the places Left blank lists by unit, the cut ones too. A
 *   document's `refused` and `refusedMore`: the sentences a refusal the job could not follow left,
 *   `{sentence, sentenceId, what, code}`, `code` one of `text`, `shape`, `entry-new`, `entry-gone`, `expression` or null.
 *   A report the worker writes is kept under core's size cap: rows that do not fit are cut from the end of its
 *   lists, tables first, and counted in the list's `...More`.
 */

/**
 * An unattended assistant job. `state` is one of `waiting`, `running`,
 * `stopping` (the active ones) and `done`, `cancelled`, `failed`. `ahead`
 * is, for a waiting job, how many active jobs were started before it on the
 * server. `documents` is left out of a list's entries, which carry
 * `documentCount` instead, and `report` is null until the job ends (and on
 * `jobs.active` and a list).
 * @typedef {object} Job
 * @property {string} id
 * @property {string} project
 * @property {string} app
 * @property {string | null} instructions
 * @property {string} startedBy
 * @property {string | null} startedByName
 * @property {"waiting" | "running" | "stopping" | "done" | "cancelled" | "failed"} state
 * @property {"checking" | "planning" | "working" | "harmonizing" | "reporting" | null} phase
 * @property {string | null} reason
 * @property {string | null} message
 * @property {"people" | "model" | null} waitingFor
 * @property {string | null} currentDocument
 * @property {string | null} cancelledBy
 * @property {string | null} model
 * @property {string} createdAt
 * @property {string | null} startedAt
 * @property {string | null} heartbeatAt
 * @property {string | null} finishedAt
 * @property {number} leaseS
 * @property {boolean} lapsed - Running or stopping with no heartbeat within `leaseS` seconds: its worker has gone silent
 * @property {number | null} ahead
 * @property {Object<string, any>} [setup] - What the job was set up with, as its start sent it (`jobs.create`). Absent for a job started with none
 * @property {JobDocument[]} [documents]
 * @property {number} [documentCount] - On a list's entries: how many documents the job holds
 * @property {string} [projectName] - On the entries of every project's list (`admin.jobs`): the name of its project
 * @property {JobReport | null} [report]
 * @property {boolean} [wrote] - On `jobs.get` only: History holds a change the job wrote (an operation under a group its document rows name), whatever its report counts
 * @property {{operation: string, time: string, user: string}} [undone] - Present while the job stands undone (`jobs.undo`): the undo's operation, its time and who undid it. Absent again once that undo is itself undone
 */

/**
 * How a job analysed words of one form, as its worker records it.
 * `analysis` is the worker's canonical JSON text and `key` its digest, both
 * kept verbatim. `count` is added to the row's.
 * @typedef {object} JobDecision
 * @property {string} form
 * @property {string} key
 * @property {string} analysis
 * @property {number} count
 * @property {string} documentId
 * @property {string} sentenceId
 */

/**
 * A job's decision as stored: its total count and where it was first
 * written.
 * @typedef {object} JobDecisionRow
 * @property {string} form
 * @property {string} key
 * @property {string} analysis
 * @property {number} count
 * @property {string | null} firstDocument
 * @property {string | null} firstSentence
 */

/**
 * What one piece of a job's work did, or its plan, as `jobs.pieces` reads it.
 * @typedef {object} JobPiece
 * @property {string} seq - Its number in the job, six digits, the plan "000000"
 * @property {object} piece - The worker's summary of it, keys re-cased
 */

/**
 * A research-telemetry event type.
 * @typedef {"suggestion.shown" | "suggestion.adopted" | "suggestion.dismissed" | "plan.opened"} ClientEventType
 */

/**
 * One research-telemetry event as the server stores it.
 * @typedef {object} ClientEvent
 * @property {number} id
 * @property {string} projectId
 * @property {string | null} documentId
 * @property {string} userId
 * @property {ClientEventType} type
 * @property {string | null} targetId
 * @property {Record<string, any> | null} data
 * @property {string | null} clientTs
 * @property {string} ts
 */

/**
 * An invite. `kind` is "signup" or "password-reset", `status` "active",
 * "used", "expired", "revoked" or "inactive".
 * @typedef {object} Invite
 * @property {string} id
 * @property {string} kind
 * @property {string} status
 * @property {string} createdBy
 * @property {string} createdAt
 * @property {string} expiresAt
 * @property {number} maxUses
 * @property {number} uses
 * @property {string | null} revokedAt
 * @property {string | null} note
 * @property {string | null} targetUserId
 * @property {boolean} grantAdmin
 * @property {string | null} projectId
 * @property {string | null} projectRole
 */

/**
 * Server limits, as reported by /api/v1/info. An unset limit is absent.
 * `passwordMinLength` is the shortest password the server accepts on any
 * path, `lockExpirationMs` how long a document lock is held before it lapses.
 * `queryBranches` is the most branches a query's `or` and `seq` may expand
 * to, `queryClauseDepth` the deepest its clauses may nest.
 * `projectFilesBytes` is what the files of a project may take together where
 * no admin has set the project's own limit.
 * @typedef {object} ServerLimits
 * @property {number} [mediaFileBytes]
 * @property {number} [projectFilesBytes]
 * @property {number} [jsonBodyBytes]
 * @property {number} [batchOperations]
 * @property {number} [metadataDepth]
 * @property {number} [metadataKeyCount]
 * @property {number} [metadataStringLength]
 * @property {number} [metadataTotalBytes]
 * @property {number} [userDataValueBytes]
 * @property {number} [guidelineTitleLength]
 * @property {number} [guidelineBodyLength]
 * @property {number} [commentBodyLength]
 * @property {number} [announcementTitleLength]
 * @property {number} [announcementBodyLength]
 * @property {number} [passwordMinLength]
 * @property {number} [lockExpirationMs]
 * @property {number} [queryBranches]
 * @property {number} [queryClauseDepth]
 */

/**
 * @typedef {object} ServerHealth
 * @property {boolean} ok
 * @property {string} version
 * @property {number} uptimeMs
 * @property {{dbSizeMb?: number, auditRows?: number, error?: string}} audit
 */

/**
 * @typedef {{ip: string, userId?: string, failures: number, limit: number, blocked: boolean}} RateLimitBucket
 */

/**
 * @typedef {object} RateLimitSnapshot
 * @property {number} windowMs
 * @property {RateLimitBucket[]} logins
 * @property {RateLimitBucket[]} ips
 * @property {RateLimitBucket[]} invites
 */

/**
 * @typedef {object} BackupStatus
 * @property {boolean} enabled
 * @property {string} directory
 * @property {number} retention
 * @property {string} time
 * @property {Array<{name: string, bytes: number, modified: string}>} backups
 * @property {{at: string, ok: boolean, scheduled: boolean}} [lastRun] - How the
 *   last run since the server started ended: when, whether it wrote a backup,
 *   and whether it was the nightly one. Absent before the first run.
 * @property {boolean} [ok]
 */

/**
 * @typedef {object} ServerReport
 * @property {string} version
 * @property {string | null} commit - The commit the build was made from, null
 *   in a run from source.
 * @property {{uptimeMs: number, startedAt: string, java: string, heapUsed: number, heapMax: number}} jvm
 * @property {{path: string | null, bytes: number | null, walBytes: number | null,
 *   slowQueryThresholdMs?: number, journalMode?: string, maxPoolSize?: number,
 *   migrations: {applied: number, latest: string} | null,
 *   tables: Record<string, number | null>}} database
 * @property {{directory: string, files: number, bytes: number, orphans: number, orphanBytes: number,
 *   unclaimed: number, unclaimedBytes: number}} media - What the files folder
 *   holds. `orphans` are deleted files whose content the next start removes.
 *   `unclaimed` are files the database has no record of, never deleted.
 * @property {BackupStatus} backup
 * @property {Record<string, any>} settings
 */

/**
 * The live log. Requests and events are buffered separately, so a burst of
 * requests cannot evict an error. In each, `matched` is how many passed the
 * filters (which may exceed what `entries` holds) and `held` how many are
 * buffered in total. `file` is the configured log file's absolute path, or
 * null when logging to stdout.
 * @typedef {object} LiveLog
 * @property {{entries: object[], matched: number, held: number, capacity: number,
 *   stats: Record<string, number | null>}} requests
 * @property {{entries: object[], matched: number, held: number, capacity: number,
 *   byLevel: Record<string, number>}} events
 * @property {string | null} file
 */

/**
 * An open server-sent-events stream. Once CLOSED, `error` says why: null when
 * this side closed it. A refused stream's error carries the HTTP `status`,
 * and one the server ended is named "StreamClosed".
 * @typedef {object} SSEConnection
 * @property {() => void} close
 * @property {() => SSEStats} getStats
 * @property {number} readyState
 * @property {(Error & {status?: number}) | null} error
 */

/**
 * How an SSE connection has fared so far. `events` counts what arrived by
 * event type ("audit-log", "message", "heartbeat", "connected", "other").
 * @typedef {object} SSEStats
 * @property {number} durationSeconds
 * @property {boolean} isConnected
 * @property {boolean} isClosed
 * @property {string | null} clientId
 * @property {Record<string, number>} events
 * @property {number} readyState
 */

/**
 * A value a span or relation holds: a JSON scalar.
 * @typedef {string | number | boolean | null} AtomicValue
 */

/**
 * What a create answers: the new record's id.
 * @typedef {{id: string}} Created
 */

/**
 * A project. `textLayers` nests its layers in their display order, each
 * with the layers built on it, and `vocabs` lists the vocabularies linked to
 * it: its own (`vocab.project === project.id`) and the ones it borrows.
 * @typedef {object} Project
 * @property {string} id
 * @property {string} name
 * @property {Record<string, any>} config
 * @property {string[]} readers
 * @property {string[]} writers
 * @property {string[]} maintainers
 * @property {ProjectTextLayer[]} textLayers
 * @property {ProjectVocab[]} vocabs
 * @property {FileUsage} [fileUsage] - Absent on a read as of a past time
 */

/**
 * What a project's files take together, its documents' recordings included,
 * and what they may take. `maxBytes` is null for no limit. `ownLimit`: an
 * admin set the limit for this project (`projects.setFilesLimit`), and it is
 * not the server's setting.
 * @typedef {{usedBytes: number, maxBytes: number | null, ownLimit: boolean}} FileUsage
 */

/**
 * @typedef {{id: string, name: string, config: Record<string, any>, tokenLayers: ProjectTokenLayer[]}} ProjectTextLayer
 * @typedef {{id: string, name: string, config: Record<string, any>,
 *   constraints: Record<string, LayerConstraint[]>, spanLayers: ProjectSpanLayer[]}} ProjectTokenLayer
 * @typedef {{id: string, name: string, config: Record<string, any>,
 *   constraints: Record<string, LayerConstraint[]>, relationLayers: ProjectRelationLayer[]}} ProjectSpanLayer
 * @typedef {{id: string, name: string, config: Record<string, any>,
 *   constraints: Record<string, LayerConstraint[]>}} ProjectRelationLayer
 * @typedef {{id: string, name: string, project: string | null, config: Record<string, any>}} ProjectVocab
 */

/**
 * A document. `version` rises by one on every write to it or its layers.
 * A read with `includeBody` also carries `textLayers`, the document's
 * annotation nested under each layer.
 * @typedef {object} PlaidDocument
 * @property {string} id
 * @property {string} name
 * @property {string} project
 * @property {number} version
 * @property {string} timeCreated
 * @property {string} timeModified
 * @property {Record<string, any>} [metadata]
 * @property {DocumentTextLayer[]} [textLayers]
 */

/**
 * A text layer as a document read nests it: `text` is null where the
 * document has no text in this layer.
 * @typedef {object} DocumentTextLayer
 * @property {string} id
 * @property {string} name
 * @property {Record<string, any>} config
 * @property {{id: string, document: string, body: string, digest: string,
 *   metadata?: Record<string, any>} | null} text
 * @property {DocumentTokenLayer[]} tokenLayers
 */

/**
 * @typedef {object} DocumentTokenLayer
 * @property {string} id
 * @property {string} name
 * @property {Record<string, any>} config
 * @property {Record<string, LayerConstraint[]>} constraints
 * @property {string} overlapMode
 * @property {string | null} parentTokenLayer
 * @property {Array<{id: string, begin: number, end: number, precedence: number | null,
 *   metadata?: Record<string, any>}>} tokens
 * @property {DocumentSpanLayer[]} spanLayers
 * @property {Array<ProjectVocab & {vocabLinks: Array<{id: string, vocabItem: VocabItem,
 *   tokens: string[], metadata?: Record<string, any>}>}>} vocabs
 */

/**
 * @typedef {object} DocumentSpanLayer
 * @property {string} id
 * @property {string} name
 * @property {Record<string, any>} config
 * @property {Record<string, LayerConstraint[]>} constraints
 * @property {Array<{id: string, value: AtomicValue, tokens: string[],
 *   metadata?: Record<string, any>}>} spans
 * @property {Array<ProjectRelationLayer & {relations: Array<{id: string, source: string,
 *   target: string, value: AtomicValue, metadata?: Record<string, any>}>}>} relationLayers
 */

/**
 * A text: one document's body in one text layer. `digest` names the body,
 * as an edit's `base`.
 * @typedef {object} PlaidText
 * @property {string} id
 * @property {string} body
 * @property {string} document
 * @property {string} layer
 * @property {string} digest
 * @property {Record<string, any>} [metadata]
 */

/**
 * What a text write changed besides the body: the tokens whose extent
 * moved (with `layer` and `text` on one the write made), the spans and
 * vocabulary links whose tokens or value changed, and the ids of what it
 * deleted.
 * @typedef {object} TextReshape
 * @property {Array<{id: string, begin: number, end: number, layer?: string, text?: string}>} tokens
 * @property {Array<{id: string, tokens?: string[], value?: AtomicValue}>} spans
 * @property {Array<{id: string, tokens: string[]}>} vocabLinks
 * @property {{tokens: string[], spans: string[], relations: string[], vocabLinks: string[]}} deleted
 */

/**
 * A token. `value` is the text it covers.
 * @typedef {object} Token
 * @property {string} id
 * @property {string} text
 * @property {number} begin
 * @property {number} end
 * @property {string} layer
 * @property {string} document
 * @property {number | null} precedence
 * @property {string} value
 * @property {Record<string, any>} [metadata]
 */

/**
 * @typedef {object} Span
 * @property {string} id
 * @property {string} layer
 * @property {string} document
 * @property {AtomicValue} value
 * @property {string[]} tokens
 * @property {Record<string, any>} [metadata]
 */

/**
 * A relation, from the span `source` to the span `target`.
 * @typedef {object} Relation
 * @property {string} id
 * @property {string} layer
 * @property {string} document
 * @property {string} source
 * @property {string} target
 * @property {AtomicValue} value
 * @property {Record<string, any>} [metadata]
 */

/**
 * @typedef {object} VocabItem
 * @property {string} id
 * @property {string} layer
 * @property {string} form
 * @property {Record<string, any>} [metadata]
 */

/**
 * A link from a vocabulary entry to the tokens of one occurrence.
 * @typedef {object} VocabLink
 * @property {string} id
 * @property {string} vocabItem
 * @property {string} document
 * @property {string[]} tokens
 * @property {Record<string, any>} [metadata]
 */

/**
 * A vocabulary. `project` is its home project's id, null only in a read as of
 * a time before vocabularies had homes. `items` is there on a read made with
 * `includeItems`.
 * @typedef {object} VocabLayer
 * @property {string} id
 * @property {string} name
 * @property {string | null} project
 * @property {string} timeCreated
 * @property {string} timeModified
 * @property {Record<string, any>} config
 * @property {VocabItem[]} [items]
 */

/**
 * @typedef {{id: string, name: string, project: string, config: Record<string, any>}} TextLayer
 * @typedef {{id: string, name: string, textLayer: string, project: string, overlapMode: string,
 *   parentTokenLayer: string | null, config: Record<string, any>,
 *   constraints: Record<string, LayerConstraint[]>}} TokenLayer
 * @typedef {{id: string, name: string, tokenLayer: string, project: string, config: Record<string, any>,
 *   constraints: Record<string, LayerConstraint[]>}} SpanLayer
 * @typedef {{id: string, name: string, spanLayer: string, project: string, config: Record<string, any>,
 *   constraints: Record<string, LayerConstraint[]>}} RelationLayer
 */

/**
 * The records with metadata, by the path segment of their routes.
 * @typedef {{documents: PlaidDocument, texts: PlaidText, tokens: Token, spans: Span,
 *   relations: Relation, "vocab-items": VocabItem, "vocab-links": VocabLink}} MetadataRecords
 */

/**
 * The four layer kinds, by the path segment of their routes.
 * @typedef {{"text-layers": TextLayer, "token-layers": TokenLayer, "span-layers": SpanLayer,
 *   "relation-layers": RelationLayer}} LayerRecords
 */

/**
 * @typedef {object} User
 * @property {string} id
 * @property {string} displayName
 * @property {boolean} isAdmin
 * @property {string | null} deactivatedAt
 * @property {string | null} avatarHash
 * @property {string | null} [lastSeenAt] - When the user last made a request
 *   with their own sign-in or named API token, null if never. Only in an
 *   admin's `users.list`, `listPage` and `iterPages`.
 */

/**
 * A project as the project list gives it: the project, with how many
 * documents it has and when the newest of them last changed.
 * @typedef {Project & {documentCount: number, lastModified: string | null}} ProjectListEntry
 */

/**
 * A document as a project's document list gives it.
 * @typedef {object} DocumentListEntry
 * @property {string} id
 * @property {string} name
 * @property {number} version
 * @property {string} timeCreated
 * @property {string} timeModified
 */

/**
 * A named API token, without the signed token itself, which only `create`
 * returns.
 * @typedef {object} ApiToken
 * @property {string} id
 * @property {string} userId
 * @property {string} name
 * @property {string} createdAt
 * @property {string | null} revokedAt
 * @property {string | null} [lastWriteAt] - On a list's entries: the time of the newest operation the token signed, null for one that never wrote
 */

/**
 * Who made an operation, as the audit log names them.
 * @typedef {{id: string, displayName: string, avatarHash: string | null}} AuditUser
 */

/**
 * A project or a document an audit entry names, while it exists.
 * @typedef {{id: string, name: string}} AuditTarget
 */

/**
 * One operation of an audit entry.
 * @typedef {object} AuditOp
 * @property {string} id
 * @property {string} type The kind of write, such as "document/update".
 * @property {string} description
 * @property {string} time
 * @property {string} endTime The time to read at to see the operation done.
 * @property {AuditUser | null} user
 * @property {string} [credential]
 * @property {AuditTarget} [project]
 * @property {AuditTarget} [document]
 * @property {string} [batchId]
 */

/**
 * One entry of an audit log: a logical operation, an atomic batch or a lone
 * write, with its operations oldest first (`ops`, cut to `opsLimit` when one
 * was asked for, while `opCount` counts them all).
 * @typedef {object} AuditEntry
 * @property {string} id
 * @property {string} time
 * @property {string} endTime
 * @property {AuditUser | null} user
 * @property {AuditTarget[]} projects
 * @property {AuditTarget[]} documents
 * @property {AuditOp[]} ops
 * @property {number} opCount
 * @property {string} [groupId]
 * @property {string} [message]
 * @property {OperationKind} [kind]
 * @property {string} [ref]
 * @property {string} [batchId]
 * @property {string} [partOf] An action read by its own id: the entry (group or batch) it is part of
 * @property {{id: string, name: string}} [apiToken]
 * @property {string} [credential]
 */

/**
 * One row an audit entry changed (`audit.changes`). `before` and `after` are
 * the entity a document or vocabulary read serves for the row (a token's
 * `{id, begin, end, precedence, metadata}`, a span's `{id, value, tokens,
 * metadata}` and so on), a document's own row its `{id, name, project,
 * metadata}` and a vocabulary's `{id, name, project, config}`.
 * @typedef {object} AuditRowChange
 * @property {"document"|"text"|"token"|"span"|"relation"|"vocab-link"|"vocab-item"|"vocab-layer"} kind
 * @property {string} id
 * @property {string} [document] The document a document's row is in
 * @property {string} [vocabLayer] The vocabulary an entry or a vocabulary's own row is
 * @property {string} [layer] The layer of a text, token, span or relation
 * @property {string} [text] The text a token is on
 * @property {object} [before] The row just before the entry's first write to it, absent when the entry made it
 * @property {object} [after] The row just after the entry's last write to it, absent when the entry deleted it
 * @property {boolean} changedSince An operation after the entry's last write changed the row
 * @property {boolean} changedBetween An operation outside the entry changed the row between its first and last write
 */

/**
 * How many rows of one kind an undo put back (`audit.undo`).
 * @typedef {object} UndoCounts
 * @property {number} inserted Rows the entry deleted, inserted again under their old ids
 * @property {number} updated Rows the entry changed, set back
 * @property {number} deleted Rows the entry made, deleted
 */

/**
 * A row an undo left as it is, and why (`audit.undo`). `by` names the row
 * that stays and names it (`built-on`), `needs` the row it needs that will
 * not be there (`needs`).
 * @typedef {object} UndoSkippedRow
 * @property {"document"|"text"|"token"|"span"|"relation"|"vocab-link"|"vocab-item"|"vocab-layer"} kind
 * @property {string} id
 * @property {string} [document]
 * @property {string} [vocabLayer]
 * @property {"changed-since"|"changed-between"|"not-permitted"|"locked"|"not-undone"|"built-on"|"needs"|"text-changed-since"|"name-taken"|"place-taken"|"does-not-fit"|"value-not-allowed"} reason
 * @property {{kind: string, id: string}} [by]
 * @property {{kind: string, id: string}} [needs]
 */

/**
 * What `audit.undo` did, or with `dryRun` would do.
 * @typedef {object} AuditUndoSummary
 * @property {string} [entry] The entry undone (`audit.undo`)
 * @property {string[]} [entries] The entries undone together (`audit.undoEntries`, `jobs.undo`)
 * @property {boolean} dryRun
 * @property {{documents: UndoCounts, texts: UndoCounts, tokens: UndoCounts, spans: UndoCounts, relations: UndoCounts, vocabLinks: UndoCounts, vocabItems: UndoCounts}} undone
 * @property {number} total Rows put back
 * @property {number} rows The entry's rows (in the narrowing asked for)
 * @property {UndoSkippedRow[]} skipped The first 1,000 rows left
 * @property {number} skippedCount Every row left
 * @property {number} skippedUnreadable Rows left in documents or vocabularies the caller cannot read: a count
 *   only, never listed in `skipped` nor counted anywhere else
 * @property {{opType: string, count: number}[]} notUndone The entry's operations that changed what undo does not take back
 * @property {string} [operation] The undo's own entry, when the call wrote
 */

/**
 * A document lock as its holder sees it. `expiresAt` is in epoch
 * milliseconds.
 * @typedef {{lockId: string, userId: string, expiresAt: number}} LockGrant
 */

/**
 * What `documents.restore` did, or with `dryRun` would do: per kind of
 * record, how many come back, are set back and are removed (per layer for
 * the layered kinds), and what could not come back, with why.
 * @typedef {object} DocumentRestoreSummary
 * @property {boolean} name
 * @property {boolean} documentMetadata
 * @property {RestoreCounts} texts
 * @property {RestoreCounts & {byLayer: Array<RestoreCounts & {layerId: string}>}} tokens
 * @property {RestoreCounts & {byLayer: Array<RestoreCounts & {layerId: string}>}} spans
 * @property {RestoreCounts & {byLayer: Array<RestoreCounts & {layerId: string}>}} relations
 * @property {RestoreCounts} vocabLinks
 * @property {Array<{kind: string, count: number, reason: string}>} skipped
 * @property {Array<{kind: string, count: number, reason: string}>} kept What
 *   stays as it is now although its state then cannot come back: a link
 *   whose entry then no longer exists, while a link lives now under its id
 *   (moved by a merge).
 * @property {{name: string, taken: string}} [nameKept] When the name the
 *   document had then belongs to another document now: the name it keeps,
 *   and that other document's name.
 * @property {number} total 0 when nothing changes.
 */

/** @typedef {{inserted: number, updated: number, deleted: number}} RestoreCounts */

/**
 * A logical-operation group: its label, who made it and when, and the kind
 * and reference of the operation when it has them.
 * @typedef {object} OperationGroup
 * @property {string} id
 * @property {string | null} message
 * @property {string} user
 * @property {string} createdAt
 * @property {string} [kind]
 * @property {string} [ref]
 */

/**
 * A query's answer. For "ids" and "entities", one row of `results` per
 * match, a cell per `columns` entry: an id, or the entity as its GET
 * answers it. For "count", only the count. `truncated`: the rows or the
 * count stopped at the server's cap.
 * @typedef {object} QueryResult
 * @property {string} return
 * @property {number} count
 * @property {boolean} truncated
 * @property {string[]} [columns]
 * @property {any[][]} [results]
 */

export {};
