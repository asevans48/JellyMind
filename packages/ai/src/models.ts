/** How one model wants to be used. Getting any of this wrong gives vectors that look fine and rank badly. */
export interface LocalModel {
  name: string;
  repository: string;
  revision: string;
  licence: string;
  /** Wording the licence wants in a "Notice" file beside the model wherever it is shipped. */
  notice?: string;
  /** Relative to the model's folder. */
  file: string;
  /** Which token's vector stands for the text, or the average, or a ready-made output. */
  pooling: 'first' | 'mean' | 'sentence';
  queryPrefix: string;
  documentPrefix: string;
  maxTokens: number;
  dimensions: number;
  /** Everything the model needs, with SHA-256 sums. */
  files: Record<string, string>;
}

/** Compared in spikes/embeddings.ts; results in docs/PLAN.md, section 4.9. */
export const LOCAL_MODELS = {
  'bge-small-en-v1.5': {
    name: 'bge-small-en-v1.5', repository: 'Xenova/bge-small-en-v1.5', revision: 'ea104dacec62c0de699686887e3f920caeb4f3e3',
    licence: 'MIT', file: 'onnx/model_quantized.onnx', pooling: 'first', dimensions: 384, maxTokens: 512,
    queryPrefix: 'Represent this sentence for searching relevant passages: ', documentPrefix: '',
    files: {
      'tokenizer.json': 'd241a60d5e8f04cc1b2b3e9ef7a4921b27bf526d9f6050ab90f9267a1f9e5c66',
      'tokenizer_config.json': '9261e7d79b44c8195c1cada2b453e55b00aeb81e907a6664974b4d7776172ab3',
      'onnx/model_quantized.onnx': '6c9c6101a956d62dfb5e7190c538226c0c5bb9cb27b651234b6df063ee7dbfe4',
    },
  },
  'embeddinggemma-300m': {
    name: 'embeddinggemma-300m', repository: 'onnx-community/embeddinggemma-300m-ONNX', revision: '5090578d9565bb06545b4552f76e6bc2c93e4a66',
    licence: 'Gemma Terms of Use',
    notice: 'Gemma is provided under and subject to the Gemma Terms of Use found at gemma.ai/resources/terms',
    file: 'onnx/model_q4.onnx', pooling: 'sentence', dimensions: 768, maxTokens: 512,
    queryPrefix: 'task: search result | query: ', documentPrefix: 'title: none | text: ',
    files: {
      'tokenizer.json': '4dda02faaf32bc91031dc8c88457ac272b00c1016cc679757d1c441b248b9c47',
      'tokenizer_config.json': '3ca953eea6c3c9fcda9cf3df22949ff18b216f7c74bd6459230f3f1013953f3a',
      'onnx/model_q4.onnx': 'ad1dfee81a70f7944b9b9d1cc6e48075b832881cf33fab2f2b248be78f3f0043',
      'onnx/model_q4.onnx_data': '599962c3143b040de2dd05e5975be3e9091dd067cacc6a8f7186e3203bab9e02',
    },
  },
} as const satisfies Record<string, LocalModel>;

/** The one built into the app. Changing it re-indexes the library. */
export const BUILT_IN: LocalModel = LOCAL_MODELS['embeddinggemma-300m'];

/** Moonshine models, which take sound as it is and write English. */
export interface SpeechModel {
  name: string;
  repository: string;
  revision: string;
  licence: string;
  encoder: string;
  decoder: string;
  layers: number;
  heads: number;
  headSize: number;
  files: Record<string, string>;
}
const TOKENIZER = {
  'tokenizer.json': '7b913404bdd039af4756783218af4440bc07fb7d6d8258d677e34f95b3ec416f',
  'tokenizer_config.json': 'edaee394565d428ea98a663ae7209cdcfeefc5585c42d7a570ff7c986df2cd15',
};
const PARTS = { encoder: 'onnx/encoder_model_quantized.onnx', decoder: 'onnx/decoder_model_merged_quantized.onnx' };
/** Compared in evals/voice.ts; results in docs/PLAN.md, section 6.7. */
export const SPEECH_MODELS = {
  'moonshine-base': {
    name: 'moonshine-base', repository: 'onnx-community/moonshine-base-ONNX', revision: 'b1e9b6aae3c3c7298f10c3798393fdf38e8fbbad', licence: 'MIT',
    ...PARTS, layers: 8, heads: 8, headSize: 52,
    files: {
      ...TOKENIZER,
      'onnx/encoder_model_quantized.onnx': '1dd9ab0a7f987113d30affcba5a068d11c8f90fa0223caa3e491ade431ad9751',
      'onnx/decoder_model_merged_quantized.onnx': 'cc9f3cd6698a369c6008b41aa60aa3fb3322e7f03c9bdf19d8e6b7200afca4f3',
    },
  },
  'moonshine-tiny': {
    name: 'moonshine-tiny', repository: 'onnx-community/moonshine-tiny-ONNX', revision: 'a6da1241cd305dcd64eab1edbd615f2bb9aabb95', licence: 'MIT',
    ...PARTS, layers: 6, heads: 8, headSize: 36,
    files: {
      ...TOKENIZER,
      'onnx/encoder_model_quantized.onnx': 'c6fc4b7bc5af75c0591fd157a1f3829b533d18e9769a888fd95a62e470dd4f4a',
      'onnx/decoder_model_merged_quantized.onnx': 'eed87831c3a6103534aae7d47a5d485025c659a1323901513961c39fe8a1a367',
    },
  },
} as const satisfies Record<string, SpeechModel>;
export const SPEECH_BUILT_IN: SpeechModel = SPEECH_MODELS['moonshine-base'];
