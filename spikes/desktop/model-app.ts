import { join } from 'node:path';
import { app, utilityProcess } from 'electron';
import { BUILT_IN } from '../../packages/ai/src/models.ts';

/** Runs the model in a utility process, where Core will live, so the window never waits for it. */
void app.whenReady().then(() => {
  const child = utilityProcess.fork(join(import.meta.dirname, 'model-worker.ts'), [join(process.resourcesPath, BUILT_IN.name)], { stdio: 'inherit' });
  let worked = false;
  child.on('message', (m: unknown) => {
    console.log(m);
    worked = true;
    child.kill();
  });
  child.on('exit', () => app.exit(worked ? 0 : 1));
});
