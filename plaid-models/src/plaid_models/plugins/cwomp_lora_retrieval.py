"""CWoMP's first training (the encoder's) with a LoRA adapter on the encoder,
where CWoMP's own script trains every weight of it.

``cwomp_model.train_model`` copies this file beside CWoMP's scripts as
``lora_retrieval.py`` and runs it in place of ``train_retrieval.py``, with the
same Hydra overrides and three more that this file takes for itself:
``lora_rank``, ``lora_alpha`` and ``lora_dropout``. It then runs CWoMP's script
unchanged, with the one difference that the encoder it loads gets the adapter
before anything trains. The saved encoder is the adapter and the small layers
around the transformer, and names its base model, which loading it reads.

Measured on a project of 4,024 training sentences (2026-12-13): word accuracy
0.748 on its 331 held-out sentences, against 0.752 with every weight trained.
A model takes 0.1 GB, where LaBSE's own weights alone take 1.8 GB.

That was with the adapter on the attention projections alone. On a project of
106 training sentences (2026-12-14, 17 held-out sentences) that gave 0.518,
the feed-forward layers as well 0.714, and the word embeddings on top of
those 0.625, so the adapter is on attention and feed-forward.
"""

import os
import runpy
import sys

#: The attention projections and the feed-forward layers of the encoder
#: (BERT's names, LaBSE's: every linear layer called ``dense``).
TARGET_MODULES = ('query', 'key', 'value', 'dense')


def take_lora_arguments(argv):
    """-> (the ``lora_*`` overrides as a dict of text, argv without them)."""
    mine = {}
    rest = []
    for a in argv:
        key, sep, value = a.partition('=')
        if sep and key.startswith('lora_'):
            mine[key] = value
        else:
            rest.append(a)
    return mine, rest


def main():
    import sentence_transformers
    from peft import LoraConfig, TaskType

    mine, rest = take_lora_arguments(sys.argv[1:])
    config = LoraConfig(task_type=TaskType.FEATURE_EXTRACTION, r=int(mine['lora_rank']),
                        lora_alpha=int(mine['lora_alpha']), lora_dropout=float(mine['lora_dropout']),
                        target_modules=list(TARGET_MODULES))
    base = sentence_transformers.SentenceTransformer

    def with_adapter(*args, **kwargs):
        # A function, not a subclass: the library loads a model's own layers
        # (LaBSE's pooling and dense layer) only into the class it was saved as.
        model = base(*args, **kwargs)
        model.add_adapter(config)
        trainable = sum(p.numel() for p in model.parameters() if p.requires_grad)
        print(f'LoRA adapter (rank {config.r}): {trainable:,} of '
              f'{sum(p.numel() for p in model.parameters()):,} weights train.')
        return model

    # CWoMP's script imports the class by name when it starts, so it gets this.
    sentence_transformers.SentenceTransformer = with_adapter
    script = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'train_retrieval.py')
    sys.argv = [script, *rest]
    runpy.run_path(script, run_name='__main__')


if __name__ == '__main__':
    main()
