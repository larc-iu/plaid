"""The records file: one SQLite database under the home folder that the
trainer writes and the server reads. It holds every training run, the
model in use per field (and the one before it), each field's last known
state, and each project's split as of its last pass. Core holds none of it.

The switch to a new model is one row update, in one transaction, so the
server reads either the old model or the new one.
"""

import json
import sqlite3
import time
import uuid
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional

SCHEMA = """
CREATE TABLE IF NOT EXISTS runs (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    field_id TEXT NOT NULL,
    field_name TEXT,
    plugin TEXT NOT NULL,
    plugin_version TEXT,
    status TEXT NOT NULL,          -- waiting | training | trained | failed | not-enough-data
    reason TEXT,
    started_at TEXT NOT NULL,
    finished_at TEXT,
    eligible INTEGER,
    digest TEXT,                   -- of the data snapshot: documents with versions, field, plug-in
    snapshot TEXT,                 -- JSON {documents: {id: version}, counts: {...}}
    split TEXT,                    -- JSON {unit, held_out_ids, train, held_out}
    trained_on TEXT,               -- JSON {documents: [...], sentences: [...]}
    scores TEXT,                   -- JSON, the plug-in's, on the held-out set
    incumbent_run_id TEXT,
    incumbent_scores TEXT,         -- JSON, the incumbent's on the same held-out set
    decision TEXT,                 -- promoted | kept-incumbent
    decision_reason TEXT,
    artifact_path TEXT,
    artifact_deleted INTEGER NOT NULL DEFAULT 0,
    closed_at TEXT                 -- its project or field is gone, and its files with it
);
CREATE INDEX IF NOT EXISTS runs_by_field ON runs (project_id, field_id, started_at);
CREATE TABLE IF NOT EXISTS active (
    project_id TEXT NOT NULL,
    field_id TEXT NOT NULL,
    run_id TEXT NOT NULL,
    previous_run_id TEXT,
    switched_at TEXT NOT NULL,
    PRIMARY KEY (project_id, field_id)
);
-- When each model of a field last left use: the most recent ones are kept
-- on disk, so that a maintainer may put one in use again.
CREATE TABLE IF NOT EXISTS left_use (
    project_id TEXT NOT NULL,
    field_id TEXT NOT NULL,
    run_id TEXT NOT NULL,
    seq INTEGER NOT NULL,          -- grows with every switch, newest highest
    left_at TEXT NOT NULL,
    PRIMARY KEY (project_id, field_id, run_id)
);
-- Each training's recipe (plaid_models.recipe), kept while its run is shown.
CREATE TABLE IF NOT EXISTS recipes (
    run_id TEXT PRIMARY KEY,
    recipe TEXT NOT NULL           -- JSON [[group, key, value], ...]
);
CREATE TABLE IF NOT EXISTS field_state (
    project_id TEXT NOT NULL,
    field_id TEXT NOT NULL,
    state TEXT NOT NULL,           -- not-enough-data | training | ready | failed | off
    reason TEXT,
    eligible INTEGER,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (project_id, field_id)
);
CREATE TABLE IF NOT EXISTS project_split (
    project_id TEXT PRIMARY KEY,
    updated_at TEXT NOT NULL,
    unit TEXT NOT NULL,            -- document | sentence
    held_out_documents TEXT NOT NULL,  -- JSON [document id], sorted
    documents TEXT NOT NULL        -- JSON {document id: {eligible: {field: n}, held_out: {field: n}, side, override}}
);
CREATE TABLE IF NOT EXISTS field_split (
    project_id TEXT NOT NULL,
    field_id TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    unit TEXT NOT NULL,            -- document | sentence, the field's own
    held_out_ids TEXT,             -- JSON [id], sorted, as of the last pass that split its examples
    PRIMARY KEY (project_id, field_id)
);
-- Each training pass, for the admin area: how it was started, when, and
-- what came of the fields it decided.
CREATE TABLE IF NOT EXISTS passes (
    id INTEGER PRIMARY KEY,
    kind TEXT NOT NULL,            -- nightly | asked (serve's, for a Train now) | now (--now)
    started_at TEXT NOT NULL,
    finished_at TEXT,              -- NULL while it runs, or when it was killed
    ended TEXT,                    -- finished | stopped (Ctrl+C) | failed (an error, a project's included), NULL as finished_at
    trained INTEGER,               -- trainings whose model was put in use
    kept INTEGER,                  -- trainings whose model did no better, the one in use kept
    failed INTEGER,                -- trainings that failed
    skipped INTEGER,               -- fields it decided and did not train
    projects_failed INTEGER        -- projects whose pass raised an error
);
"""

JSON_COLUMNS = ('snapshot', 'split', 'trained_on', 'scores', 'incumbent_scores')


def is_ask(run: Dict[str, Any]) -> bool:
    """Whether a ``waiting`` run is a training a person asked for (``ask``),
    not one a pass decided on and has not begun."""
    return (run.get('snapshot') or {}).get('asked') is True


#: The snapshot keys that say who asked for a training (``ask``), carried
#: to the run when a pass takes the ask up.
ASKER_KEYS = ('asked_by', 'asked_by_name')


def asker(asked_by: Optional[str] = None, asked_by_name: Optional[str] = None) -> Dict[str, str]:
    """The snapshot keys of who asked, those known only."""
    return {k: v for k, v in zip(ASKER_KEYS, (asked_by, asked_by_name)) if v}


def now_iso() -> str:
    return time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())


def new_run_id() -> str:
    # Sorts by time, so a field's runs list in the order they were made.
    return time.strftime('%Y%m%dT%H%M%SZ', time.gmtime()) + '-' + uuid.uuid4().hex[:8]


@dataclass
class ActiveModel:
    project_id: str
    field_id: str
    run_id: str
    previous_run_id: Optional[str]
    switched_at: str


class Records:
    """The records file at ``path``. Each call opens its own connection, so
    one object serves the trainer's thread and the server's sync loop."""

    def __init__(self, path: Path):
        self.path = Path(path)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with self._conn() as c:
            columns = {r['name'] for r in c.execute('PRAGMA table_info(runs)')}
            if not columns or 'closed_at' in columns:
                c.executescript(SCHEMA)
        if columns and 'closed_at' not in columns:
            raise SystemExit(f'{self.path} was made by an earlier plaid-models and has another layout. '
                             'Move its home folder aside and start a new one.')

    @contextmanager
    def _conn(self):
        conn = sqlite3.connect(self.path, timeout=30, isolation_level=None)
        conn.row_factory = sqlite3.Row
        try:
            conn.execute('PRAGMA journal_mode=WAL')
            yield conn
        finally:
            conn.close()

    # --- runs -----------------------------------------------------------------

    def add_run(self, **fields) -> str:
        run_id = fields.pop('id', None) or new_run_id()
        fields.setdefault('started_at', now_iso())
        row = {'id': run_id, **{k: (json.dumps(v) if k in JSON_COLUMNS and v is not None else v)
                                for k, v in fields.items()}}
        cols = ', '.join(row)
        with self._conn() as c:
            c.execute(f'INSERT INTO runs ({cols}) VALUES ({", ".join("?" * len(row))})', list(row.values()))
        return run_id

    def update_run(self, run_id: str, **fields) -> None:
        if not fields:
            return
        sets = ', '.join(f'{k} = ?' for k in fields)
        vals = [json.dumps(v) if k in JSON_COLUMNS and v is not None else v for k, v in fields.items()]
        with self._conn() as c:
            c.execute(f'UPDATE runs SET {sets} WHERE id = ?', [*vals, run_id])

    @staticmethod
    def _run(row) -> Optional[Dict[str, Any]]:
        if row is None:
            return None
        out = dict(row)
        for k in JSON_COLUMNS:
            if out.get(k) is not None:
                out[k] = json.loads(out[k])
        return out

    def run(self, run_id: Optional[str]) -> Optional[Dict[str, Any]]:
        if not run_id:
            return None
        with self._conn() as c:
            return self._run(c.execute('SELECT * FROM runs WHERE id = ?', (run_id,)).fetchone())

    def runs(self, project_id: Optional[str] = None, field_id: Optional[str] = None) -> List[Dict[str, Any]]:
        q, args = 'SELECT * FROM runs', []
        conds = []
        if project_id:
            conds.append('project_id = ?')
            args.append(project_id)
        if field_id:
            conds.append('field_id = ?')
            args.append(field_id)
        if conds:
            q += ' WHERE ' + ' AND '.join(conds)
        with self._conn() as c:
            return [self._run(r) for r in c.execute(q + ' ORDER BY started_at, rowid', args).fetchall()]

    def last_run(self, project_id: str, field_id: str, status: Optional[str] = None) -> Optional[Dict[str, Any]]:
        """A field's latest run, of ``status`` if given. A training asked for
        and not begun (``waiting``) is none: it has not run."""
        q = 'SELECT * FROM runs WHERE project_id = ? AND field_id = ?'
        args = [project_id, field_id]
        if status:
            q += ' AND status = ?'
            args.append(status)
        else:
            q += " AND status != 'waiting'"
        with self._conn() as c:
            return self._run(c.execute(q + ' ORDER BY started_at DESC, rowid DESC LIMIT 1', args).fetchone())

    def previous_run(self, project_id: str, field_id: str, run_id: str) -> Optional[Dict[str, Any]]:
        """The field's training before ``run_id``: the last run that trained
        or failed, started before it."""
        with self._conn() as c:
            row = c.execute("SELECT r.* FROM runs r, runs this WHERE this.id = ? "
                            "AND r.project_id = ? AND r.field_id = ? AND r.id != this.id "
                            "AND r.status IN ('trained', 'failed') "
                            "AND (r.started_at < this.started_at "
                            "OR (r.started_at = this.started_at AND r.rowid < this.rowid)) "
                            "ORDER BY r.started_at DESC, r.rowid DESC LIMIT 1",
                            (run_id, project_id, field_id)).fetchone()
        return self._run(row)

    # --- the model in use -------------------------------------------------------

    def active(self, project_id: str, field_id: str) -> Optional[ActiveModel]:
        with self._conn() as c:
            row = c.execute('SELECT * FROM active WHERE project_id = ? AND field_id = ?',
                            (project_id, field_id)).fetchone()
        return ActiveModel(**dict(row)) if row else None

    def all_active(self) -> List[ActiveModel]:
        with self._conn() as c:
            return [ActiveModel(**dict(r)) for r in
                    c.execute('SELECT * FROM active ORDER BY project_id, field_id').fetchall()]

    def promote(self, project_id: str, field_id: str, run_id: str) -> Optional[str]:
        """Make ``run_id`` the field's model. The one in use until now is
        recorded as having left use (``kept_models``) and as the previous.
        Returns its run id. One transaction."""
        with self._conn() as c:
            c.execute('BEGIN IMMEDIATE')
            row = c.execute('SELECT run_id FROM active WHERE project_id = ? AND field_id = ?',
                            (project_id, field_id)).fetchone()
            previous = row['run_id'] if row else None
            if previous == run_id:
                c.execute('ROLLBACK')
                return None
            if previous:
                c.execute('INSERT INTO left_use (project_id, field_id, run_id, seq, left_at) VALUES '
                          '(?, ?, ?, (SELECT COALESCE(MAX(seq), 0) + 1 FROM left_use), ?) '
                          'ON CONFLICT (project_id, field_id, run_id) DO UPDATE SET '
                          'seq = excluded.seq, left_at = excluded.left_at',
                          (project_id, field_id, previous, now_iso()))
            c.execute('INSERT INTO active (project_id, field_id, run_id, previous_run_id, switched_at) '
                      'VALUES (?, ?, ?, ?, ?) ON CONFLICT (project_id, field_id) DO UPDATE SET '
                      'run_id = excluded.run_id, previous_run_id = excluded.previous_run_id, '
                      'switched_at = excluded.switched_at',
                      (project_id, field_id, run_id, previous, now_iso()))
            c.execute('COMMIT')
        return previous

    def kept_models(self, project_id: str, field_id: str, limit: int) -> List[str]:
        """The field's models other than the one in use that a maintainer may
        put in use: the ``limit`` most recently in use whose files are kept,
        most recent first. A candidate that never went into use is none of
        them."""
        if limit < 1:
            return []
        a = self.active(project_id, field_id)
        with self._conn() as c:
            return [r['run_id'] for r in c.execute(
                'SELECT u.run_id FROM left_use u JOIN runs r ON r.id = u.run_id '
                "WHERE u.project_id = ? AND u.field_id = ? AND r.status = 'trained' "
                'AND NOT r.artifact_deleted AND r.closed_at IS NULL AND u.run_id IS NOT ? '
                'ORDER BY u.seq DESC LIMIT ?', (project_id, field_id, a.run_id if a else None, limit)).fetchall()]

    def set_recipe(self, run_id: str, recipe: List[tuple]) -> None:
        with self._conn() as c:
            c.execute('INSERT OR REPLACE INTO recipes (run_id, recipe) VALUES (?, ?)',
                      (run_id, json.dumps([list(r) for r in recipe], ensure_ascii=False)))

    def recipe(self, run_id: str) -> Optional[List[tuple]]:
        with self._conn() as c:
            row = c.execute('SELECT recipe FROM recipes WHERE run_id = ?', (run_id,)).fetchone()
        return [tuple(r) for r in json.loads(row['recipe'])] if row else None

    def recipe_ids(self, project_id: str, field_id: str) -> set:
        """The runs of a field that have a recipe."""
        with self._conn() as c:
            return {r['run_id'] for r in c.execute(
                'SELECT x.run_id FROM recipes x JOIN runs r ON r.id = x.run_id '
                'WHERE r.project_id = ? AND r.field_id = ?', (project_id, field_id)).fetchall()}

    def delete_recipes(self, run_ids: Iterable[str]) -> None:
        with self._conn() as c:
            c.executemany('DELETE FROM recipes WHERE run_id = ?', [(r,) for r in run_ids])

    def deactivate(self, project_id: str, field_id: str) -> None:
        with self._conn() as c:
            c.execute('DELETE FROM active WHERE project_id = ? AND field_id = ?', (project_id, field_id))

    # --- each field's state -------------------------------------------------------

    def set_state(self, project_id: str, field_id: str, state: str, reason: Optional[str] = None,
                  eligible: Optional[int] = None) -> bool:
        """Record a field's state. Returns whether it changed (state or reason)."""
        with self._conn() as c:
            c.execute('BEGIN IMMEDIATE')
            row = c.execute('SELECT state, reason, eligible FROM field_state WHERE project_id = ? AND field_id = ?',
                            (project_id, field_id)).fetchone()
            changed = row is None or (row['state'], row['reason']) != (state, reason)
            c.execute('INSERT INTO field_state (project_id, field_id, state, reason, eligible, updated_at) '
                      'VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (project_id, field_id) DO UPDATE SET '
                      'state = excluded.state, reason = excluded.reason, eligible = excluded.eligible, '
                      'updated_at = CASE WHEN field_state.state = excluded.state '
                      'AND field_state.reason IS excluded.reason THEN field_state.updated_at '
                      'ELSE excluded.updated_at END',
                      (project_id, field_id, state, reason, eligible, now_iso()))
            c.execute('COMMIT')
        return changed

    def states(self, project_id: str) -> Dict[str, Dict[str, Any]]:
        with self._conn() as c:
            return {r['field_id']: dict(r) for r in
                    c.execute('SELECT * FROM field_state WHERE project_id = ?', (project_id,)).fetchall()}

    def close(self, project_id: str, field_id: Optional[str] = None) -> None:
        """A project, or one field of it, that is gone: no model in use, no
        state, and its runs marked closed with their files deleted (the
        caller deletes the folders). The runs stay on record."""
        where, args = 'project_id = ?', [project_id]
        if field_id is not None:
            where += ' AND field_id = ?'
            args.append(field_id)
        with self._conn() as c:
            c.execute('BEGIN IMMEDIATE')
            c.execute(f'DELETE FROM active WHERE {where}', args)
            c.execute(f'DELETE FROM left_use WHERE {where}', args)
            c.execute(f'DELETE FROM recipes WHERE run_id IN (SELECT id FROM runs WHERE {where})', args)
            c.execute(f'DELETE FROM field_state WHERE {where}', args)
            c.execute(f"DELETE FROM runs WHERE status = 'waiting' AND {where}", args)
            c.execute(f'DELETE FROM field_split WHERE {where}', args)
            if field_id is None:
                c.execute('DELETE FROM project_split WHERE project_id = ?', (project_id,))
            c.execute(f'UPDATE runs SET artifact_deleted = 1, closed_at = COALESCE(closed_at, ?) WHERE {where}',
                      [now_iso(), *args])
            c.execute('COMMIT')

    # --- each project's split -----------------------------------------------------

    def set_project_split(self, project_id: str, unit: str, held_out_documents: List[str],
                          documents: Dict[str, Any]) -> None:
        """Record the split a pass made for a project, with each document's facts."""
        with self._conn() as c:
            c.execute('INSERT INTO project_split (project_id, updated_at, unit, held_out_documents, documents) '
                      'VALUES (?, ?, ?, ?, ?) ON CONFLICT (project_id) DO UPDATE SET '
                      'updated_at = excluded.updated_at, unit = excluded.unit, '
                      'held_out_documents = excluded.held_out_documents, documents = excluded.documents',
                      (project_id, now_iso(), unit, json.dumps(held_out_documents), json.dumps(documents)))

    def project_split(self, project_id: str) -> Optional[Dict[str, Any]]:
        """``{updated_at, unit, held_out_documents, documents}`` or None."""
        with self._conn() as c:
            row = c.execute('SELECT * FROM project_split WHERE project_id = ?', (project_id,)).fetchone()
        if row is None:
            return None
        return {'updated_at': row['updated_at'], 'unit': row['unit'],
                'held_out_documents': json.loads(row['held_out_documents']),
                'documents': json.loads(row['documents'])}

    def set_field_splits(self, project_id: str, fields: Dict[str, Any]) -> None:
        """Record each field's unit and held-out ids as of a pass, ``{field
        id: (unit, held-out ids or None)}``. None keeps the ids an earlier
        pass recorded: a pass without the field's plug-in does not know them.
        A field not named is no longer one of the project's."""
        with self._conn() as c:
            c.execute('BEGIN IMMEDIATE')
            if fields:
                marks = ', '.join('?' * len(fields))
                c.execute(f'DELETE FROM field_split WHERE project_id = ? AND field_id NOT IN ({marks})',
                          (project_id, *fields))
            else:
                c.execute('DELETE FROM field_split WHERE project_id = ?', (project_id,))
            for fid, (unit, held) in fields.items():
                c.execute('INSERT INTO field_split (project_id, field_id, updated_at, unit, held_out_ids) '
                          'VALUES (?, ?, ?, ?, ?) ON CONFLICT (project_id, field_id) DO UPDATE SET '
                          'updated_at = excluded.updated_at, unit = excluded.unit, '
                          'held_out_ids = COALESCE(excluded.held_out_ids, field_split.held_out_ids)',
                          (project_id, fid, now_iso(), unit, None if held is None else json.dumps(sorted(held))))
            c.execute('COMMIT')

    def field_splits(self, project_id: str) -> Dict[str, Dict[str, Any]]:
        """``{field id: {unit, held_out_ids}}``, ``held_out_ids`` None when no pass split the field's examples."""
        with self._conn() as c:
            rows = c.execute('SELECT * FROM field_split WHERE project_id = ?', (project_id,)).fetchall()
        return {r['field_id']: {'unit': r['unit'],
                                'held_out_ids': None if r['held_out_ids'] is None else json.loads(r['held_out_ids'])}
                for r in rows}

    def history(self, project_id: str, field_id: str, limit: int) -> List[Dict[str, Any]]:
        """A field's last ``limit`` runs that trained or failed, newest first."""
        with self._conn() as c:
            rows = c.execute("SELECT * FROM runs WHERE project_id = ? AND field_id = ? "
                             "AND status IN ('trained', 'failed') AND closed_at IS NULL "
                             "ORDER BY started_at DESC, rowid DESC LIMIT ?",
                             (project_id, field_id, limit)).fetchall()
        return [self._run(r) for r in rows]

    def project_ids(self) -> List[str]:
        """Every project the records know, closed ones aside."""
        with self._conn() as c:
            rows = c.execute('SELECT project_id FROM runs WHERE closed_at IS NULL UNION '
                             'SELECT project_id FROM active UNION SELECT project_id FROM field_state UNION '
                             'SELECT project_id FROM project_split').fetchall()
        return sorted(r[0] for r in rows)

    def field_ids(self, project_id: str) -> List[str]:
        """Every field of a project the records know, closed ones aside."""
        with self._conn() as c:
            rows = c.execute('SELECT field_id FROM runs WHERE project_id = ? AND closed_at IS NULL UNION '
                             'SELECT field_id FROM active WHERE project_id = ? UNION '
                             'SELECT field_id FROM field_state WHERE project_id = ?',
                             (project_id,) * 3).fetchall()
        return sorted(r[0] for r in rows)

    def waiting_runs(self, project_id: Optional[str] = None) -> List[Dict[str, Any]]:
        """The trainings asked for and not begun, oldest first: one per unit
        at most. A pass takes them up (trainer.py), and ``serve`` starts a
        pass for the oldest when none runs."""
        q, args = "SELECT * FROM runs WHERE status = 'waiting'", []
        if project_id:
            q += ' AND project_id = ?'
            args.append(project_id)
        with self._conn() as c:
            return [self._run(r) for r in c.execute(q + ' ORDER BY started_at, rowid', args).fetchall()]

    def ask(self, project_id: str, field_id: str, field_name: Optional[str], plugin: str = '',
            plugin_version: Optional[str] = None, task: Optional[str] = None,
            asked_by: Optional[str] = None, asked_by_name: Optional[str] = None) -> Optional[str]:
        """Record a training asked for on a unit, of ``task`` when given,
        unless one is already waiting there, with who asked (a user id and
        the name to show) where known. Returns the new run's id, or None."""
        with self._conn() as c:
            c.execute('BEGIN IMMEDIATE')
            if c.execute("SELECT 1 FROM runs WHERE project_id = ? AND field_id = ? "
                         "AND status = 'waiting'", (project_id, field_id)).fetchone():
                c.execute('ROLLBACK')
                return None
            run_id = new_run_id()
            c.execute("INSERT INTO runs (id, project_id, field_id, field_name, plugin, plugin_version, status, "
                      "started_at, snapshot) VALUES (?, ?, ?, ?, ?, ?, 'waiting', ?, ?)",
                      (run_id, project_id, field_id, field_name, plugin, plugin_version, now_iso(),
                       json.dumps({'trigger': 'asked', 'asked': True, **({'task': task} if task else {}),
                                   **asker(asked_by, asked_by_name)})))
            c.execute('COMMIT')
        return run_id

    def drop_waiting(self, run_ids: Iterable[str]) -> None:
        """Forget trainings asked for that will not run. Only waiting ones."""
        with self._conn() as c:
            c.executemany("DELETE FROM runs WHERE id = ? AND status = 'waiting'", [(r,) for r in run_ids])

    def finished_runs(self, limit: int) -> List[Dict[str, Any]]:
        """The last ``limit`` trainings that ended, trained or failed, across
        every project still served, newest first."""
        with self._conn() as c:
            return [self._run(r) for r in c.execute(
                "SELECT * FROM runs WHERE status IN ('trained', 'failed') AND closed_at IS NULL "
                "AND finished_at IS NOT NULL ORDER BY finished_at DESC, rowid DESC LIMIT ?", (limit,)).fetchall()]

    # --- training passes ------------------------------------------------------------

    def begin_pass(self, kind: str) -> int:
        """Record a pass that starts now. Returns its id."""
        with self._conn() as c:
            return c.execute('INSERT INTO passes (kind, started_at) VALUES (?, ?)', (kind, now_iso())).lastrowid

    def end_pass(self, pass_id: int, ended: str, decided: int, run_ids: Iterable[str],
                 projects_failed: int = 0) -> None:
        """Record the pass ended now and how (``finished``, ``stopped`` or
        ``failed``): ``decided`` is how many fields it decided, ``run_ids``
        the trainings it began, read for how each ended, ``projects_failed``
        how many projects raised an error."""
        ids = list(run_ids)
        with self._conn() as c:
            ran = [c.execute('SELECT status, decision FROM runs WHERE id = ?', (r,)).fetchone() for r in ids]
            ran = [r for r in ran if r is not None and r['status'] in ('trained', 'failed')]
            trained = sum(1 for r in ran if r['status'] == 'trained' and r['decision'] == 'promoted')
            kept = sum(1 for r in ran if r['status'] == 'trained' and r['decision'] != 'promoted')
            failed = sum(1 for r in ran if r['status'] == 'failed')
            c.execute('UPDATE passes SET finished_at = ?, ended = ?, trained = ?, kept = ?, failed = ?, skipped = ?, '
                      'projects_failed = ? WHERE id = ?',
                      (now_iso(), ended, trained, kept, failed, max(0, decided - len(ran)), projects_failed, pass_id))

    def last_pass(self) -> Optional[Dict[str, Any]]:
        """The last pass that started, as the admin area reads it, or None."""
        with self._conn() as c:
            row = c.execute('SELECT * FROM passes ORDER BY id DESC LIMIT 1').fetchone()
        if row is None:
            return None
        return {'kind': row['kind'], 'startedAt': row['started_at'], 'finishedAt': row['finished_at'],
                'ended': row['ended'], 'trained': row['trained'], 'kept': row['kept'], 'failed': row['failed'],
                'skipped': row['skipped'], 'projectsFailed': row['projects_failed']}

    def interrupted_runs(self) -> List[Dict[str, Any]]:
        """Runs left ``training`` by a pass that was killed."""
        with self._conn() as c:
            return [self._run(r) for r in
                    c.execute("SELECT * FROM runs WHERE status = 'training' ORDER BY rowid").fetchall()]
