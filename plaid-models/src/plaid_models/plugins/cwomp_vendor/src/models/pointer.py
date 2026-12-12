#!/usr/bin/env python3
"""
Pointer Network for morpheme sequence generation.

Uses a pointer mechanism to select from top-K retrieved morphemes.
The model autoregressively points to morphemes in the candidate set.
"""

import torch
import torch.nn as nn
from typing import Optional
import math


class PositionalEncoding(nn.Module):
    """Sinusoidal positional encoding"""

    def __init__(self, d_model: int, max_len: int = 5000):
        super().__init__()

        # Create positional encoding matrix
        pe = torch.zeros(max_len, d_model)
        position = torch.arange(0, max_len, dtype=torch.float).unsqueeze(1)
        div_term = torch.exp(torch.arange(0, d_model, 2).float() * (-math.log(10000.0) / d_model))

        pe[:, 0::2] = torch.sin(position * div_term)
        pe[:, 1::2] = torch.cos(position * div_term)

        self.register_buffer('pe', pe)

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        """
        Args:
            x: Tensor of shape (batch_size, seq_len, d_model)
        Returns:
            x with positional encoding added
        """
        return x + self.pe[:x.size(1), :].unsqueeze(0)


class PointerBlock(nn.Module):
    """
    A fully decoder-only transformer block for the pointer network.

    Includes:
    - Causal self-attention only (no cross-attention)
    - Feed-forward network
    """

    def __init__(
        self,
        embedding_dim: int,
        num_heads: int = 4,
        dim_feedforward: int = 512,
        dropout: float = 0.1
    ):
        super().__init__()

        # Causal self-attention
        self.self_attention = nn.MultiheadAttention(
            embed_dim=embedding_dim,
            num_heads=num_heads,
            dropout=dropout,
            batch_first=True
        )
        self.self_norm = nn.LayerNorm(embedding_dim)

        # Feed-forward network
        self.ffn = nn.Sequential(
            nn.Linear(embedding_dim, dim_feedforward),
            nn.ReLU(),
            nn.Dropout(dropout),
            nn.Linear(dim_feedforward, embedding_dim),
            nn.Dropout(dropout)
        )
        self.ffn_norm = nn.LayerNorm(embedding_dim)

    def forward(
        self,
        x: torch.Tensor,
        mask: Optional[torch.Tensor] = None
    ) -> torch.Tensor:
        """
        Forward pass through one pointer block.

        Args:
            x: Input sequence (batch_size, seq_len, embedding_dim)
            mask: Optional mask (batch_size, seq_len)

        Returns:
            Updated sequence: (batch_size, seq_len, embedding_dim)
        """
        # Causal self-attention
        key_padding_mask = None
        if mask is not None:
            key_padding_mask = ~mask

        # Always use causal mask (decoder-only)
        seq_len = x.size(1)
        causal_mask = torch.triu(torch.ones(seq_len, seq_len, device=x.device), diagonal=1).bool()

        self_out, _ = self.self_attention(
            query=x,
            key=x,
            value=x,
            key_padding_mask=key_padding_mask,
            attn_mask=causal_mask
        )
        x = self.self_norm(x + self_out)

        # Feed-forward
        ffn_out = self.ffn(x)
        x = self.ffn_norm(x + ffn_out)

        return x


class PointerNetwork(nn.Module):
    """
    Fully decoder-only Pointer Network for autoregressive morpheme sequence generation.

    Input sequence: W (Trsc?) (Trsl?) BOS W1 W2 ... Wj EOS
    Points to morphemes in full vocabulary V = (M0, M1, ..., M_{V-1}, OOV, EOS).
    Output is a vector that dot-products with vocabulary embeddings for scoring.
    """

    def __init__(
        self,
        embedding_dim: int,
        vocab_size: int,  # Size of morpheme vocabulary (not including OOV, EOS)
        num_blocks: int = 2,
        num_heads: int = 4,
        dim_feedforward: int = 512,
        dropout: float = 0.1
    ):
        super().__init__()

        self.embedding_dim = embedding_dim
        self.vocab_size = vocab_size
        self.num_blocks = num_blocks

        # Word is already in embedding_dim (from retrieval model), so no projection needed
        # But we add one for consistency and potential fine-tuning
        self.word_projection = nn.Linear(embedding_dim, embedding_dim)


        # Positional encoding for input sequence
        self.pos_encoder = PositionalEncoding(embedding_dim)

        # Decoder blocks (causal self-attention only)
        self.blocks = nn.ModuleList([
            PointerBlock(
                embedding_dim=embedding_dim,
                num_heads=num_heads,
                dim_feedforward=dim_feedforward,
                dropout=dropout
            )
            for _ in range(num_blocks)
        ])

        # Output projection: maps to vector for dot product with candidates
        self.output_projection = nn.Linear(embedding_dim, embedding_dim)

        # Learnable temperature scalar for scaling dot product scores
        self.temperature = nn.Parameter(torch.ones(1))

    def forward(
        self,
        input_embeddings: torch.Tensor,
        word_embedding: torch.Tensor,
        vocab_embeddings: torch.Tensor,
        mask: Optional[torch.Tensor] = None,
    ) -> torch.Tensor:
        """
        Forward pass for fully decoder-only pointer network.

        Builds input sequence: W (Trsc?) (Trsl?) BOS W1 W2 ... Wj (EOS)

        Args:
            input_embeddings: Decoder-only input (batch_size, seq_len, embedding_dim)
                             BOS W1 W2 ... Wj (EOS) - the autoregressive generation part
            word_embedding: Query word (batch_size, 1, embedding_dim) or (batch_size, embedding_dim)
            vocab_embeddings: Full vocabulary WITHOUT positional encoding (vocab_size+2, embedding_dim)
                            V = (M0, M1, ..., M_{V-1}, OOV, EOS)
            mask: Optional mask for AR part (batch_size, seq_len)
        Returns:
            logits: (batch_size, seq_len, vocab_size+2) - pointer logits over full vocabulary
        """
        # Ensure word_embedding has right shape
        if word_embedding.dim() == 2:
            word_embedding = word_embedding.unsqueeze(1)


        # Apply projections
        word_emb_proj = self.word_projection(word_embedding)  # (batch_size, 1, embedding_dim)

        # Build prefix
        prefix = word_emb_proj

        # Full sequence: prefix + AR input
        full_sequence = torch.cat([prefix, input_embeddings], dim=1)  # (batch_size, prefix_len + ar_len, embedding_dim)

        # Add positional encoding to full sequence
        x = self.pos_encoder(full_sequence)

        # Build full mask (no mask for prefix, mask for AR part)
        if mask is not None:
            prefix_len = prefix.size(1)
            prefix_mask = torch.ones(mask.size(0), prefix_len, dtype=torch.bool, device=mask.device)
            full_mask = torch.cat([prefix_mask, mask], dim=1)
        else:
            full_mask = None

        # Pass through decoder blocks (causal self-attention only)
        for block in self.blocks:
            x = block(x, full_mask)

        # Project to output vectors
        output_vectors = self.output_projection(x)  # (batch_size, full_seq_len, embedding_dim)

        # Extract only the AR part (skip prefix positions)
        prefix_len = prefix.size(1)
        ar_output_vectors = output_vectors[:, prefix_len:, :]  # (batch_size, ar_len, embedding_dim)

        # Compute pointer scores via dot product with full vocabulary (without positional encoding)
        # vocab_embeddings is (vocab_size+2, embedding_dim), we broadcast for batch
        scores = torch.matmul(ar_output_vectors, vocab_embeddings.T)  # (batch_size, ar_len, vocab_size+2)

        # Apply temperature scaling
        logits = scores * self.temperature

        return logits

    def generate(
        self,
        vocab_embeddings: torch.Tensor,
        word_embedding: torch.Tensor,
        bos_embedding: torch.Tensor,
        eos_idx: int,
        max_length: int = 20,
        num_beams: int = 5,
    ) -> list:
        """
        Autoregressive generation with beam search.

        Full sequence built internally: W (Trsc?) (Trsl?) BOS [generated tokens...]

        Args:
            vocab_embeddings: Full vocabulary WITHOUT pos encoding (vocab_size+2, embedding_dim)
            word_embedding: Query word (1, embedding_dim)
            bos_embedding: BOS token embedding (embedding_dim,)
            eos_idx: Index of EOS in vocabulary (usually vocab_size+1)
            max_length: Maximum sequence length to generate
            num_beams: Number of beams
        Returns:
            List of (sequence_of_vocab_indices, log_prob) tuples
        """
        device = word_embedding.device

        # Initialize beams: each beam is (generated_embeddings_list, vocab_indices_list, log_prob)
        # Start with BOS
        beams = [([bos_embedding], [], 0.0)]

        for step in range(max_length):
            new_beams = []

            for gen_embs_list, vocab_idxs_list, log_prob in beams:
                # If last predicted was EOS, don't extend
                if len(vocab_idxs_list) > 0 and vocab_idxs_list[-1] == eos_idx:
                    new_beams.append((gen_embs_list, vocab_idxs_list, log_prob))
                    continue

                # AR input: BOS + generated tokens
                gen_embs = torch.stack(gen_embs_list).unsqueeze(0)  # (1, gen_len, embedding_dim)

                # Forward pass (builds full sequence internally: W (Trsc?) (Trsl?) + AR input)
                with torch.no_grad():
                    logits = self.forward(
                        gen_embs,  # Just the AR part (BOS + generated)
                        word_embedding,
                        vocab_embeddings
                    )  # (1, gen_len, vocab_size+2)

                # Get logits for next token (last position in the sequence)
                next_logits = logits[0, -1, :]  # (vocab_size+2,)
                log_probs = torch.log_softmax(next_logits, dim=-1)

                # Get top-k candidates
                top_k_log_probs, top_k_vocab_indices = torch.topk(log_probs, k=min(num_beams, len(log_probs)))

                # Create new beams
                for i in range(len(top_k_vocab_indices)):
                    vocab_idx = top_k_vocab_indices[i].item()
                    new_log_prob = log_prob + top_k_log_probs[i].item()

                    # Get embedding for this vocab token (without positional encoding)
                    new_emb = vocab_embeddings[vocab_idx]

                    new_beams.append((
                        gen_embs_list + [new_emb],
                        vocab_idxs_list + [vocab_idx],
                        new_log_prob
                    ))

            # Keep top num_beams
            new_beams.sort(key=lambda x: x[2], reverse=True)
            beams = new_beams[:num_beams]

            # Check if all beams ended
            if all(len(vocab_idxs) > 0 and vocab_idxs[-1] == eos_idx for _, vocab_idxs, _ in beams):
                break

        # Return only vocab indices and log probs
        return [(vocab_idxs, log_prob) for _, vocab_idxs, log_prob in beams]

    def generate_sample(
        self,
        vocab_embeddings: torch.Tensor,
        word_embedding: torch.Tensor,
        bos_embedding: torch.Tensor,
        eos_idx: int,
        max_length: int = 20,
        temperature: float = 1.0
    ) -> tuple:
        """
        Autoregressive generation with temperature-based sampling.

        Args:
            vocab_embeddings: Full vocabulary embeddings (vocab_size+2, embedding_dim)
            word_embedding: Query word (1, embedding_dim)
            bos_embedding: BOS token embedding (embedding_dim,)
            eos_idx: Index of EOS in vocabulary
            max_length: Maximum sequence length to generate
            temperature: Sampling temperature (higher = more diverse)

        Returns:
            Tuple of (sequence_of_vocab_indices, log_prob)
        """
        device = word_embedding.device

        # Start with BOS
        gen_embs_list = [bos_embedding]
        vocab_idxs_list = []
        total_log_prob = 0.0

        for step in range(max_length):
            # AR input: BOS + generated tokens
            gen_embs = torch.stack(gen_embs_list).unsqueeze(0)  # (1, gen_len, embedding_dim)

            # Forward pass
            with torch.no_grad():
                logits = self.forward(
                    gen_embs,
                    word_embedding,
                    vocab_embeddings,
                )  # (1, gen_len, vocab_size+2)

            # Get logits for next token (last position)
            next_logits = logits[0, -1, :]  # (vocab_size+2,)

            # Apply temperature
            if temperature != 1.0:
                next_logits = next_logits / temperature

            # Sample from distribution
            probs = torch.softmax(next_logits, dim=-1)
            vocab_idx = torch.multinomial(probs, num_samples=1).item()

            # Compute log probability
            log_probs = torch.log_softmax(next_logits, dim=-1)
            total_log_prob += log_probs[vocab_idx].item()

            # Get embedding for this token
            new_emb = vocab_embeddings[vocab_idx]

            gen_embs_list.append(new_emb)
            vocab_idxs_list.append(vocab_idx)

            # Stop if EOS
            if vocab_idx == eos_idx:
                break

        return (vocab_idxs_list, total_log_prob)
