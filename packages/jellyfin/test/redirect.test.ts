/** On Vega a request follows redirects whatever it is told. Here that is what the platform's own request does. */
import { afterAll, beforeAll, expect, it, vi } from 'vitest';

let where = '';
class Follows extends EventTarget {
  readyState = 0;
  status = 200;
  statusText = 'OK';
  responseURL = '';
  response = '{"Version":"12.4.0","AccessToken":"x","User":{"Id":"u"}}';
  responseText = this.response;
  upload = new EventTarget();
  timeout = 0;
  onloadend: (() => void) | undefined;
  #asked = '';
  open(_: string, url: string): void {
    this.#asked = url;
  }
  setRequestHeader(): void {}
  getAllResponseHeaders(): string {
    return 'content-type: application/json';
  }
  abort(): void {}
  send(): void {
    this.responseURL = where || this.#asked;
    this.readyState = 4;
    setTimeout(() => this.onloadend?.(), 0);
  }
}
let client: InstanceType<typeof import('../src/index.ts').JellyfinClient>;
beforeAll(async () => {
  vi.stubGlobal('XMLHttpRequest', Follows);
  vi.resetModules();
  const { JellyfinClient } = await import('../src/index.ts');
  client = new JellyfinClient({ url: 'http://jellyfin.invalid/base', apiKey: 'k', readOnly: true, allowTranscode: false, allowSignIn: true }, { deviceId: 'd', deviceName: 'n', version: '0' });
});
afterAll(() => vi.unstubAllGlobals());

it('takes an answer from the address that was asked', async () => {
  where = '';
  await expect(client.serverInfo()).resolves.toMatchObject({ Version: '12.4.0' });
  await expect(client.signIn('me', 'secret')).resolves.toBeUndefined();
});
it.each(['http://elsewhere.invalid/base/System/Info/Public', 'http://jellyfin.invalid/other', 'https://jellyfin.invalid/base/System/Info/Public'])('takes none from %s', async (from) => {
  where = from;
  await expect(client.serverInfo()).rejects.toMatchObject({ name: 'JellyfinError', code: 'ERR_REDIRECTED' });
  await expect(client.signIn('me', 'secret')).rejects.toMatchObject({ code: 'ERR_REDIRECTED' });
});
