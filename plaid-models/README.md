# larc-plaid-models

Trains models on the checked analyses of a [Plaid](https://larc-iu.github.io/plaid/) IGT project and offers them back to it as services.
It needs Python 3.11 or later and a running Plaid server.

```sh
pip install --pre 'larc-plaid-models[cwomp]'
python -m plaid_models --help
```

Each kind of model needs the libraries of its own extra:

- `cwomp`: word analysis, on a GPU.
- `nllb`: translation, on a GPU.
- `mms`: speech-to-text, on a GPU, with the `ffmpeg` program.
- `crf`: tagging, with no GPU.

Without an extra, `--plugin lookup` trains a small word-analysis model that needs no GPU and no download.

The [Trained models](https://larc-iu.github.io/plaid/manual.html#_trained_models) section of the Plaid manual covers the token, training, serving and the settings.
