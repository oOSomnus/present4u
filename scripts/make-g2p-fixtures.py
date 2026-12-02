"""Generate golden phoneme fixtures with misaki (Kokoro's official G2P).

Dev-only. Run in a throwaway environment, e.g.:

    uv venv /tmp/misaki-env && VIRTUAL_ENV=/tmp/misaki-env uv pip install "misaki[zh,ja]"
    /tmp/misaki-env/bin/python scripts/make-g2p-fixtures.py

Writes test/fixtures/g2p/<lang>.json as [{"text": ..., "phonemes": ...}, ...].
The settings mirror kokoro's KPipeline for the Kokoro-82M v1.0 model:
  zh -> ZHG2P(version=None) (legacy jieba + pypinyin path)
  ja -> JAG2P() (cutlet path)
  es/fr-fr/it/pt-br/hi -> EspeakG2P(language=...)
"""
import json
import pathlib

ROOT = pathlib.Path(__file__).resolve().parent.parent
FIX = ROOT / 'test' / 'fixtures' / 'g2p'
corpus = json.loads((FIX / 'corpus.json').read_text(encoding='utf-8'))


def run(lang, g2p):
    out = []
    for text in corpus[lang]:
        ps, _ = g2p(text)
        out.append({'text': text, 'phonemes': ps})
    (FIX / f'{lang}.json').write_text(json.dumps(out, ensure_ascii=False, indent=1), encoding='utf-8')
    print(lang, len(out))


import os  # noqa: E402
# espeak-ng silently ignores data paths longer than ~160 chars; allow an override with a short path.
if os.environ.get('ESPEAK_DATA_SHORT'):
    import espeakng_loader
    espeakng_loader.get_data_path = lambda: os.environ['ESPEAK_DATA_SHORT']
from misaki import zh, ja, espeak  # noqa: E402

run('zh', zh.ZHG2P())
run('ja', ja.JAG2P())
for lang in ('es', 'fr-fr', 'it', 'pt-br', 'hi'):
    run(lang, espeak.EspeakG2P(language=lang))
