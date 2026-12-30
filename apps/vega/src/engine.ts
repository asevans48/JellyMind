/**
 * What the shared packages use and the JavaScript engine of Vega OS lacks. `index.js` loads this before anything else.
 * `test/engine.test.ts` fails when a package begins to use something that is missing here as well.
 */
import { URL, URLSearchParams } from 'react-native-url-polyfill/js/URL';
import { fill } from './engine-fill.ts';

Object.assign(globalThis, { URL, URLSearchParams });
fill(globalThis);
