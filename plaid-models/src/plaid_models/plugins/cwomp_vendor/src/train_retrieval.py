#!/usr/bin/env python3

import hydra
from omegaconf import DictConfig, OmegaConf
import csv
import random
from pathlib import Path
from typing import List, Tuple, Dict
from collections import defaultdict
from tqdm import tqdm
import torch
import torch.nn as nn
import torch.nn.functional as F
from sentence_transformers import SentenceTransformer, InputExample, losses, evaluation
from torch.utils.data import DataLoader
from torch.utils.tensorboard import SummaryWriter
import math
from data_utils import DataFile, get_data_file_path, load_language_codes
from retrieval_utils import (
    format_query, format_passage, parse_morpheme_boundaries,
    clean_morpheme, get_relevant_morphemes, validate_word_alignment,
    validate_morpheme_alignment
)


class MultiPositiveNegativesRankingLoss(nn.Module):
    def __init__(self, model, initial_scale=10.0, learn_scale=True, normalize_by_positive_count=True):
        """
        :param initial_scale: Initial value for the scaling factor (inverse temperature).
                              Lower values (e.g. 5-10) are better for 'broad' matching (morphemes).
                              Higher values (e.g. 20+) are better for 'precise' matching (synonyms).
        :param learn_scale: If True, the scale parameter is learned during training.
        :param normalize_by_positive_count: If True, loss is weighted so that queries with 
                                            many positives don't dominate the gradient.
        """
        super().__init__()
        self.model = model
        self.normalize_by_positive_count = normalize_by_positive_count
        
        # Setup Scale (Temperature)
        if learn_scale:
            # We initialize the log_scale to ensure scale stays positive after exp()
            self.log_scale = nn.Parameter(torch.tensor(math.log(initial_scale)))
            self.fixed_scale = None
        else:
            self.log_scale = None
            self.fixed_scale = initial_scale

        self.cross_entropy_loss = nn.CrossEntropyLoss()

    def get_scale(self):
        if self.log_scale is not None:
            return torch.exp(self.log_scale)
        return self.fixed_scale

    def forward(self, sentence_features, labels=None):
        # 1. Get Embeddings
        rep_a = self.model(sentence_features[0])['sentence_embedding']
        rep_b = self.model(sentence_features[1])['sentence_embedding']

        # 2. Normalize embeddings
        rep_a = F.normalize(rep_a, p=2, dim=1)
        rep_b = F.normalize(rep_b, p=2, dim=1)

        # 3. Compute Similarity Matrix & Apply Scale
        current_scale = self.get_scale()
        scores = torch.mm(rep_a, rep_b.transpose(0, 1)) * current_scale

        # 4. Standard MNRL Fallback (No Labels)
        if labels is None:
            target = torch.arange(len(scores), device=scores.device)
            return self.cross_entropy_loss(scores, target)

        # 5. Multi-Positive Logic
        labels = labels.to(scores.device)
        labels = labels.view(-1, 1)
        
        # Mask: True if Query_i and Candidate_j have same label
        label_matrix = torch.eq(labels, labels.T)

        # LogSumExp across all candidates (denominator in Softmax)
        lse_all = torch.logsumexp(scores, dim=1)
        
        # Get scores for positive pairs only
        positive_scores = scores[label_matrix]
        
        # Match LSE values to the positive scores
        row_indices, _ = torch.nonzero(label_matrix, as_tuple=True)
        relevant_lse = lse_all[row_indices]
        
        # Calculate raw loss terms: -log(exp(pos) / sum(exp(all)))
        # = -(pos_score - lse)
        losses = -(positive_scores - relevant_lse)

        # 6. Apply Normalization (Fix for compound words dominating)
        if self.normalize_by_positive_count:
            # Count how many positives each query (row) has
            positives_per_row = label_matrix.sum(dim=1).float()
            
            # Map those counts to the flattened 'losses' tensor
            # If a query has 3 positives, we divide those 3 loss terms by 3.
            counts_per_term = positives_per_row[row_indices]
            
            # Weighted mean: Each QUERY contributes roughly equal gradient magnitude
            losses = losses / counts_per_term

        return losses.mean()

class RetrievalTrainer:
    """Train a retrieval model for matching texts to morphemes"""

    def __init__(self, cfg: DictConfig):
        self.cfg = cfg
        self.output_dir = Path(cfg.output_dir) / f"retrieval_{cfg.language}"
        self.output_dir.mkdir(parents=True, exist_ok=True)

        # Set random seed
        random.seed(cfg.seed)
        torch.manual_seed(cfg.seed)

        # Validate language
        language_codes = load_language_codes()
        if cfg.language not in language_codes:
            raise ValueError(f"Unknown language: {cfg.language}. Available: {list(language_codes.keys())}")

        # Load lexicon
        self.lexicon = self.load_lexicon()
        print(f"Loaded {len(self.lexicon)} morpheme lexicon entries")

        # Load training data
        self.train_data = self.load_data("train")
        print(f"Loaded {len(self.train_data)} training examples")

        # Load validation data for evaluation
        try:
            self.val_data = self.load_data("dev")
            print(f"Loaded {len(self.val_data)} validation examples")
        except FileNotFoundError:
            print("Warning: No validation data found. Evaluation will be skipped.")
            self.val_data = None

        # Initialize model
        print(f"Loading base model: {cfg.base_model}")
        self.model = SentenceTransformer(cfg.base_model)

        # Setup tensorboard writer
        if cfg.use_tensorboard:
            from datetime import datetime
            timestamp = datetime.now().strftime("%Y-%m-%d_%H-%M-%S")
            tb_log_dir = self.output_dir / "runs" / timestamp
            tb_log_dir.mkdir(parents=True, exist_ok=True)
            self.writer = SummaryWriter(log_dir=str(tb_log_dir))
            print(f"TensorBoard logging enabled: {tb_log_dir}")
        else:
            self.writer = None

    def load_lexicon(self) -> List[Dict[str, str]]:
        """Load morpheme lexicon from CSV"""
        lexicon_path = Path("outputs") / "lexicons" / self.cfg.language / "morpheme_lexicon_train.csv"

        if not lexicon_path.exists():
            raise FileNotFoundError(
                f"Morpheme lexicon not found at {lexicon_path}. "
                f"Please run 'uv run src/make_lexicons.py language={self.cfg.language}' first."
            )

        lexicon = []
        with open(lexicon_path, 'r', encoding='utf-8') as f:
            reader = csv.DictReader(f)
            for row in reader:
                lexicon.append(row)

        return lexicon

    def load_data(self, split: str):
        """Load data for a specific split"""
        print(f"Loading {split} data for language: {self.cfg.language}")

        data_file = get_data_file_path(self.cfg.language, split, self.cfg.track, "")

        if not data_file.exists():
            raise FileNotFoundError(f"{split.capitalize()} data not found at {data_file}")

        data = DataFile(str(data_file))
        print(f"Loaded {len(data)} {split} samples")
        return data

    def create_training_examples(self, data=None) -> List[InputExample]:
        """Create training examples with positive pairs at morpheme level"""
        examples = []
        if data is None:
            data = self.train_data

        # Build index: (morpheme, gloss) -> lexicon entries
        morpheme_gloss_to_entries = defaultdict(list)
        for entry in self.lexicon:
            key = (entry['morpheme'], entry['gloss'])
            morpheme_gloss_to_entries[key].append(entry)

        warnings = []
        alignment_mismatches = 0
        morpheme_mismatches = 0
        query_to_id = {}

        for datum in data:
            if not datum.transcript or not datum.segmented or not datum.gloss:
                continue

            # Split by spaces
            transcript_words = datum.transcript.split()
            segmented_words = datum.segmented.split()
            gloss_words = datum.gloss.split()

            # Check word-level alignment
            if not validate_word_alignment(transcript_words, segmented_words, gloss_words):
                alignment_mismatches += 1
                continue

            translation = datum.english if hasattr(datum, 'english') else None

            # For each word in the sentence
            for word, seg_word, gloss_word in zip(transcript_words, segmented_words, gloss_words):
                # Check morpheme alignment
                if not validate_morpheme_alignment(seg_word, gloss_word):
                    morpheme_mismatches += 1
                    continue

                # Parse morphemes and glosses for this word
                morphemes = parse_morpheme_boundaries(seg_word)
                morpheme_glosses = parse_morpheme_boundaries(gloss_word)

                # Format query for this word in context
                query = format_query(word, datum.transcript, translation, self.cfg.use_translation, self.cfg.use_transcript, self.cfg.use_spaces)
                
                if query not in query_to_id:
                    query_to_id[query] = len(query_to_id)
                query_id = query_to_id[query]

                # Create training examples: this word query paired with each of its morphemes
                for morpheme, gloss in zip(morphemes, morpheme_glosses):
                    clean_morph = clean_morpheme(morpheme)
                    clean_gl = clean_morpheme(gloss)

                    if clean_morph and clean_gl:
                        key = (clean_morph, clean_gl)
                        if key in morpheme_gloss_to_entries:
                            entry = morpheme_gloss_to_entries[key][0]
                            passage = format_passage(entry, self.cfg.use_spaces)
                            
                            # MODIFIED: Pass label=query_id
                            examples.append(InputExample(
                                texts=[query, passage], 
                                label=query_id  # <--- CRITICAL CHANGE
                            ))

        # Log warnings
        if alignment_mismatches > 0:
            print(f"Warning: Skipped {alignment_mismatches} samples due to word-level alignment mismatch")
        if morpheme_mismatches > 0:
            print(f"Warning: Skipped {morpheme_mismatches} words due to morpheme-level alignment mismatch")

        return examples

    def create_evaluator(self):
        """Create an evaluator for validation data"""
        if self.val_data is None:
            return None

        print("\nCreating validation evaluator...")

        # Create queries and corpus for IR evaluation
        queries = {}
        corpus = {}
        relevant_docs = defaultdict(set)

        # Build corpus from morpheme lexicon
        for idx, entry in enumerate(self.lexicon):
            corpus[str(idx)] = format_passage(entry, self.cfg.use_spaces)

        # Build index: (morpheme, gloss) -> lexicon indices
        morpheme_gloss_to_indices = defaultdict(list)
        for idx, entry in enumerate(self.lexicon):
            key = (entry['morpheme'], entry['gloss'])
            morpheme_gloss_to_indices[key].append(str(idx))

        alignment_mismatches = 0
        morpheme_mismatches = 0
        qid = 0

        # Create queries from validation data - one query per word
        for datum in self.val_data:
            if not datum.transcript or not datum.segmented or not datum.gloss:
                continue

            # Split by spaces
            transcript_words = datum.transcript.split()
            segmented_words = datum.segmented.split()
            gloss_words = datum.gloss.split()

            # Check word-level alignment
            if not validate_word_alignment(transcript_words, segmented_words, gloss_words):
                alignment_mismatches += 1
                continue

            translation = datum.english if hasattr(datum, 'english') else None

            # For each word in the sentence
            for word, seg_word, gloss_word in zip(transcript_words, segmented_words, gloss_words):
                # Check morpheme alignment
                if not validate_morpheme_alignment(seg_word, gloss_word):
                    morpheme_mismatches += 1
                    continue

                # Parse morphemes for this word
                morphemes = parse_morpheme_boundaries(seg_word)
                morpheme_glosses = parse_morpheme_boundaries(gloss_word)

                # Create query for this word in context
                query = format_query(word, datum.transcript, translation, self.cfg.use_translation, self.cfg.use_transcript, self.cfg.use_spaces)
                queries[str(qid)] = query

                # Find relevant documents (morphemes in this word)
                for morpheme, gloss in zip(morphemes, morpheme_glosses):
                    clean_morph = clean_morpheme(morpheme)
                    clean_gl = clean_morpheme(gloss)

                    if clean_morph and clean_gl:
                        key = (clean_morph, clean_gl)
                        if key in morpheme_gloss_to_indices:
                            for idx in morpheme_gloss_to_indices[key]:
                                relevant_docs[str(qid)].add(idx)

                qid += 1

        # Log warnings
        if alignment_mismatches > 0:
            print(f"Warning: Skipped {alignment_mismatches} samples due to word-level alignment mismatch")
        if morpheme_mismatches > 0:
            print(f"Warning: Skipped {morpheme_mismatches} words due to morpheme-level alignment mismatch")

        print(f"Created {len(queries)} validation queries (one per word)")

        # Create custom evaluator wrapper that logs all metrics to tensorboard
        class IREvaluatorWithLogging(evaluation.InformationRetrievalEvaluator):
            def __init__(self, *args, writer=None, parent_trainer=None, **kwargs):
                super().__init__(*args, **kwargs)
                self.writer = writer
                self.parent_trainer = parent_trainer
                self.latest_scores = {}

            def compute_metrices(self, model, corpus_model=None, corpus_embeddings=None, **kwargs):
                # Call parent to compute metrics
                scores = super().compute_metrices(model, corpus_model, corpus_embeddings, **kwargs)

                # Store scores for later access
                self.latest_scores = scores

                return scores

            def __call__(self, model, output_path=None, epoch=-1, steps=-1):
                # Call parent's __call__ which will trigger compute_metrices
                # The parent returns the primary score (a float)
                primary_score = super().__call__(model, output_path, epoch, steps)

                # Log metrics to tensorboard using the scores we captured in compute_metrices
                if self.writer and self.latest_scores:
                    # The latest_scores dict has the structure: {'cosine': {'accuracy@k': {1: ..., 3: ..., ...}, ...}}
                    # We need to unpack the nested dictionaries
                    cosine_scores = self.latest_scores.get('cosine', {})

                    for metric_name, score_value in cosine_scores.items():
                        if isinstance(score_value, dict):
                            # Nested dict like {'accuracy@k': {1: 0.28, 3: 0.44, ...}}
                            # Log each k value separately
                            for k, v in score_value.items():
                                # Create metric name like 'accuracy@1', 'accuracy@3', etc.
                                clean_metric_name = metric_name.replace('@k', f'@{k}')
                                self.writer.add_scalar(f"eval/{clean_metric_name}", v, steps)
                        elif not isinstance(score_value, (list, tuple)):
                            # Scalar value - log directly
                            self.writer.add_scalar(f"eval/{metric_name}", score_value, steps)

                # Store key metrics for display
                if hasattr(self, 'parent_trainer') and self.latest_scores:
                    cosine_scores = self.latest_scores.get('cosine', {})
                    # Extract specific k values from nested dicts
                    accuracy_at_k = cosine_scores.get('accuracy@k', {})
                    ndcg_at_k = cosine_scores.get('ndcg@k', {})
                    map_at_k = cosine_scores.get('map@k', {})

                    self.parent_trainer.latest_eval_metrics = {
                        'MAP@100': map_at_k.get(100, 0),
                        'NDCG@10': ndcg_at_k.get(10, 0),
                        'Accuracy@10': accuracy_at_k.get(10, 0),
                    }

                return primary_score

        # Create Information Retrieval evaluator with logging
        ir_evaluator = IREvaluatorWithLogging(
            queries=queries,
            corpus=corpus,
            relevant_docs=relevant_docs,
            name='validation',
            show_progress_bar=True,
            write_csv=True,
            writer=self.writer,
            parent_trainer=self,
        )

        return ir_evaluator

    def train(self):
        """Train the retrieval model"""
        print("\n" + "="*60)
        print("STARTING TRAINING")
        print("="*60)

        # Create training examples
        print("\nCreating training examples...")
        train_examples = self.create_training_examples()
        print(f"Created {len(train_examples)} training pairs")

        if len(train_examples) == 0:
            raise ValueError("No training examples created. Check your data and lexicon.")

        # Show example inputs in verbose mode
        if self.cfg.verbose:
            print("\n" + "="*60)
            print("EXAMPLE INPUTS (first 3 training pairs):")
            print("="*60)
            for i, example in enumerate(train_examples[:3]):
                print(f"\nExample {i+1}:")
                print(f"  Query: {example.texts[0]}")
                print(f"  Passage: {example.texts[1]}")
            print("="*60 + "\n")

        # Create dataloader
        train_dataloader = DataLoader(
            train_examples,
            shuffle=True,
            batch_size=self.cfg.batch_size
        )

        # Calculate training steps
        num_train_steps = len(train_dataloader) * self.cfg.num_epochs
        self.steps_per_epoch = len(train_dataloader)  # Store for epoch calculation

        print(f"\nTraining configuration:")
        print(f"  Total examples: {len(train_examples)}")
        print(f"  Batch size: {self.cfg.batch_size}")
        print(f"  Epochs: {self.cfg.num_epochs}")
        print(f"  Steps per epoch: {self.steps_per_epoch}")
        print(f"  Total steps: {num_train_steps}")
        print(f"  Warmup steps: {self.cfg.warmup_steps}")
        print(f"  Learning rate: {self.cfg.learning_rate}")

        # Create evaluator
        evaluator = self.create_evaluator()

        # Store latest losses for display
        self.latest_train_loss = None
        self.latest_eval_metrics = {}

        self.base_loss_class = (
            MultiPositiveNegativesRankingLoss 
            if self.cfg.loss_func == "MultiPositiveNegativesRankingLoss" 
            else losses.MultipleNegativesRankingLoss
        )

        # Wrap the loss to track training loss
        class LossLogger(self.base_loss_class):
            def __init__(self, model, writer, logging_steps, parent_trainer, **kwargs):
                super().__init__(model, **kwargs)
                self.writer = writer
                self.logging_steps = logging_steps
                self.parent_trainer = parent_trainer
                self.step_count = 0
                self.loss_sum = 0.0
                self.loss_count = 0

            def forward(self, sentence_features, labels):
                loss_value = super().forward(sentence_features, labels)

                # Accumulate loss
                self.step_count += 1
                self.loss_sum += loss_value.item()
                self.loss_count += 1

                # Log average loss every logging_steps
                if self.step_count % self.logging_steps == 0:
                    avg_loss = self.loss_sum / self.loss_count

                    # Store in parent for display
                    self.parent_trainer.latest_train_loss = avg_loss

                    # Log to tensorboard
                    if self.writer:
                        self.writer.add_scalar("train/loss", avg_loss, self.step_count)

                        # Calculate and log current epoch
                        current_epoch = self.step_count / self.parent_trainer.steps_per_epoch
                        self.writer.add_scalar("train/epoch", current_epoch, self.step_count)

                    self.loss_sum = 0.0
                    self.loss_count = 0

                return loss_value

        # Use custom loss logger instead of plain loss
        if self.writer:
            if self.cfg.loss_func == "MultiPositiveNegativesRankingLoss":
                train_loss = LossLogger(self.model, self.writer, self.cfg.logging_steps, self, initial_scale=30.0, learn_scale=True, normalize_by_positive_count=True) 
            else:
                train_loss = LossLogger(self.model, self.writer, self.cfg.logging_steps, self)
        else:
            train_loss = self.cfg.base_loss_class(model=self.model)

        # No callback needed
        callback = None

        # Train
        self.model.fit(
            train_objectives=[(train_dataloader, train_loss)],
            evaluator=evaluator,
            epochs=self.cfg.num_epochs,
            evaluation_steps=self.cfg.eval_steps,
            warmup_steps=self.cfg.warmup_steps,
            optimizer_params={'lr': self.cfg.learning_rate},
            output_path=str(self.output_dir),
            show_progress_bar=True,
            save_best_model=True,
            use_amp=torch.cuda.is_available(),  # Use automatic mixed precision if GPU available
            checkpoint_save_steps=self.cfg.save_steps,
            checkpoint_save_total_limit=self.cfg.checkpoint_save_total_limit,
            checkpoint_path=f"{str(self.output_dir)}/checkpoints",
            callback=callback,
        )

        # Ensure final model is saved (in case save_best_model didn't trigger)
        print(f"\nSaving final model to {self.output_dir}/final_model")
        self.model.save(f"{str(self.output_dir)}/final_model")

        # Log training hyperparameters to tensorboard
        if self.writer:
            hparams = {
                'learning_rate': self.cfg.learning_rate,
                'batch_size': self.cfg.batch_size,
                'num_epochs': self.cfg.num_epochs,
                'warmup_steps': self.cfg.warmup_steps,
            }
            # Dummy metric for hparams (required by tensorboard)
            final_metrics = {'final_epoch': self.cfg.num_epochs}

            self.writer.add_hparams(hparams, final_metrics)
            self.writer.close()

        # Save configuration
        config_path = self.output_dir / "training_config.yaml"
        with open(config_path, "w") as f:
            OmegaConf.save(self.cfg, f)

        print(f"\n{'='*60}")
        print("TRAINING COMPLETE")
        print(f"{'='*60}")
        print(f"Model saved to: {self.output_dir}")
        if self.cfg.use_tensorboard:
            print(f"TensorBoard logs: tensorboard --logdir {self.output_dir / 'runs'}")


@hydra.main(version_base=None, config_path="../config/hydra", config_name="train_retrieval")
def main(cfg: DictConfig) -> None:
    """Main training function"""

    print(f"Starting retrieval model training with config:\n{OmegaConf.to_yaml(cfg)}")

    trainer = RetrievalTrainer(cfg)
    trainer.train()


if __name__ == "__main__":
    main()
