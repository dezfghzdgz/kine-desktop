# Model hlasových povelů

Malý model pro hledání klíčových slov ("Kine, clip that"), který appka používá
v `src/main/voiceWorker.ts`. Rozpoznává se v počítači - nic se neposílá ven.

- Zdroj: sherpa-onnx (k2-fsa), vydání `kws-models`,
  `sherpa-onnx-kws-zipformer-zh-en-3M-2025-12-20` - jen chunk-16 (int8 encoder
  a joiner, decoder) a `tokens.txt`.
- Licence: Apache-2.0 (jako sherpa-onnx / k2-fsa).
- Hlásky jsou ARPAbet (CMU) - fráze se zapisují v `src/shared/voice.ts`
  a test (`tests/voice.test.mjs`) hlídá, že model každou hlásku zná.
- `en-lexicon.txt.gz` - výslovnosti anglických slov (CMU Pronouncing Dictionary, jak ho dodává
  model sherpa-onnx jako `en.phone`; jen slova z písmen, gzip). Licence BSD (Carnegie Mellon
  University). Používá se jen pro vlastní povely hráče (`src/shared/voiceCustom.ts`) - z textu
  fráze udělá možné výslovnosti, které se pak ověří na hráčově hlase.
