import { LocalEmbedder } from '../../packages/ai/src/local.ts';
import { BUILT_IN } from '../../packages/ai/src/models.ts';

const t = performance.now();
const e = await LocalEmbedder.open(process.argv[2] ?? '', BUILT_IN);
const opened = Math.round(performance.now() - t);
const [v = []] = await e.embed(['a quiet film about the sea'], 'query');
// Not a window: a utility process port has no origin.
// oxlint-disable-next-line unicorn/require-post-message-target-origin
process.parentPort.postMessage(`packaged model works: ${v.length} numbers, opened in ${opened} ms`);
