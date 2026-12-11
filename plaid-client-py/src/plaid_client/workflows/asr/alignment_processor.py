"""
Alignment Processor

Handles the complex logic of inserting ASR alignments into Plaid documents
while managing text insertion, collision detection, position updates, and
sentence partitioning.
"""

import os
import unicodedata
from typing import List, Dict, Optional

from plaid_client.provenance import stamp_inferred
from plaid_client.ids import uuid7
from plaid_client.service import Refusal, require_held, requester_message
from plaid_client.workflows.messages import setup_incomplete
from plaid_client.workflows.partition import partition
from plaid_client.workflows.igt.config import read_tokenize_new_text
from plaid_client.workflows.igt.word_breaks import is_js_space

from .asr_model import Alignment
from .replace import Written, plan_replacements
from .times import may_overlap  # noqa: F401  (re-exported: the cross-talk rule)


# Media download budgets. Both are STALL budgets, not caps on the transfer:
# how long to wait for the connection, and how long one chunk may take.
CONNECT_TIMEOUT_S = 15
READ_TIMEOUT_S = 60


class AlignmentProcessor:
    """
    Core engine for processing ASR alignments and updating Plaid documents.
    
    Handles all the complex logic around:
    - Media file downloading
    - Collision detection with existing tokens
    - Text insertion with temporal ordering
    - Position updates for existing tokens
    - Sentence partitioning maintenance
    - Validation of invariants
    """
    
    def __init__(self):
        """
        Initialize the alignment processor. No options for now.
        """

    def process_alignments(self, client, document_id: str, alignments: List[Alignment],
                          text_layer_id: str, alignment_token_layer_id: str,
                          sentence_token_layer_id: Optional[str], response_helper,
                          prov_source: Optional[str] = None,
                          lock_percent: int = 2, word_token_layer_id: Optional[str] = None,
                          overwrite: bool = False) -> Written:
        """
        Process ASR alignments and update the Plaid document.

        A heard segment over a segment already here (in time, by the
        cross-talk rule) replaces it when that segment is machine-made,
        unchecked and holds nothing a person made or checked, and is left out
        otherwise, unless ``overwrite`` (``replace.py`` has the rules). Every
        other segment is left as it is. A replaced segment goes with its text
        and what lies wholly on it. No other sentence is deleted: each new
        segment's sentence is split out of the sentences there
        (``_update_sentence_partitioning``), so the words nested in them and
        every annotation stay.

        Args:
            client: PlaidClient instance
            document_id: ID of document to update
            alignments: List of Alignment objects from ASR
            text_layer_id: ID of text layer to update
            alignment_token_layer_id: ID of token layer for alignment tokens
            sentence_token_layer_id: Optional ID of sentence token layer
            response_helper: Helper for progress updates
            prov_source: Optional provenance producer id (e.g.
                ``service_source('<service-id>')``). When set, created tokens
                are stamped machine-made per the provenance convention.
            lock_percent: The percent to report the write step at. The rest of
                the run reports 75 to 98, so a caller that has already done
                work of its own passes what it has reached: the default is
                what this reports standing alone, and left at it after a
                transcription the bar ran 70, then 2, then 75.
            word_token_layer_id: Optional ID of the word token layer. When
                given, the text the run adds gets the words its "Tokenize new
                text" gives it, which the server makes for the text write
                (``tokenize_layer``), none when that layer's config has it
                off.
            overwrite: The run's opt-in to replace segments a person made or
                checked, and those with a person's work on their text, too.

        Returns:
            A :class:`Written`: the segments added, replaced and left alone.
        """
        # The caller holds the document for the whole run
        # (plaid_client.service.locked_for_writes), from its first read through
        # these writes: they modify text and tokens.
        require_held(client, document_id)
        response_helper.progress(lock_percent, "Writing the transcription…")
        # Convert alignments to transcription format, in time order: a
        # model's segments are not always sorted by start, and segments
        # that land at one place in the text stand in the order given.
        transcriptions = sorted((
            {
                'text': alignment.text,
                'start': alignment.start,
                'end': alignment.end,
                'metadata': alignment.metadata
            }
            for alignment in alignments
        ), key=lambda t: t['start'])

        return self._create_time_alignment_tokens(
            client, document_id, transcriptions, text_layer_id,
            alignment_token_layer_id, sentence_token_layer_id, response_helper,
            prov_source=prov_source, word_token_layer_id=word_token_layer_id,
            overwrite=overwrite)
    
    def download_media_file(self, client, document_id: str, temp_dir: str, on_progress=None) -> str:
        """
        Download a document's media file into ``temp_dir``, through the
        client's ``documents.get_media``, which asks a busy core again.

        Args:
            client: PlaidClient instance with authentication
            document_id: The document whose recording to download
            temp_dir: Temporary directory for downloaded file
            on_progress: Called with ``(bytes_read, total)`` as it arrives,
                total 0 when unknown

        Returns:
            Path to downloaded file

        Raises:
            Refusal: If the download fails, with a reason the requester reads
            RuntimeError: Called with no document held. The media is part of
                what the run reads, so it is read under the lock the run
                writes under, and a service file older than this client
                stops here rather than after the transcription.
        """
        if getattr(client, 'strict_mode_document_id', None) is None:
            raise RuntimeError('Download the media inside locked_for_writes or held_run. '
                               'This service file is older than plaid-client: update it with the client.')
        heard = None
        if on_progress:
            def heard(progress):
                on_progress(progress['loaded'], progress['total'] or 0)
        try:
            # The timeout is a STALL timeout: a connect budget and a per-chunk
            # read budget, not a cap on the download, so a large file over a
            # slow link still arrives while a server that stops sending does
            # not hold the request open forever with nothing to report.
            return client.documents.get_media(
                document_id, to_path=os.path.join(temp_dir, "media"), on_progress=heard,
                timeout=(CONNECT_TIMEOUT_S, READ_TIMEOUT_S))
        except Exception as e:
            # The exception names the media URL, which is the operator's
            # business; the requester is told what failed, not where.
            print(f"Failed to download media file: {e}")
            raise Refusal(f"The document's media file could not be downloaded "
                             f"({requester_message(e)}).")

    def _create_time_alignment_tokens(self, client, document_id: str, transcriptions: List[Dict],
                                     text_layer_id: str, alignment_token_layer_id: str,
                                     sentence_token_layer_id: Optional[str], response_helper,
                                     prov_source: Optional[str] = None,
                                     word_token_layer_id: Optional[str] = None,
                                     overwrite: bool = False) -> Written:
        """Create time alignment tokens from transcription results, replacing
        only what the write contract lets a run replace (``replace.py``)."""
        # Get document with full token information
        response_helper.progress(75, "Reading the document…")
        document = client.documents.get(document_id, include_body=True)
        
        # Find text layer and existing tokens
        text_layer = None
        alignment_token_layer = None
        
        for tl in document["text_layers"]:
            if tl["id"] == text_layer_id:
                text_layer = tl
                # Find token layers within this text layer
                for token_layer in tl.get("token_layers", []):
                    if token_layer["id"] == alignment_token_layer_id:
                        alignment_token_layer = token_layer
                        break
                break
        
        if not text_layer:
            raise setup_incomplete(f"text layer {text_layer_id} not found in document {document_id}")
        
        # Get existing alignment tokens
        existing_alignment_tokens = sorted(
            alignment_token_layer.get("tokens", []) if alignment_token_layer else [],
            key=lambda t: t.get("metadata", {}).get("timeBegin", 0)
        )
        
        # Get current text content
        # A document made through the API may hold no text yet (null).
        current_text = (text_layer.get("text") or {}).get("body") or ""
        text_id = (text_layer.get("text") or {}).get("id")
        
        if not text_id:
            # Create initial text if none exists
            text_result = client.texts.create(text_layer_id, document_id, "")
            text_id = text_result["id"]
            current_text = ""
        
        response_helper.progress(78, "Comparing with the segments already here…")

        # Step 1: Which heard segments are written, and which segments
        # already here go for them (the write contract, replace.py). Text
        # with nothing in it is no segment.
        heard = [t for t in transcriptions
                 if unicodedata.normalize('NFC', t['text'] or '').strip()]
        plan = plan_replacements(heard, existing_alignment_tokens, text_layer, current_text,
                                 sentence_layer_id=sentence_token_layer_id, overwrite=overwrite)
        to_write = plan.write
        cuts = plan.cuts
        deleted_ids = [t["id"] for t in plan.deleted]
        if cuts:
            # Everything below is placed in the document as the deletes
            # leave it, and sent after them in the same batch.
            text_layer = plan.text_layer
            document = {**document, "text_layers": [text_layer if tl["id"] == text_layer_id else tl
                                                     for tl in document["text_layers"]]}
            current_text = (text_layer.get("text") or {}).get("body") or ""
            gone = set(deleted_ids)
            alignment_token_layer = next((tl for tl in text_layer.get("token_layers", [])
                                          if tl["id"] == alignment_token_layer_id), None)
            existing_alignment_tokens = sorted(
                (t for t in (alignment_token_layer or {}).get("tokens", []) if t["id"] not in gone),
                key=lambda t: t.get("metadata", {}).get("timeBegin", 0))
        counts = plan.counts
        if counts.replaced:
            response_helper.progress(80, f"Replacing {counts.replaced} segment{'' if counts.replaced == 1 else 's'}…")

        # Step 2 & 3: For each heard segment written, update text and create
        # tokens. A heard segment that replaces segments goes where their text
        # stood (``plan.places``), so text between segments, a title line and
        # line breaks stay where they are. One that replaces nothing goes
        # after the segment before it in time, the new ones at replaced
        # places among them.
        return self._place_and_write(client, document, to_write, plan.places, counts, current_text,
                                     existing_alignment_tokens, text_layer, text_id,
                                     alignment_token_layer_id, sentence_token_layer_id,
                                     response_helper, prov_source, word_token_layer_id,
                                     deleted_ids, cuts)

    def _place_and_write(self, client, document, to_write, places, counts, current_text,
                         existing_alignment_tokens, text_layer, text_id, alignment_token_layer_id,
                         sentence_token_layer_id, response_helper, prov_source, word_token_layer_id,
                         deleted_ids, cuts) -> Written:
        new_alignment_tokens = []
        placed_tokens = set()
        # The new segments at replaced places, as segments of no length there,
        # for placing the others by time.
        anchors = [{"begin": place[0], "end": place[0], "metadata": {"timeBegin": trans['start']}}
                   for trans, place in zip(to_write, places) if place is not None]

        # We'll need to track text changes to update positions correctly
        text_modifications = []  # List of (position, old_length, new_text) tuples

        for trans, place in zip(to_write, places):
            # Composed, as the server stores text, so the segment is measured
            # on the text that is stored.
            segment_text = unicodedata.normalize('NFC', trans['text']).strip()
            if not segment_text:
                continue
            
            if place is not None:
                insertion_pos, lead_ws, trail_ws = place
            else:
                # Find insertion point in text based on time
                insertion_pos = self._find_text_insertion_position(
                    current_text, existing_alignment_tokens + anchors, trans['start'])
                insertion_pos = self._past_words(insertion_pos, text_layer, existing_alignment_tokens,
                                                 {alignment_token_layer_id, sentence_token_layer_id}, trans['start'])
                insertion_pos = self._past_sentence(insertion_pos, current_text, text_layer, sentence_token_layer_id,
                                                    existing_alignment_tokens + anchors)
                lead_ws = trail_ws = ''
            
            # The spaces that keep it apart from its neighbours are added once
            # the inserts are in text order (`_pad`).
            new_segment_text = segment_text

            # Track this modification
            text_modifications.append({
                'position': insertion_pos,
                'old_length': 0,
                'new_text': new_segment_text,
                'segment_start_offset': 0,  # past the space `_pad` puts before it
                'segment_length': len(segment_text),  # Token length is just the segment text
                'time_start': trans['start'],
                'time_end': trans['end'],
                'metadata': trans.get('metadata', {}),
                'lead_ws': lead_ws,
                'trail_ws': trail_ws,
                'placed': place is not None,
            })
        
        # Apply text modifications and create tokens
        if text_modifications:
            response_helper.progress(85, "Adding the text…")
            
            # Sort modifications by position (forward order for sequential application)
            text_modifications.sort(key=lambda m: m['position'])  # stable: time order at one place
            self._pad(current_text, text_modifications)
            
            # Apply modifications sequentially and track cumulative offset
            new_text = current_text
            cumulative_offset = 0
            
            for mod in text_modifications:
                # Calculate actual insertion position with cumulative offset
                actual_pos = mod['position'] + cumulative_offset
                
                # Insert the segment text
                new_text = new_text[:actual_pos] + mod['new_text'] + new_text[actual_pos:]
                
                # Calculate token positions in the final text
                token_start = actual_pos + mod['segment_start_offset']
                token_end = token_start + mod['segment_length']
                
                # Create alignment token with metadata
                token_metadata = {
                    "timeBegin": mod['time_start'],
                    "timeEnd": mod['time_end']
                }
                token_metadata.update(mod['metadata'])  # Add any model-specific metadata
                if prov_source:
                    # Provenance: machine-made until a human verifies it.
                    token_metadata.update(stamp_inferred(prov_source))
                
                new_alignment_tokens.append({
                    "token_layer_id": alignment_token_layer_id,
                    "text": text_id,
                    "begin": token_start,
                    "end": token_end,
                    "metadata": token_metadata
                })
                if mod['placed']:
                    placed_tokens.add(id(new_alignment_tokens[-1]))
                
                # Update cumulative offset for next insertion
                cumulative_offset += len(mod['new_text'])
            
            # Only a document whose segments are out of time order already
            # can be refused here: the plan leaves out new text whose place
            # would break the order.
            self._refuse_out_of_time_order(
                self._shifted(existing_alignment_tokens, text_modifications), new_alignment_tokens)

            self._write(client, document, text_id, text_modifications, new_alignment_tokens,
                        self._tokenize_layer(text_layer, word_token_layer_id),
                        existing_alignment_tokens, current_text, new_text,
                        sentence_token_layer_id, response_helper,
                        deleted_ids=deleted_ids, cuts=cuts, placed_tokens=placed_tokens)

        return counts

    @staticmethod
    def _pad(current_text: str, text_modifications: List[Dict]) -> None:
        """Give each insert (in text order) a space before it when the
        character before it is not whitespace (JavaScript's, as the Media
        tab reads it), and one after it when the text
        after it does not start with whitespace, so a segment's text never runs
        into the text beside it: "one" and "two three" make "one two three".
        Inserts at one place stand in the order given, each apart from the one
        before it."""
        # The whitespace that stood before or after a replaced text stays
        # there: a new segment placed by time just before the replacement
        # takes its leading whitespace, one just after it its trailing.
        runs: Dict[int, List[Dict]] = {}
        for mod in text_modifications:
            runs.setdefault(mod['position'], []).append(mod)
        for run in runs.values():
            for k in range(len(run) - 1, 0, -1):
                if run[k].get('lead_ws') and not run[k - 1]['placed']:
                    run[k - 1]['lead_ws'], run[k]['lead_ws'] = run[k]['lead_ws'], ''
            for k in range(len(run) - 1):
                if run[k].get('trail_ws') and not run[k + 1]['placed']:
                    run[k + 1]['trail_ws'], run[k]['trail_ws'] = run[k]['trail_ws'], ''
        for i, mod in enumerate(text_modifications):
            pos = mod['position']
            prev = text_modifications[i - 1] if i > 0 else None
            if prev is not None and prev['position'] == pos:
                before = prev['new_text'][-1:]
            else:
                before = current_text[pos - 1:pos]
            nxt = text_modifications[i + 1] if i + 1 < len(text_modifications) else None
            after = '' if nxt is not None and nxt['position'] == pos else current_text[pos:pos + 1]
            # The whitespace that stood around the text it replaces, if any,
            # else a space, and nothing at an edge or beside whitespace.
            lead = (mod.get('lead_ws') or ' ') if before and not is_js_space(before) else ''
            trail = (mod.get('trail_ws') or ' ') if after and not is_js_space(after) else ''
            mod['new_text'] = lead + mod['new_text'] + trail
            mod['segment_start_offset'] = len(lead)

    @staticmethod
    def _tokenize_layer(text_layer: Dict, word_token_layer_id: Optional[str]) -> Optional[str]:
        """The word layer the text write names for "Tokenize new text", or
        None when there is none or its config has the setting off."""
        layer = next((tl for tl in text_layer.get("token_layers", [])
                      if word_token_layer_id and tl.get("id") == word_token_layer_id), None)
        return word_token_layer_id if layer is not None and read_tokenize_new_text(layer.get("config")) else None

    def _write(self, client, document, text_id, text_modifications, new_alignment_tokens, tokenize_layer,
               existing_alignment_tokens, current_text, new_text, sentence_token_layer_id,
               response_helper, deleted_ids=(), cuts=(), placed_tokens=frozenset()):
        """The run's one batch: the segments it replaces deleted with their
        text (``cuts``, in the body as the delete before each left it), then
        the new text, with the words the server makes for it on
        ``tokenize_layer``, the segments and the sentences. ``document`` and
        ``current_text`` are as the deletes leave them."""
        # Begin atomic batch operation
        response_helper.progress(88, "Saving…")
        with client.batched() as b:
            if deleted_ids:
                # The segments first, then their text, which takes the words,
                # morphemes and sentences wholly on it with what hangs on
                # them. A text save of its own, so the save of the new text
                # finds the sentences as these deletes leave them.
                b.tokens.bulk_delete(list(deleted_ids))
                b.texts.update(text_id, [{"type": "delete", "index": x, "value": y - x} for x, y in cuts])

            # Build explicit insert ops rather than passing the full new_text
            # string. Passing a string would make the server run an editscript
            # diff that CAN synthesize replacement (:r) ops covering deletions;
            # if such a synthesized delete fully covered an existing sentence,
            # that sentence row would be gone by the time bulk_delete(sentence_ids)
            # ran (partitioning layers require deleting ALL or none), causing a
            # 400 and full batch rollback. ASR is insert-only by construction,
            # so emit explicit :insert directives — they cannot synthesize deletes.
            #
            # Edit ops MUST be applied left-to-right against the ORIGINAL text
            # (the server's apply-text-edits applies them in sequence and each
            # op's index is into the text as of that point). Our text_modifications
            # are sorted by 'position' (= insertion index in the original text),
            # and we tracked cumulative_offset against the previous original
            # positions, so by emitting them in order with an index that reflects
            # the already-applied earlier inserts we exactly reproduce the
            # new_text we built locally.
            edit_ops = []
            running_offset = 0
            for mod in text_modifications:
                edit_ops.append({
                    "type": "insert",
                    "index": mod['position'] + running_offset,
                    "value": mod['new_text'],
                })
                running_offset += len(mod['new_text'])
            b.texts.update(text_id, edit_ops, tokenize_layer=tokenize_layer)
        
            # Create alignment tokens
            if new_alignment_tokens:
                response_helper.progress(90, f"Aligning {len(new_alignment_tokens)} segment{'' if len(new_alignment_tokens) == 1 else 's'}…")
                b.tokens.bulk_create(new_alignment_tokens)

            # NOTE: Do NOT update existing alignment-token positions here. The
            # server-side text-edit cascade (apply-text-edits + compensate-after-cascade)
            # already shifts/reindexes those tokens when texts.update runs. Applying
            # our own shifts in the same batch would double-shift them
            # (original + 2 * delta). The text-edit cascade is sufficient.

            # Update sentence partitioning
            if sentence_token_layer_id:
                response_helper.progress(92, "Updating the sentences…")
                self._update_sentence_partitioning(
                    b, document, text_id, sentence_token_layer_id,
                    existing_alignment_tokens, new_alignment_tokens, current_text, new_text, text_modifications,
                    placed_tokens=placed_tokens,
                )

            # All queued ops are submitted atomically when this
            # `with client.batched()` block exits.
            response_helper.progress(95, "Saving…")

    def _find_text_insertion_position(self, current_text: str, existing_alignment_tokens: List[Dict], target_time: float) -> int:
        """Find the best position in text to insert a word based on its timestamp"""
        
        if not existing_alignment_tokens:
            return len(current_text)

        # Sort existing tokens by time to ensure proper temporal ordering
        tokens_by_time = sorted(existing_alignment_tokens, key=lambda t: t.get("metadata", {}).get("timeBegin", 0))
        
        # Find the position based on temporal ordering
        for i, token in enumerate(tokens_by_time):
            token_time = token.get("metadata", {}).get("timeBegin", 0)
            
            if target_time < token_time:
                # Insert before this token temporally
                # We need to find the correct position that maintains temporal ordering
                if i == 0:
                    # Insert at the beginning of text if this is the first token temporally
                    return 0
                else:
                    # Insert after the previous token (temporally)
                    # But we need to ensure we don't violate ordering with the current token
                    prev_token = tokens_by_time[i - 1]
                    current_token = token
                    
                    # If the current token's position is before the previous token's end,
                    # we need to insert before the current token instead
                    if current_token["begin"] < prev_token["end"]:
                        print(f"WARNING: Temporal ordering conflict detected. Inserting before conflicting token.")
                        return current_token["begin"]
                    else:
                        return prev_token["end"]
        
        # If we get here, insert after the last token (temporally)
        last_token = tokens_by_time[-1]
        return last_token["end"]
    
    @staticmethod
    def _past_words(pos: int, text_layer: Dict, segments: List[Dict], skip: set, start: float) -> int:
        """``pos`` moved to the end of the word it falls inside, if any (a
        segment that ends inside a word), so new text never goes into a word
        and under its gloss (REV-ASR R3). Refused when that end lies inside a
        segment: nothing is written."""
        tokens = [t for tl in text_layer.get("token_layers", []) if tl.get("id") not in skip
                  for t in tl.get("tokens") or []]
        moved = pos
        while True:
            inside = [t["end"] for t in tokens if t["begin"] < moved < t["end"]]
            if not inside:
                break
            moved = max(inside)
        if moved != pos and any(a["begin"] < moved < a["end"] for a in segments):
            raise Refusal(
                f"The new segment at {start:g} s has no place in the text: the segment before it ends "
                f"inside a word that runs into the next segment. Nothing was written.")
        return moved

    @staticmethod
    def _past_sentence(pos: int, body: str, text_layer: Dict, sentence_layer_id: Optional[str],
                       segments: List[Dict]) -> int:
        """``pos`` moved to the end of the sentence it falls inside when the
        rest of that sentence is text of no segment (a person's note after
        the segment before it), so new text never cuts a sentence there and
        the note stays beside the text it followed."""
        layer = next((tl for tl in text_layer.get("token_layers", []) if tl.get("id") == sentence_layer_id), None)
        for t in (layer or {}).get("tokens") or []:
            if t["begin"] < pos < t["end"]:
                rest_has_text = any(not is_js_space(ch) for ch in body[pos:t["end"]])
                if rest_has_text and not any(pos <= a["begin"] < t["end"] for a in segments):
                    return t["end"]
        return pos

    @staticmethod
    def _shifted(tokens: List[Dict], text_modifications: List[Dict]) -> List[Dict]:
        """``tokens`` at their places once ``text_modifications`` are inserted
        (an insert at a token's begin goes before it)."""
        out = []
        for token in tokens:
            begin = token.get("begin", 0)
            shift = sum(len(mod['new_text']) for mod in text_modifications if mod['position'] <= begin)
            out.append({**token, "begin": begin + shift, "end": token.get("end", 0) + shift})
        return out

    @staticmethod
    def _refuse_out_of_time_order(existing: List[Dict], new: List[Dict]) -> None:
        """Refuse, before anything is written, a new segment that stands in the
        text before a segment that begins earlier in time, or after one that
        begins later. Segments already out of order among themselves are left
        as a person put them."""
        def time(t):
            return (t.get("metadata") or {}).get("timeBegin", 0)
        tokens = sorted([(time(t), t["begin"], False) for t in existing]
                        + [(time(t), t["begin"], True) for t in new])
        # The furthest text position of a segment strictly earlier in time,
        # and the nearest of one strictly later, for each time.
        times = sorted({t for t, _, _ in tokens})
        latest_before, pos_max = {}, -1
        earliest_after, pos_min = {}, float('inf')
        by_time = {}
        for t, pos, _ in tokens:
            by_time.setdefault(t, []).append(pos)
        for t in times:
            latest_before[t] = pos_max
            pos_max = max(pos_max, max(by_time[t]))
        for t in reversed(times):
            earliest_after[t] = pos_min
            pos_min = min(pos_min, min(by_time[t]))
        for t, pos, is_new in tokens:
            if not is_new:
                continue
            after = latest_before[t] >= pos
            if not after and earliest_after[t] > pos:
                continue
            # The segment in the way: earlier in time and after it in the
            # text, or later in time and before it.
            u, _, other_new = next(x for x in tokens
                                   if ((x[0] < t and x[1] >= pos) if after
                                       else (x[0] > t and x[1] <= pos)))
            whose = 'new segment' if other_new else "document's segment"
            raise Refusal(
                f"The new segment at {t:g} s has no place in time order: the {whose} at {u:g} s "
                f"stands {'after' if after else 'before'} it in the text. Put the document's "
                f"segments in time order first. Nothing was written.")

    def _update_sentence_partitioning(self, batch, document: Dict, text_id: str, sentence_token_layer_id: str,
                                     existing_alignment_tokens: List[Dict], new_alignment_tokens: List[Dict],
                                     original_text: str, updated_text: str, text_modifications: List[Dict],
                                     placed_tokens=frozenset()):
        """
        Give each new segment a sentence of its own, on the batch it is handed.

        A sentence runs from the end of the segment before it in the text to
        the end of its own segment, and starts no earlier than its own text. A
        layer with no sentences gets a whole partition so (bulk create). Otherwise no sentence is deleted: the
        sentences as the inserts leave them are split at the new segments'
        boundaries (``tokens.split``), so every word nested in them, and every
        annotation on a sentence or a word, stays (REV-R4-TOK F1: a full reset
        deleted every sentence, and the core took the nested words and their
        glosses with them). A boundary that already is one, or that lies
        inside a word, or that would leave a sentence of whitespace alone, is
        left alone. A cut whose left piece is new text alone keeps the old
        sentence on the right (``keep='right'``), so its annotations stay on
        its own text.
        """
        # The text layer holding the sentence layer, found by the layer and
        # not by the text: a text this run made is not in the read
        # (REV-ASR R5).
        sentence_token_layer = None
        text_layer = None
        for tl in document["text_layers"]:
            for token_layer in tl.get("token_layers", []):
                if token_layer["id"] == sentence_token_layer_id:
                    text_layer, sentence_token_layer = tl, token_layer
                    break
            if text_layer is not None:
                break

        if not sentence_token_layer or not new_alignment_tokens:
            return

        existing_sentence_tokens = sentence_token_layer.get("tokens", [])
        text_length = len(updated_text)
        if text_length <= 0:
            return

        all_alignment_tokens = sorted(self._shifted(existing_alignment_tokens, text_modifications)
                                      + list(new_alignment_tokens), key=lambda t: t["begin"])

        if not existing_sentence_tokens:
            new_sentences = self._create_sentences_from_alignment_tokens(
                all_alignment_tokens, text_id, sentence_token_layer_id,
                full_text=updated_text, text_start=0, text_end=text_length
            )
            batch.tokens.bulk_create([{"token_layer_id": sentence_token_layer_id, "text": text_id, **r}
                                      for r in partition(new_sentences, text_length)])
            return

        # The sentences as the inserts leave them: text inserted at a boundary
        # goes to the sentence before it, as the core puts it.
        def moved(p: int, start: bool) -> int:
            if start and p == 0:
                return 0
            return p + sum(len(m['new_text']) for m in text_modifications if m['position'] <= p)

        sentences = sorted([moved(t["begin"], True), moved(t["end"], False), t["id"]]
                           for t in existing_sentence_tokens)
        # Every other token over the text (the words and morphemes nested in
        # the sentences), where the inserts leave it. The words the server
        # makes for the inserted text lie inside it, between the cuts below.
        # An insert at a token's edge stands outside it (the inserts are
        # padded with whitespace, `_pad`).
        def shift(p: int, inclusive: bool) -> int:
            return p + sum(len(m['new_text']) for m in text_modifications
                           if (m['position'] <= p if inclusive else m['position'] < p))

        skip = {sentence_token_layer_id} | {a.get("token_layer_id") for a in new_alignment_tokens}
        inner = [(shift(t["begin"], True), shift(t["end"], False))
                 for tl in (text_layer or {}).get("token_layers", []) if tl["id"] not in skip
                 for t in tl.get("tokens", [])]

        def blank(a: int, z: int) -> bool:
            return all(is_js_space(c) for c in updated_text[a:z])

        # Where each insert stands in the new text, and which characters are
        # new.
        typed = [False] * text_length
        starts = []
        offset = 0
        for m in text_modifications:
            a = m['position'] + offset
            starts.append(a)
            for x in range(a, a + len(m['new_text'])):
                typed[x] = True
            offset += len(m['new_text'])

        def only_new(a: int, z: int) -> bool:
            return all(typed[x] or is_js_space(updated_text[x]) for x in range(a, z))

        # Each new segment is cut at its own insertion point and at its end
        # (REV-ASR R2), and at the end of the segment before it in the text.
        # One that replaces segments (``placed_tokens``) went where a sentence
        # of theirs stood, so its sentence is its own insert and the text
        # before it keeps its sentence.
        new_ids = {id(t) for t in new_alignment_tokens}
        boundaries = set(starts)
        for k, token in enumerate(all_alignment_tokens):
            if id(token) in new_ids:
                boundaries.add(token["end"])
                # Not across text of no segment (a person's note after the
                # segment before it): the note keeps its sentence.
                if (k > 0 and id(token) not in placed_tokens
                        and only_new(all_alignment_tokens[k - 1]["end"], token["begin"])):
                    boundaries.add(all_alignment_tokens[k - 1]["end"])
        for b in sorted(boundaries):
            if not 0 < b < text_length:
                continue
            hit = next((s for s in sentences if s[0] < b < s[1]), None)
            if hit is None or any(ib < b < ie for ib, ie in inner):
                continue
            # Never a sentence of whitespace alone: the boundary already
            # there past a line break stands for this one.
            if blank(hit[0], b) or blank(b, hit[1]):
                continue
            made = uuid7()
            if only_new(hit[0], b):
                # The left piece is new text alone (a transcription put in
                # front of a sentence's own text): the sentence keeps its id,
                # translation, notes and comments on its own text, the right
                # half (REV-ASR R1).
                batch.tokens.split(hit[2], b, id=made, keep='right')
                sentences.append([hit[0], b, made])
                hit[0] = b
            else:
                batch.tokens.split(hit[2], b, id=made)
                sentences.append([b, hit[1], made])
                hit[1] = b
            sentences.sort()

    def _create_sentences_from_alignment_tokens(self, alignment_tokens: List[Dict], text_id: str, 
                                               sentence_token_layer_id: str, full_text: str = "",
                                               text_start: int = 0, text_end: Optional[int] = None) -> List[Dict]:
        """
        Create sentence tokens that maintain partitioning invariant
        
        Creates sentences that span from one alignment token to the next,
        ensuring all characters in the text range are covered by exactly one sentence.
        """
        if not alignment_tokens:
            return []
        
        # Sort alignment tokens by position
        sorted_tokens = sorted(alignment_tokens, key=lambda t: t["begin"])
        sentences = []
        
        # If we have full text info, use it for proper partitioning
        if full_text and text_end is None:
            text_end = len(full_text)
        
        # Create sentences that span from token to token
        for i, token in enumerate(sorted_tokens):
            if i == 0:
                # First sentence: from text start to end of first token
                sentence_start = text_start
            else:
                # Subsequent sentences: from end of previous token to end of current token
                sentence_start = sorted_tokens[i-1]["end"]
            
            sentence_end = token["end"]
            
            sentences.append({
                "token_layer_id": sentence_token_layer_id,
                "text": text_id,
                "begin": sentence_start,
                "end": sentence_end
            })
        
        # If we have text_end info, create final sentence from last token to text end
        if text_end is not None and sorted_tokens:
            last_token_end = sorted_tokens[-1]["end"]
            if last_token_end < text_end:
                sentences.append({
                    "token_layer_id": sentence_token_layer_id,
                    "text": text_id,
                    "begin": last_token_end,
                    "end": text_end
                })
        
        return sentences