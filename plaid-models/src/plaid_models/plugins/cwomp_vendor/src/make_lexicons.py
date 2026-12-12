#!/usr/bin/env python3

import hydra
from omegaconf import DictConfig, OmegaConf
import csv
from collections import defaultdict, Counter
from pathlib import Path
from typing import List

from data_utils import DataFile, get_data_file_path, load_language_codes


class LexiconGenerator:
    """Generate word and morpheme lexicons from data"""

    def __init__(self, cfg: DictConfig):
        self.cfg = cfg
        self.output_dir = Path(cfg.output_dir) if cfg.output_dir else Path("outputs") / "lexicons" / cfg.language

        # Get language codes from config
        language_codes = load_language_codes()
        if self.cfg.language not in language_codes:
            raise ValueError(f"Unknown language: {self.cfg.language}. Available: {list(language_codes.keys())}")

    def load_data(self, split: str):
        """Load data for a specific split"""
        print(f"Loading {split} data for language: {self.cfg.language}")

        # Use get_data_file_path to get the file path
        # Pass empty string as data_dir since the path is built relative to project root
        data_file = get_data_file_path(self.cfg.language, split, self.cfg.track, "")

        if not data_file.exists():
            raise FileNotFoundError(f"{split.capitalize()} data not found at {data_file}")

        data = DataFile(str(data_file))
        print(f"Loaded {len(data)} {split} samples")
        return data

    def parse_morpheme_boundaries(self, segmented: str) -> List[str]:
        """Parse segmented text into individual morphemes"""
        if not segmented:
            return []

        # Split on morpheme boundaries (- and =)
        # Keep the boundary markers with the morphemes for classification
        morphemes = []
        current = ""

        for char in segmented:
            if char in ['-', '=']:
                if current:
                    morphemes.append(current)
                    current = ""
                # Start new morpheme with boundary marker
                current = char
            else:
                current += char

        # Add final morpheme
        if current:
            morphemes.append(current)

        return morphemes

    def clean_morpheme(self, morpheme: str) -> str:
        """Remove boundary markers from morpheme"""
        return morpheme.lstrip('-=')

    def clean_word_form(self, word: str) -> str:
        """Clean word form by removing punctuation except apostrophes"""
        import string
        # Create punctuation set excluding apostrophes
        punct_to_remove = string.punctuation.replace("'", "").replace("'", "").replace("`", "")
        # Remove punctuation from end and beginning
        cleaned = word.strip(punct_to_remove)
        return cleaned

    def process_data(self, data):
        """Process data to build word and morpheme lexicons"""
        # Data structures for lexicons
        word_lexicon = defaultdict(lambda: defaultdict(Counter))  # surface_word -> {segmentation -> gloss_counter}
        morpheme_lexicon = defaultdict(Counter)  # morpheme -> gloss_counter

        for datum in data:
            if not datum.segmented or not datum.gloss or not datum.transcript:
                continue

            # Split transcript into words
            transcript_words = datum.transcript.split()
            segmented_words = datum.segmented.split()
            gloss_words = datum.gloss.split()

            # Skip if word counts don't match
            if len(transcript_words) != len(segmented_words) or len(transcript_words) != len(gloss_words):
                continue

            # Process each word
            for surface_word, segmented_word, gloss_word in zip(transcript_words, segmented_words, gloss_words):
                # Clean surface word (remove punctuation except apostrophes)
                cleaned_surface_word = self.clean_word_form(surface_word)

                # Add to word lexicon (only if not empty after cleaning)
                if cleaned_surface_word:
                    word_lexicon[cleaned_surface_word][segmented_word][gloss_word] += 1

                # Process morphemes
                morphemes = self.parse_morpheme_boundaries(segmented_word)
                # Parse gloss boundaries the same way (handling both - and =)
                morpheme_glosses = self.parse_morpheme_boundaries(gloss_word)

                # Handle morpheme-gloss alignment
                if len(morphemes) == len(morpheme_glosses):
                    for morpheme, gloss in zip(morphemes, morpheme_glosses):
                        clean_morpheme = self.clean_morpheme(morpheme)
                        clean_gloss = self.clean_morpheme(gloss)  # Remove boundary markers from gloss too
                        if clean_morpheme and clean_gloss:  # Skip empty morphemes/glosses
                            # Use cleaned morpheme as key to avoid duplicates
                            morpheme_lexicon[clean_morpheme][clean_gloss] += 1
                else:
                    # If alignment fails, try to handle common cases
                    for morpheme in morphemes:
                        clean_morpheme = self.clean_morpheme(morpheme)
                        if clean_morpheme:
                            # Use cleaned morpheme as key
                            morpheme_lexicon[clean_morpheme][gloss_word] += 1

        return word_lexicon, morpheme_lexicon

    def generate_word_lexicon_csv(self, word_lexicon, split: str) -> str:
        """Generate word lexicon CSV for a specific split"""
        print(f"Generating word lexicon CSV for {split}...")

        # Create output directory if it doesn't exist
        self.output_dir.mkdir(parents=True, exist_ok=True)

        csv_path = self.output_dir / f"word_lexicon_{split}.csv"

        # Prepare data for CSV
        csv_data = []

        for surface_word, segmentations in word_lexicon.items():
            for segmentation, glosses in segmentations.items():
                for gloss, frequency in glosses.items():
                    # Normalize surface word: lowercase unless underlying starts with capital (proper noun)
                    normalized_surface_word = surface_word
                    if segmentation and not segmentation[0].isupper():
                        normalized_surface_word = surface_word.lower()

                    csv_data.append({
                        'surface_word': normalized_surface_word,
                        'segmentation': segmentation,
                        'gloss': gloss,
                        'frequency': frequency
                    })

        # Sort: alphabetically by surface word, then by frequency (descending)
        csv_data.sort(key=lambda x: (x['surface_word'], -x['frequency']))

        # Write CSV
        with open(csv_path, 'w', newline='', encoding='utf-8') as f:
            writer = csv.DictWriter(f, fieldnames=['surface_word', 'segmentation', 'gloss', 'frequency'])
            writer.writeheader()
            writer.writerows(csv_data)

        print(f"Word lexicon saved to: {csv_path} ({len(csv_data)} entries)")
        return csv_path

    def generate_morpheme_lexicon_csv(self, morpheme_lexicon, split: str) -> str:
        """Generate morpheme lexicon CSV for a specific split"""
        print(f"Generating morpheme lexicon CSV for {split}...")

        # Create output directory if it doesn't exist
        self.output_dir.mkdir(parents=True, exist_ok=True)

        csv_path = self.output_dir / f"morpheme_lexicon_{split}.csv"

        # Prepare data for CSV
        csv_data = []

        for morpheme, glosses in morpheme_lexicon.items():
            for gloss, frequency in glosses.items():
                # morpheme is already cleaned, no need to clean again
                csv_data.append({
                    'morpheme': morpheme,
                    'gloss': gloss,
                    'frequency': frequency
                })

        # Sort: alphabetically by morpheme, then by frequency (descending)
        csv_data.sort(key=lambda x: (x['morpheme'], -x['frequency']))

        # Write CSV
        with open(csv_path, 'w', newline='', encoding='utf-8') as f:
            writer = csv.DictWriter(f, fieldnames=['morpheme', 'gloss', 'frequency'])
            writer.writeheader()
            writer.writerows(csv_data)

        print(f"Morpheme lexicon saved to: {csv_path} ({len(csv_data)} entries)")
        return csv_path

    def generate_lexicons_for_split(self, split: str):
        """Generate word and morpheme lexicons for a specific split"""
        print(f"\n{'='*60}")
        print(f"Processing {split.upper()} split")
        print(f"{'='*60}")

        # Load data for this split
        data = self.load_data(split)

        # Process data
        print(f"Processing {split} data...")
        word_lexicon, morpheme_lexicon = self.process_data(data)

        # Generate CSVs
        word_csv = self.generate_word_lexicon_csv(word_lexicon, split)
        morpheme_csv = self.generate_morpheme_lexicon_csv(morpheme_lexicon, split)

        # Print statistics
        unique_words = len(word_lexicon)
        unique_morphemes = len(morpheme_lexicon)

        print(f"\n{split.capitalize()} Lexicon Statistics:")
        print(f"  Unique surface words: {unique_words}")
        print(f"  Unique morpheme forms: {unique_morphemes}")

        return word_csv, morpheme_csv

    def generate_all_lexicons(self):
        """Generate lexicons for all splits (train, dev, test)"""
        splits = ["train", "dev", "test"]
        results = {}

        for split in splits:
            try:
                word_csv, morpheme_csv = self.generate_lexicons_for_split(split)
                results[split] = {"word": word_csv, "morpheme": morpheme_csv}
            except FileNotFoundError as e:
                print(f"\nWarning: Skipping {split} split - {e}")
                continue

        return results


@hydra.main(version_base=None, config_path="../config/hydra", config_name="make_lexicons")
def main(cfg: DictConfig) -> None:
    """Main lexicon generation function"""

    print(f"Starting lexicon generation with config:\n{OmegaConf.to_yaml(cfg)}")

    generator = LexiconGenerator(cfg)
    results = generator.generate_all_lexicons()

    print(f"\n{'='*60}")
    print("LEXICON GENERATION COMPLETE")
    print(f"{'='*60}")

    for split, files in results.items():
        print(f"\n{split.upper()} split:")
        print(f"  Word lexicon: {files['word']}")
        print(f"  Morpheme lexicon: {files['morpheme']}")


if __name__ == "__main__":
    main()