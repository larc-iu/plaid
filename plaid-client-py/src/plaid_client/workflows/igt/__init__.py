"""
Interlinear analysis workflow framework.

The model-independent half of an IGT ``analyze`` service: read a document
into sentences > words > morphemes with their annotations and links and
classify each word under the provenance write contract (:mod:`derive`);
parse a proposer's interleaved ``GLOSS(seg)-GLOSS(seg)`` output and align
it back onto the input words (:mod:`interlinear`); and write the resulting
analyses as morpheme chains + gloss spans in budgeted atomic batches,
stamped machine-made with the recorded prediction (:mod:`write`). Also
reads the tagsets a project holds its fields to, so a proposer can be shown
the values in use before it answers (:mod:`tagsets`); nothing enforces
them, and a value off the list is written as proposed for a person to see.

A proposer (PolyGloss, an LLM, a rule engine) only has to turn a sentence's
words (and free translation) into one interleaved line per sentence; see
``plaid-igt/services/igt_analyze_polygloss.py`` for the template.
"""

from .derive import (derive, NoGlossField, precedence, field_layer_id, word_state, select_targets, virtual_morpheme,
                     persons_form, typed_whole, fits_typed, lower_form, small_letterings, same_but_for_case,
                     entry_types_of, project_entry_types,
                     linked_entry_type, morph_type, gloss_of, pieces_said, in_pieces)
from .ignored import is_token_ignored
from .interlinear import (
    ParsedWord,
    parse_interleaved,
    align_words,
    analysis_for,
    similarity,
    clitic_side_of_boundary,
    clitic_types,
    ALIGN_THRESHOLD,
)
from .pieces import (PIECE_GAPS_KEY, PIECE_SEPARATOR, piece_gaps_of, separators_in, pieces_of_form, layout_pieces,
                     gaps_of_display, gaps_after_insert, gaps_after_remove, join_typed_pieces, spelled_piece,
                     joined_pieces)
from .word_times import (TIMING_KEY, read_timing, is_current_timing, current_timing, new_timing, placed_timing,
                         confirmed_timing, respelled_timing, merged_timing, trimmed_timing, timing_patch,
                         timing_problem, words_by_segment, check_timings, usable_timings)
from .entry_forms import MORPH_TYPES, entry_form, decorate_with_affix_markers
from .write import write_analyses, writable_plans, chunk_plans, analysis_result, BATCH_OP_BUDGET
from .tagsets import (
    MODES,
    normalize_tagset,
    read_tagsets,
    read_tagset_name,
    resolve_tagset,
    field_constraints,
    tagset_for,
    vocab_tagset_for,
    governed_fields,
    mode_rule,
    value_lines,
)

__all__ = [
    'derive', 'NoGlossField', 'precedence', 'field_layer_id', 'word_state', 'select_targets', 'is_token_ignored', 'virtual_morpheme',
    'persons_form', 'typed_whole', 'fits_typed', 'lower_form', 'small_letterings', 'same_but_for_case',
    'PIECE_GAPS_KEY', 'PIECE_SEPARATOR', 'piece_gaps_of', 'separators_in', 'pieces_of_form', 'layout_pieces',
    'gaps_of_display', 'gaps_after_insert', 'gaps_after_remove', 'join_typed_pieces', 'spelled_piece',
    'joined_pieces', 'pieces_said', 'in_pieces',
    'TIMING_KEY', 'read_timing', 'is_current_timing', 'current_timing', 'new_timing', 'placed_timing',
    'confirmed_timing', 'respelled_timing', 'merged_timing', 'trimmed_timing', 'timing_patch',
    'timing_problem', 'words_by_segment', 'check_timings', 'usable_timings',
    'entry_types_of', 'project_entry_types', 'linked_entry_type', 'morph_type', 'gloss_of',
    'ParsedWord', 'parse_interleaved', 'align_words', 'analysis_for', 'similarity',
    'clitic_side_of_boundary', 'clitic_types', 'ALIGN_THRESHOLD',
    'write_analyses', 'writable_plans', 'chunk_plans', 'analysis_result', 'BATCH_OP_BUDGET',
    'MODES', 'normalize_tagset', 'read_tagsets', 'read_tagset_name', 'resolve_tagset', 'field_constraints',
    'tagset_for', 'vocab_tagset_for', 'governed_fields', 'mode_rule', 'value_lines',
    'MORPH_TYPES', 'entry_form', 'decorate_with_affix_markers',
]
