/**
 * Loaded before the server with `--import`: JellyMind is told that the machine has four processors, so it runs one built-in
 * model at a time, on three threads. It changes what is asked of the machine, not how fast the machine is.
 */
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';

os.availableParallelism = () => 4;
syncBuiltinESMExports();
