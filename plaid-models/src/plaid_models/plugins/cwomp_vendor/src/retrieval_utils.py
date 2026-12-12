#!/usr/bin/env python3
"""
Shared utilities for retrieval and reranking models.

Common functions for formatting queries, passages, parsing morphemes,
and validating data alignment.
"""
import csv
import re
from pathlib import Path
from typing import List, Dict, Set, Optional
import random
import logging

# Special token for masking unknown morpheme
MASK_TOKEN = "???"

# EOS token (default, can be overridden via config)
DEFAULT_EOS_TOKEN = "[EOS]"

logger = logging.getLogger(__name__)

def load_lexicon(language: str, split: str = "train") -> List[Dict[str, str]]:
    """
    Load morpheme lexicon from CSV.

    Args:
        language: Language name
        split: Data split ('train', 'dev', 'test')

    Returns:
        List of lexicon entries (dicts with 'morpheme', 'gloss', 'frequency')
    """
    lexicon_dir =  Path("outputs") / "lexicons" / language

    lexicon_path = lexicon_dir / f"morpheme_lexicon_{split}.csv"

    if not lexicon_path.exists():
        raise FileNotFoundError(
            f"Morpheme lexicon not found at {lexicon_path}. "
            f"Please run 'uv run src/make_lexicons.py language={language}' first."
        )

    lexicon = []
    with open(lexicon_path, 'r', encoding='utf-8') as f:
        reader = csv.DictReader(f)
        for row in reader:
            lexicon.append(row)

    return lexicon



def format_query(word: str, transcript: str = None, translation: str = None, use_translation: bool = False, use_transcript: bool = False, use_spaces: bool = False) -> str:
    """
    Format a query from word, transcript, and optional translation.

    Args:
        word: The word to query
        transcript: Full transcript (optional, not used in current implementation)
        translation: Translation text (optional)
        use_translation: Whether to include translation in query
        use_transcript: Whether to include full transcript in query
        use_spaces: Whether to force character level tokenization in the target language

    Returns:
        Formatted query string
    """
    query = f"Word: {' '.join(word) if use_spaces else word}"
    query = f"Word: {' '.join(word) if use_spaces else word}"
    if use_transcript:
        transcript_text = ' '.join(transcript) if use_spaces else transcript
        query += f"| Context: {transcript_text}"
    if use_translation:
        query += f"| Translation: {translation}"
    return query



def format_passage(lexicon_entry: Dict[str, str], use_spaces: bool = False) -> str:
    """
    Format a morpheme lexicon entry as a passage.

    Args:
        lexicon_entry: Dictionary with 'morpheme' and 'gloss' keys
        use_spaces: Whether to force character level tokenization in the target language

    Returns:
        Formatted passage string
    """
    return f"Morpheme: {' '.join(lexicon_entry['morpheme']) if use_spaces else lexicon_entry['morpheme']} | Gloss: {lexicon_entry['gloss']}"



def parse_morpheme_boundaries(word: str) -> List[str]:
    """
    Parse morpheme boundaries (handles both - and =).

    Args:
        word: Word with morpheme boundaries marked by - or =

    Returns:
        List of morphemes (boundary markers removed)
    """
    # Split on - or = while preserving the segments
    morphemes = re.split(r'[-=]', word)
    return [m for m in morphemes if m]  # Filter out empty strings


def clean_morpheme(morpheme: str) -> str:
    """
    Clean morpheme by removing boundary markers.

    Args:
        morpheme: Morpheme string potentially with boundary markers

    Returns:
        Cleaned morpheme string
    """
    return morpheme.strip().strip('-=').strip()


def get_relevant_morphemes(seg_word: str, gloss_word: str, lexicon: List[Dict[str, str]]) -> Set[int]:
    """
    Get indices of lexicon entries relevant to a word.

    Args:
        seg_word: Segmented word (e.g., "r-eti-näy")
        gloss_word: Glossed word (e.g., "IV-want-CND.CVB")
        lexicon: List of lexicon entries (dicts with 'morpheme' and 'gloss' keys)

    Returns:
        Set of lexicon indices that match morphemes in this word
    """
    relevant_indices = set()

    morphemes = parse_morpheme_boundaries(seg_word)
    morpheme_glosses = parse_morpheme_boundaries(gloss_word)

    if len(morphemes) != len(morpheme_glosses):
        return relevant_indices

    for morpheme, gloss in zip(morphemes, morpheme_glosses):
        clean_morph = clean_morpheme(morpheme)
        clean_gl = clean_morpheme(gloss)

        if clean_morph and clean_gl:
            for idx, entry in enumerate(lexicon):
                if entry['morpheme'] == clean_morph and entry['gloss'] == clean_gl:
                    relevant_indices.add(idx)

    return relevant_indices


def validate_word_alignment(transcript_words: List[str], segmented_words: List[str], gloss_words: List[str]) -> bool:
    """
    Validate that word-level alignment is correct.

    Args:
        transcript_words: List of words from transcript
        segmented_words: List of segmented words
        gloss_words: List of glossed words

    Returns:
        True if all lists have same length, False otherwise
    """
    return len(transcript_words) == len(segmented_words) == len(gloss_words)


def validate_morpheme_alignment(seg_word: str, gloss_word: str) -> bool:
    """
    Validate that morpheme-level alignment is correct.

    Args:
        seg_word: Segmented word
        gloss_word: Glossed word

    Returns:
        True if both have same number of morphemes, False otherwise
    """
    morphemes = parse_morpheme_boundaries(seg_word)
    morpheme_glosses = parse_morpheme_boundaries(gloss_word)
    return len(morphemes) == len(morpheme_glosses)


def format_gloss_sequence(morphemes: List[str], glosses: List[str]) -> str:
    """
    Format a morpheme sequence with glosses as a single string for embedding.

    This preserves morpheme order (unlike mean pooling individual embeddings).

    Args:
        morphemes: List of morpheme strings (e.g., ['qazi', 'q', 'u', 'n'])
        glosses: List of gloss strings (e.g., ['work', 'PRET', 'PRS', 'CVB'])

    Returns:
        Formatted string like "qazi-q-u-n | work-PRET-PRS-CVB"
    """
    seg_str = '-'.join(morphemes)
    gloss_str = '-'.join(glosses)
    return f"{seg_str} | {gloss_str}"


def format_reranker_input(word: str, segmentation: str) -> str:
    """
    Format input for the reranker cross-encoder.

    Args:
        word: The original word (e.g., "nesiq")
        segmentation: The segmented form (e.g., "nesi-q")

    Returns:
        Formatted string like "nesiq | nesi-q"
    """
    return f"{word} | {segmentation}"


def format_gloss_sequence_from_dicts(morpheme_dicts: List[Dict[str, str]]) -> str:
    """
    Format a morpheme sequence from dicts as a single string for embedding.

    Args:
        morpheme_dicts: List of dicts with 'morpheme' and 'gloss' keys

    Returns:
        Formatted string like "qazi-q-u-n | work-PRET-PRS-CVB"
    """
    if not morpheme_dicts:
        return ""
    morphemes = [m['morpheme'] for m in morpheme_dicts]
    glosses = [m['gloss'] for m in morpheme_dicts]
    return format_gloss_sequence(morphemes, glosses)
