"""What an approval's run came to, as one value: applied with its counts, or
refused (out of date, stopped, failed, partly applied), which the approval
settles on the record and says to the user in one place once the documents'
locks are released. The tally of a plan that stopped partway is worked out
here, from the plan's ops and the error that stopped it."""

from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional

from . import rules
from .conversation import partial_note, partial_tally


def approval_mode(as_human: bool, as_unverified: bool, contributor: Optional[str]) -> str:
    """The stamp mode (core.plan.STAMP_MODES) an approval writes by: the
    button the approver pressed (``as_unverified``: "Approve as unverified",
    else "Approve as verified") and the "Record as human-made" box
    (``as_human``), which wins over both (decided in review on 2026-11-12,
    not by the owner, whose ruling is the two buttons).
    ``contributor`` is the approver when the project reviews their work: their
    verified approval, or one recorded as human-made, is their contribution.
    Nothing else decides it."""
    if as_human:
        return 'contributed' if contributor else 'human'
    if as_unverified:
        return 'unverified'
    return 'contributed' if contributor else 'verified'


def recorded_as(stamp_mode: Optional[str]) -> Dict[str, Any]:
    """How the record keeps the way a plan that wrote was approved, for the
    card's settled line and the research dataset: as the approver's own work
    (``as_human``), as the assistant's unverified proposals
    (``as_unverified``), or as a contribution (``contributed``). Verified is
    none of them."""
    return {'as_human': stamp_mode == 'human', **({'as_unverified': True} if stamp_mode == 'unverified' else {}),
            **({'contributed': True} if stamp_mode == 'contributed' else {})}


@dataclass(frozen=True)
class Outcome:
    """How an approval's run ended.

    ``counts``: applied, the per-kind counts of what was written (with
    ``notes`` and ``unwritten`` as the executor gives them). Otherwise the
    plan is settled as ``status`` (None leaves it undecided and only clears
    the marker) with ``note`` and ``fields``, and the user is told
    ``message``: as a partly applied answer with ``written`` changes when
    that is given, else as an error. ``moved_on`` words the message from the record as it is once
    settled (`approval._moved_on`). ``failure``: the run failed, and is
    worded as one of the others once settled. ``replan``: settled out of
    date because what the plan changes changed after it was made (a
    document, an entry the plan names, what a rule matches), so the approval may ask
    the model for a new plan (`Approving._replan`)."""

    counts: Optional[Dict[str, Any]] = None
    status: Optional[str] = None
    note: Optional[str] = None
    message: str = ''
    fields: Dict[str, Any] = field(default_factory=dict)
    written: Optional[int] = None
    moved_on: bool = False
    failure: Optional[BaseException] = None
    replan: bool = False

    @classmethod
    def applied(cls, counts: Dict[str, Any]) -> 'Outcome':
        return cls(counts=counts)

    @classmethod
    def failed(cls, e: BaseException) -> 'Outcome':
        """A run that failed: worded once the locks are released
        (`Approving._failed`), since that reads the documents' names."""
        return cls(failure=e)

    @classmethod
    def refused(cls, message: str = '', status: Optional[str] = None, note: Optional[str] = None,
                moved_on: bool = False, replan: bool = False, **fields) -> 'Outcome':
        return cls(status=status, note=note, message=message, fields=fields, moved_on=moved_on, replan=replan)


def _sentence(text: str) -> str:
    """A note as a sentence of its own on screen, where a semicolon run of
    them read as one long clause."""
    text = str(text).strip()
    return text[:1].upper() + text[1:] + ('' if text.endswith('.') else '.')


def partly_applied(ops: List[Dict[str, Any]], e, why: str, recorded: Dict[str, Any]) -> Outcome:
    """A plan that stopped partway after writing some of it (``e``, a
    :class:`core.plan.PlanError` that wrote), settled as partly applied (Luke's
    ruling Q4): no Approve that cannot work, the card marks the changes
    written in full, and the model is told which, so the user asks it to
    finish. ``why`` is the failure as the clause after "Failed to apply the
    plan:". ``recorded`` is how the run wrote (`recorded_as`),
    kept on the record as an applied plan keeps it. The count is of the
    card's rows: `applied` counts batch calls, and one change can be
    several."""
    done = list(e.written or [])
    labels = [op.get('label') or '' for op in ops]
    # A row that folds many changes ("dep on 600 words") counts
    # each of them, written or not, so a row cut short by the
    # failure says "400 of 600", not "0 of 1".
    sizes = [int(op.get('count') or 1) if op.get('compact') or rules.is_rule(op) else 1 for op in ops]
    parts = {i: n for i, n in (e.members or {}).items() if 0 <= i < len(ops) and i not in done}
    written_n = sum(sizes[i] for i in done if 0 <= i < len(ops)) + sum(parts.values())
    # A row another service wrote in part (a parse that stopped
    # partway) has no count here: its own message says how much.
    partly = sorted({i for i in e.partly if 0 <= i < len(ops) and i not in done and i not in parts})
    note = partial_note(labels, done, e.unknown, why,
                        parts={i: (n, sizes[i]) for i, n in parts.items()},
                        sizes=sizes, partly=partly)
    # The count as the card says it, kept on the record for
    # whatever shows the plan later (an exported conversation).
    outcome = f'{partial_tally(written_n, sum(sizes), len(partly))}.'
    # A row another service wrote in part and counted (a parse
    # that stopped partway) is said in its count, kept on the
    # record too (Luke 2026-10-16).
    count = e.partly_count if len(partly) == 1 else None
    if count:
        n, of, unit = count
        outcome = (f'Written in part: {n} of {of} {unit}.' if not written_n
                   else f'{partial_tally(written_n, sum(sizes), 1)} ({n} of {of} {unit}).')
    fields = {**recorded, 'written': done, 'outcome': outcome, **({'unknown': True} if e.unknown else {}),
              **({'in_part': list(count)} if count else {})}
    said = (f'Partly applied{". " if count and not written_n else ": "}{outcome} '
            + ('The server did not answer for the rest.' if e.unknown else _sentence(why)))
    return Outcome(status='partial', note=note, message=said, fields=fields, written=written_n)
