#!/usr/bin/env python3

import hydra
from omegaconf import DictConfig, OmegaConf
import csv
import random
from pathlib import Path
from typing import List, Tuple, Dict, Optional
from collections import defaultdict
from tqdm import tqdm
import torch
import torch.nn as nn
import torch.nn.functional as F
from torch.utils.data import Dataset, DataLoader
from torch.utils.tensorboard import SummaryWriter
from sentence_transformers import SentenceTransformer, util
import numpy as np
import sys
from data_utils import DataFile, get_data_file_path, load_language_codes
from models.pointer import PointerNetwork
from retrieval_utils import (
    format_query, format_passage, parse_morpheme_boundaries, load_lexicon,
    clean_morpheme, get_relevant_morphemes, validate_word_alignment,
    validate_morpheme_alignment
)



if not torch.cuda.is_available():
    print("CRITICAL ERROR: No GPU detected! Killing job to save resources.")
    # Exit with a non-zero status code to tell Slurm the job failed
    sys.exit(1) 

print(f"GPU detected: {torch.cuda.get_device_name(0)}")



class PointerDataset(Dataset):
    """Dataset for pointer network training using full vocabulary"""

    def __init__(
        self,
        queries: List[str],
        query_embeddings: torch.Tensor,
        target_vocab_indices_list: List[List[int]],  # List of GT morpheme vocab indices for each query
        input_embeddings_list: List[torch.Tensor],  # List of AR input embeddings (BOS + morphemes)
    ):
        """
        Args:
            queries: List of query strings
            query_embeddings: Tensor (num_queries, embedding_dim)
            target_vocab_indices_list: List of target vocab indices (including EOS) for each query
            input_embeddings_list: List of AR input embeddings (BOS + morpheme embeddings) for each query
        """
        self.queries = queries
        self.query_embeddings = query_embeddings
        self.target_vocab_indices_list = target_vocab_indices_list
        self.input_embeddings_list = input_embeddings_list

    def __len__(self):
        return len(self.queries)

    def __getitem__(self, idx):
        result = {
            'query_embedding': self.query_embeddings[idx],
            'input_embeddings': self.input_embeddings_list[idx],
            'target_indices': torch.tensor(self.target_vocab_indices_list[idx], dtype=torch.long)
        }
        return result


def collate_fn(batch):
    """Custom collate function for variable-length sequences"""
    max_seq_len = max(item['input_embeddings'].size(0) for item in batch)

    query_embeddings = []
    input_embeddings = []
    target_indices = []
    masks = []

    for item in batch:
        query_embeddings.append(item['query_embedding'])

        seq_len = item['input_embeddings'].size(0)
        emb_dim = item['input_embeddings'].size(1)

        # Pad input embeddings
        padded_input = torch.zeros(max_seq_len, emb_dim)
        padded_input[:seq_len] = item['input_embeddings']
        input_embeddings.append(padded_input)

        # Pad targets
        padded_target = torch.zeros(max_seq_len, dtype=torch.long)
        padded_target[:len(item['target_indices'])] = item['target_indices']
        target_indices.append(padded_target)

        # Create mask
        mask = torch.zeros(max_seq_len, dtype=torch.bool)
        mask[:seq_len] = True
        masks.append(mask)

    result = {
        'query_embedding': torch.stack(query_embeddings),
        'input_embeddings': torch.stack(input_embeddings),
        'target_indices': torch.stack(target_indices),
        'mask': torch.stack(masks)
    }
    return result


class PointerTrainer:
    """Train a pointer network on top of a frozen retrieval model"""

    def __init__(self, cfg: DictConfig):
        self.cfg = cfg

        self.output_dir = Path(self.cfg.output_dir) / f"pointer_{self.cfg.language}"
        self.output_dir.mkdir(parents=True, exist_ok=True)
        # Set random seed
        random.seed(self.cfg.seed)
        torch.manual_seed(self.cfg.seed)
        np.random.seed(self.cfg.seed)

        # Set device
        self.device = torch.device('cuda' if torch.cuda.is_available() else 'cpu')
        print(f"Using device: {self.device}")

       
        # Load frozen retrieval model
        retrieval_model_path_str = self.cfg.retrieval_model_path
        retrieval_model_path = Path(retrieval_model_path_str)
        is_local = retrieval_model_path.exists() or retrieval_model_path.is_absolute() or retrieval_model_path_str.startswith(("./", "../"))
        if is_local and not retrieval_model_path.exists():
            raise FileNotFoundError(f"Retrieval model not found at {retrieval_model_path_str}")

        print(f"Loading frozen retrieval model from: {self.cfg.retrieval_model_path}")
        self.retrieval_model = SentenceTransformer(retrieval_model_path_str)
        self.retrieval_model.eval()
        for param in self.retrieval_model.parameters():
            param.requires_grad = False
        self.retrieval_model = self.retrieval_model.to(self.device)

        self.embedding_dim = self.retrieval_model.get_sentence_embedding_dimension()
        print(f"Embedding dimension: {self.embedding_dim}")

        # Load lexicon
        self.lexicon = self.load_lexicon()
        print(f"Loaded {len(self.lexicon)} morpheme lexicon entries")

        # Build vocabulary: Create mapping from (morpheme, gloss) to vocab index
        # Vocab structure: (M0, M1, ..., M_{V-1}, EOS)
        self.vocab_to_idx = {}
        self.idx_to_vocab = {}
        for idx, entry in enumerate(self.lexicon):
            key = (entry['morpheme'], entry['gloss'])

        # Build vocabulary: Create mapping from (morpheme, gloss) to vocab index
        # Vocab structure: (M0, M1, ..., M_{V-1}, OOV, EOS)
        self.vocab_to_idx = {}
        self.idx_to_vocab = {}
        for idx, entry in enumerate(self.lexicon):
            key = (entry['morpheme'], entry['gloss'])
            self.vocab_to_idx[key] = idx
            self.idx_to_vocab[idx] = key

        self.vocab_size = len(self.lexicon)
        self.eos_idx = self.vocab_size  # EOS is at position vocab_size
        print(f"Vocabulary size: {self.vocab_size}, EOS idx: {self.eos_idx}")

        # Encode lexicon (full vocabulary)
        print("Encoding full vocabulary with frozen retrieval model...")
        self.vocab_embeddings = self.encode_lexicon()  # Will now include EOS

        # Encode special tokens
        print(f"Encoding special tokens...")
        with torch.no_grad():
            self.bos_embedding = self.retrieval_model.encode(
                self.cfg.bos_token,
                convert_to_tensor=True,
                show_progress_bar=False,
                device=self.device
            )
            self.eos_embedding = self.retrieval_model.encode(
                self.cfg.eos_token,
                convert_to_tensor=True,
                show_progress_bar=False,
                device=self.device
            )

        # Load data
        self.train_data = self.load_data("train")
        print(f"Loaded {len(self.train_data)} training examples")

        try:
            self.val_data = self.load_data("dev")
            print(f"Loaded {len(self.val_data)} validation examples")
        except FileNotFoundError:
            print("Warning: No validation data found.")
            self.val_data = None

        # Initialize pointer network
        print(f"Initializing pointer network...")
        self.pointer_net = PointerNetwork(
            embedding_dim=self.embedding_dim,
            vocab_size=self.vocab_size,
            num_blocks=self.cfg.num_blocks,
            num_heads=self.cfg.num_heads,
            dim_feedforward=self.cfg.dim_feedforward,
            dropout=self.cfg.dropout,
        ).to(self.device)

        # Log model size
        total_params = sum(p.numel() for p in self.pointer_net.parameters())
        trainable_params = sum(p.numel() for p in self.pointer_net.parameters() if p.requires_grad)
        print(f"Pointer network size:")
        print(f"  Total parameters: {total_params:,}")
        print(f"  Trainable parameters: {trainable_params:,}")

        # Setup tensorboard
        if self.cfg.use_tensorboard:
            from datetime import datetime
            timestamp = datetime.now().strftime("%Y-%m-%d_%H-%M-%S")
            tb_log_dir = self.output_dir / "runs" / timestamp
            tb_log_dir.mkdir(parents=True, exist_ok=True)
            self.writer = SummaryWriter(log_dir=str(tb_log_dir))
            print(f"TensorBoard logging enabled: {tb_log_dir}")
        else:
            self.writer = None

    def load_lexicon(self) -> List[Dict[str, str]]:
        """
        Load morpheme lexicon from CSV.

        Returns:
            lexicon: List of morpheme entries
        """
        lexicon = load_lexicon(self.cfg.language, "train")

        return lexicon

    def process_multilingual_lexicon(self, lexicon_list: List[Dict[str, str]]) -> Tuple[List[Dict[str, str]], set]:
        """
        Process a multilingual lexicon list, identify OOV morphemes.
        This is similar to load_lexicon but for a list of dicts.

        Returns:
            lexicon: List of morpheme entries
            oov_morphemes: Set of (morpheme, gloss, language) tuples to be replaced with OOV
        """
        oov_morphemes = set()
        if len(lexicon_list) > 0:
            # Sort by frequency
            try:
                sorted_lexicon = sorted(lexicon_list, key=lambda x: int(x['frequency']))
            except (ValueError, KeyError):
                print("Warning: Could not sort lexicon by frequency. OOV replacement might be suboptimal.")
                sorted_lexicon = lexicon_list

            threshold_idx = max(1, int(len(sorted_lexicon) * self.cfg.oov_replacement_threshold))
            for entry in sorted_lexicon[:threshold_idx]:
                key = (entry['morpheme'], entry['gloss'], entry['language'])
                oov_morphemes.add(key)

            print(f"Marked {len(oov_morphemes)} morpheme types (bottom {self.cfg.oov_replacement_threshold*100:.1f}%) as OOV")

        return lexicon_list, oov_morphemes

    def load_data(self, split: str, limit=None):
        """Load data for a specific split"""
        data_file = get_data_file_path(self.cfg.language, split, self.cfg.track, "")

        if not data_file.exists():
            raise FileNotFoundError(f"{split.capitalize()} data not found at {data_file}")

        return DataFile(str(data_file))

    def encode_lexicon(self) -> torch.Tensor:
        """
        Encode all lexicon entries plus special tokens.

        Returns:
            Tensor of shape (vocab_size+1, embedding_dim) containing:
            - vocab_size morpheme embeddings
            - EOS embedding
        """
        # Encode morphemes
        passages = [format_passage(entry, self.cfg.use_spaces) for entry in self.lexicon]
        morpheme_embeddings = self.retrieval_model.encode(
            passages,
            convert_to_tensor=True,
            show_progress_bar=True,
            batch_size=self.cfg.encode_batch_size,
            device=self.device
        )

        # Encode EOS token
        with torch.no_grad():
            eos_emb = self.retrieval_model.encode(
                self.cfg.eos_token,
                convert_to_tensor=True,
                show_progress_bar=False,
                device=self.device
            )

        # Concatenate: morphemes + EOS
        vocab_embeddings = torch.cat([
            morpheme_embeddings,
            eos_emb.unsqueeze(0)
        ], dim=0)

        return vocab_embeddings

    def prepare_dataset(self, data, split_name: str) -> PointerDataset:
        """Prepare dataset for pointer network training using full vocabulary"""
        print(f"\nPreparing {split_name} dataset...")

        # First pass: collect all queries and metadata
        queries = []
        query_metadata = []  # Store (seg_word, gloss_word, morphemes, morpheme_glosses, language)
        query_transcripts = []
        query_translations = []

        alignment_mismatches = 0
        morpheme_mismatches = 0

        for datum in tqdm(data, desc=f"Collecting {split_name} queries"):
            if not datum.transcript or not datum.segmented or not datum.gloss:
                continue

            transcript_words = datum.transcript.split()
            segmented_words = datum.segmented.split()
            gloss_words = datum.gloss.split()

            if not validate_word_alignment(transcript_words, segmented_words, gloss_words):
                alignment_mismatches += 1
                continue

            translation = datum.english if hasattr(datum, 'english') else None
            language = datum.language if hasattr(datum, 'language') else None


            for word, seg_word, gloss_word in zip(transcript_words, segmented_words, gloss_words):
                if not validate_morpheme_alignment(seg_word, gloss_word):
                    morpheme_mismatches += 1
                    continue

                # Format query
                query = format_query(word, datum.transcript, translation, self.cfg.use_translation, self.cfg.use_transcript, self.cfg.use_spaces)

                # Parse GT morphemes
                morphemes = parse_morpheme_boundaries(seg_word)
                morpheme_glosses = parse_morpheme_boundaries(gloss_word)

                queries.append(query)
                query_metadata.append((seg_word, gloss_word, morphemes, morpheme_glosses, language))
                query_transcripts.append(datum.transcript)
                query_translations.append(translation if translation else "")

        if alignment_mismatches > 0:
            print(f"Warning: Skipped {alignment_mismatches} samples due to alignment mismatch")
        if morpheme_mismatches > 0:
            print(f"Warning: Skipped {morpheme_mismatches} words due to morpheme mismatch")

        print(f"Created {len(queries)} {split_name} queries")

        # Second pass: batch encode all queries
        print(f"Encoding {len(queries)} queries in batches...")
        with torch.no_grad():
            query_embeddings = self.retrieval_model.encode(
                queries,
                convert_to_tensor=True,
                show_progress_bar=True,
                batch_size=self.cfg.encode_batch_size,
                device=self.device
            )

        # Third pass: build target vocab indices and AR input embeddings
        print(f"Building targets from GT morphemes...")
        target_vocab_indices_list = []
        input_embeddings_list = []
        total_morphemes = 0
        skipped_morphemes_count = 0

        for i in tqdm(range(len(queries)), desc=f"Processing {split_name} targets"):
            seg_word, gloss_word, morphemes, morpheme_glosses, language = query_metadata[i]


            # Build AR input: start with BOS
            ar_input_embs = [self.bos_embedding.cpu()]

            # Build target sequence
            target_vocab_indices = []

            for morpheme, gloss in zip(morphemes, morpheme_glosses):
                clean_morph = clean_morpheme(morpheme)
                clean_gl = clean_morpheme(gloss)

                if clean_morph and clean_gl:
                    total_morphemes += 1
                    key = (clean_morph, clean_gl)

                    if key in self.vocab_to_idx:
                        # Morpheme is in vocabulary
                        vocab_idx = self.vocab_to_idx[key]
                        target_vocab_indices.append(vocab_idx)
                        ar_input_embs.append(self.vocab_embeddings[vocab_idx].cpu())
                    else:
                        # Morpheme not in vocabulary - skip it
                        skipped_morphemes_count += 1

            # Add EOS as final target
            target_vocab_indices.append(self.eos_idx)

            # Stack AR input embeddings (BOS + morpheme tokens)
            ar_input_seq = torch.stack(ar_input_embs)  # (1 + num_morphemes, embedding_dim)

            target_vocab_indices_list.append(target_vocab_indices)
            input_embeddings_list.append(ar_input_seq)

        print(f"Total morphemes: {total_morphemes}")
        print(f"  In vocabulary: {total_morphemes - skipped_morphemes_count} ({100*(total_morphemes - skipped_morphemes_count)/total_morphemes:.1f}%)")
        print(f"  Skipped (not in vocabulary): {skipped_morphemes_count} ({100*skipped_morphemes_count/total_morphemes:.1f}%)")

        return PointerDataset(
            queries=queries,
            query_embeddings=query_embeddings.cpu(),
            target_vocab_indices_list=target_vocab_indices_list,
            input_embeddings_list=input_embeddings_list,
        )

    def train(self):
        """Train the pointer network"""
        print("\n" + "="*60)
        print("STARTING POINTER NETWORK TRAINING")
        print("="*60)

        # Prepare datasets
        train_dataset = self.prepare_dataset(self.train_data, "train")
        val_dataset = self.prepare_dataset(self.val_data, "validation") if self.val_data else None

        if len(train_dataset) == 0:
            raise ValueError("No training examples created.")

        # Create dataloaders
        train_dataloader = DataLoader(
            train_dataset,
            shuffle=True,
            batch_size=self.cfg.batch_size,
            num_workers=0,
            collate_fn=collate_fn
        )

        val_dataloader = None
        if val_dataset:
            val_dataloader = DataLoader(
                val_dataset,
                shuffle=False,
                batch_size=self.cfg.batch_size,
                num_workers=0,
                collate_fn=collate_fn
            )

        # Training setup
        num_train_steps = len(train_dataloader) * self.cfg.num_epochs
        print(f"\nTraining configuration:")
        print(f"  Examples: {len(train_dataset)}")
        print(f"  Batch size: {self.cfg.batch_size}")
        print(f"  Epochs: {self.cfg.num_epochs}")
        print(f"  Steps per epoch: {len(train_dataloader)}")
        print(f"  Total steps: {num_train_steps}")

        optimizer = torch.optim.AdamW(
            self.pointer_net.parameters(),
            lr=self.cfg.learning_rate,
            weight_decay=self.cfg.weight_decay
        )

        from torch.optim.lr_scheduler import OneCycleLR
        scheduler = OneCycleLR(
            optimizer,
            max_lr=self.cfg.learning_rate,
            total_steps=num_train_steps,
            pct_start=0.1,
            anneal_strategy='linear'
        )

        # Training loop
        global_step = 0
        best_val_f1 = 0.0

        for epoch in range(self.cfg.num_epochs):
            print(f"\n{'='*60}")
            print(f"Epoch {epoch + 1}/{self.cfg.num_epochs}")
            print(f"{'='*60}")

            # Training
            self.pointer_net.train()
            epoch_loss = 0.0
            num_batches = 0

            progress_bar = tqdm(train_dataloader, desc=f"Training epoch {epoch + 1}")
            for batch in progress_bar:
                query_emb = batch['query_embedding'].to(self.device)
                input_embs = batch['input_embeddings'].to(self.device)
                target_indices = batch['target_indices'].to(self.device)
                mask = batch['mask'].to(self.device)

                # Forward pass with full vocabulary
                logits = self.pointer_net(
                    input_embs,
                    query_emb,
                    self.vocab_embeddings.to(self.device),
                    mask=mask
                )  # (batch_size, ar_len, vocab_size+1)

                # Flatten for cross-entropy
                logits_flat = logits.reshape(-1, logits.size(-1))  # (batch_size * ar_len, vocab_size+1)
                targets_flat = target_indices.reshape(-1)  # (batch_size * ar_len)
                mask_flat = mask.reshape(-1)  # (batch_size * ar_len)

                loss = F.cross_entropy(logits_flat[mask_flat], targets_flat[mask_flat])

                # Backward pass
                optimizer.zero_grad()
                loss.backward()
                torch.nn.utils.clip_grad_norm_(self.pointer_net.parameters(), self.cfg.max_grad_norm)
                optimizer.step()
                scheduler.step()

                epoch_loss += loss.item()
                num_batches += 1
                global_step += 1

                progress_bar.set_postfix({'loss': f'{loss.item():.4f}'})

                if self.writer and global_step % self.cfg.logging_steps == 0:
                    self.writer.add_scalar("train/loss", loss.item(), global_step)
                    self.writer.add_scalar("train/learning_rate", scheduler.get_last_lr()[0], global_step)
                    self.writer.add_scalar("train/epoch", epoch + (num_batches / len(train_dataloader)), global_step)

            avg_train_loss = epoch_loss / num_batches
            print(f"Average training loss: {avg_train_loss:.4f}")

            # Validation
            if val_dataloader and (epoch + 1) % self.cfg.eval_every_n_epochs == 0:
                print(f"\nRunning validation...")
                val_metrics = self.evaluate(val_dataloader)

                print(f"Validation metrics:")
                print(f"  Precision: {val_metrics['precision']:.4f}")
                print(f"  Recall: {val_metrics['recall']:.4f}")
                print(f"  F1: {val_metrics['f1']:.4f}")

                if self.writer:
                    self.writer.add_scalar("val/precision", val_metrics['precision'], global_step)
                    self.writer.add_scalar("val/recall", val_metrics['recall'], global_step)
                    self.writer.add_scalar("val/f1", val_metrics['f1'], global_step)

                if val_metrics['f1'] > best_val_f1:
                    best_val_f1 = val_metrics['f1']
                    print(f"New best validation F1: {best_val_f1:.4f}")
                    self.save_model("best_model.pt")

            # Save checkpoint
            if (epoch + 1) % self.cfg.save_every_n_epochs == 0:
                self.save_model(f"checkpoint_epoch_{epoch + 1}.pt")

        # Save final model
        print(f"\nSaving final model...")
        self.save_model("final_model.pt")

        if self.writer:
            self.writer.close()

        # Save config
        config_path = self.output_dir / "training_config.yaml"
        with open(config_path, "w") as f:
            OmegaConf.save(self.cfg, f)

        print(f"\n{'='*60}")
        print("POINTER NETWORK TRAINING COMPLETE")
        print(f"{'='*60}")
        print(f"Model saved to: {self.output_dir}")

    def evaluate(self, dataloader: DataLoader) -> Dict[str, float]:
        """Evaluate using greedy generation"""
        self.pointer_net.eval()

        all_precisions = []
        all_recalls = []
        all_f1s = []

        with torch.no_grad():
            for batch in tqdm(dataloader, desc="Evaluating"):
                query_emb = batch['query_embedding'].to(self.device)
                target_indices = batch['target_indices'].to(self.device)
                mask = batch['mask'].to(self.device)

                batch_size = query_emb.size(0)

                for i in range(batch_size):
                    # Get GT morpheme vocab indices (excluding EOS, padding)
                    ar_mask = mask[i]
                    ar_targets = target_indices[i, :ar_mask.sum()]
                    gt_indices = ar_targets.cpu().tolist()
                    if gt_indices and gt_indices[-1] == self.eos_idx:
                        gt_indices = gt_indices[:-1]
                    # Exclude EOS from GT morphemes for matching
                    gt_morphemes = set(idx for idx in gt_indices if idx < self.vocab_size)

                    # Greedy generation
                    # AR input: start with BOS
                    curr_input = [self.bos_embedding.to(self.device)]
                    generated_indices = []

                    for _ in range(self.cfg.max_gen_length):
                        input_seq = torch.stack(curr_input).unsqueeze(0)  # (1, ar_len, embedding_dim)

                        logits = self.pointer_net(
                            input_seq,
                            query_emb[i:i+1],
                            self.vocab_embeddings.to(self.device)
                        )  # (1, ar_len, vocab_size+1)

                        next_idx = torch.argmax(logits[0, -1, :]).item()
                        generated_indices.append(next_idx)

                        if next_idx == self.eos_idx:
                            break

                        # Add embedding for next input
                        curr_input.append(self.vocab_embeddings[next_idx].to(self.device))

                    # Extract predicted morphemes (excluding EOS)
                    pred_morphemes = set(idx for idx in generated_indices if idx < self.vocab_size)

                    # Calculate metrics
                    if len(pred_morphemes) == 0 and len(gt_morphemes) == 0:
                        precision, recall, f1 = 1.0, 1.0, 1.0
                    elif len(pred_morphemes) == 0:
                        precision, recall, f1 = 0.0, 0.0, 0.0
                    elif len(gt_morphemes) == 0:
                        precision, recall, f1 = 0.0, 0.0, 0.0
                    else:
                        correct = len(pred_morphemes & gt_morphemes)
                        precision = correct / len(pred_morphemes)
                        recall = correct / len(gt_morphemes)
                        f1 = 2 * precision * recall / (precision + recall) if (precision + recall) > 0 else 0.0

                    all_precisions.append(precision)
                    all_recalls.append(recall)
                    all_f1s.append(f1)

        return {
            'precision': np.mean(all_precisions) if all_precisions else 0.0,
            'recall': np.mean(all_recalls) if all_recalls else 0.0,
            'f1': np.mean(all_f1s) if all_f1s else 0.0
        }

    def save_model(self, filename: str):
        """Save the pointer network"""
        save_path = self.output_dir / filename
        torch.save({
            'model_state_dict': self.pointer_net.state_dict(),
            'embedding_dim': self.embedding_dim,
            'vocab_size': self.vocab_size,
            'num_blocks': self.cfg.num_blocks,
            'num_heads': self.cfg.num_heads,
            'dim_feedforward': self.cfg.dim_feedforward,
            'dropout': self.cfg.dropout,
        }, save_path)
        print(f"Model saved to: {save_path}")


@hydra.main(version_base=None, config_path="../config/hydra", config_name="train_pointer")
def main(cfg: DictConfig) -> None:
    """Main training function"""

    print(f"Starting pointer network training with config:\n{OmegaConf.to_yaml(cfg)}")

    trainer = PointerTrainer(cfg)
    trainer.train()


if __name__ == "__main__":
    main()
