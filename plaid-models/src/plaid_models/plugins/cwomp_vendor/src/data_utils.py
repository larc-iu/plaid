import json
import os
from pathlib import Path

from torch.utils.data import DataLoader

def load_language_codes():
    """Load language codes from config file"""
    config_path = Path(__file__).parent.parent / 'config' / 'languages.json'
    with open(config_path, 'r', encoding='utf-8') as f:
        config = json.load(f)
    return config['language_codes']

def get_data_file_path(language, split, track, data_dir):
    """Get the full path to a data file"""
    language_codes = load_language_codes()
    if language not in language_codes:
        raise ValueError(f"Unknown language: {language}. Available: {list(language_codes.keys())}")
    
    lang_code = language_codes[language]
    
    # Check for new_languages directory structure first (from project root)
    project_root = Path(__file__).parent.parent
    
    # Try both language code and full language name (lowercase)
    new_langs_path1 = project_root / 'data' / 'new_languages' / language / 'parsed' / f"{lang_code.lower()}-{split}"
    new_langs_path2 = project_root / 'data' / 'new_languages' / language / 'parsed' / f"{language.lower()}-{split}"
    
    if new_langs_path1.exists():
        return new_langs_path1
    elif new_langs_path2.exists():
        return new_langs_path2
    
    # Fall back to SIGMORPHON 2023 structure
    data_path = Path(data_dir) / 'data' / '2023glossingST' / 'data' / language
    # For SIGMORPHON files, use track2-uncovered format to get gloss data
    filename = f"{lang_code}-{split}-track2-uncovered"
    return data_path / filename

class DataFile:
    """Simple data file parser for SIGMORPHON 2023 format"""
    def __init__(self, fn, limit = None):
        with open(fn, 'r', encoding='utf-8') as f:
            raw_text = f.read().strip()
        chunks = raw_text.split('\n\n')
        if limit:
            chunks = chunks[:limit]
        self.data = [
            Datum(chunk)
            for chunk in chunks
        ]

    def __len__(self):
        return len(self.data)

    def __getitem__(self, idx):
        return self.data[idx]

def get_data_subset(data_file, from_idx=None, to_idx=None):
    """Get a subset of data based on index parameters
    
    Args:
        data_file: DataFile object
        from_idx: Start index (0-based), None for beginning
        to_idx: End index (0-based, inclusive), None for end
        
    Returns:
        List of Datum objects representing the subset
    """
    if from_idx is not None and to_idx is not None:
        return data_file[from_idx:to_idx + 1]
    elif from_idx is not None:
        return data_file[from_idx:]
    elif to_idx is not None:
        return data_file[:to_idx + 1]
    else:
        return data_file.data

class Datum:
    """Single data sample parser"""
    def __init__(self, raw_text):
        self.text = raw_text.strip()
        lines = self.text.splitlines()
        self.data = {}
        for line in lines:
            name, contents = line.split(' ', 1)
            name = name.lstrip('\\')
            self.data[name] = contents
        
        self.gloss = self.data.get('g', '')
        self.transcript = self.data.get('t', '')
        self.english = self.data.get('l', '')
        self.segmented = self.data.get('m', '')

    def __repr__(self):
        return self.text

class DataLoaderWithBatchSize:
    """
    Wrapper around DataLoader that exposes batch_size attribute.

    Needed for compatibility with sentence-transformers when using batch_sampler.
    """

    def __init__(self, dataloader: DataLoader, batch_size: int):
        self._dataloader = dataloader
        self.batch_size = batch_size

    def __iter__(self):
        return iter(self._dataloader)

    def __len__(self):
        return len(self._dataloader)

    def __getattr__(self, name):
        # Forward all other attributes to the wrapped dataloader
        return getattr(self._dataloader, name)