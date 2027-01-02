/** Amazon's virtual Fire TV on this machine: starting it, pressing keys on its remote, and taking pictures of its screen. */
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { connect as open } from 'node:http2';
import { connect } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

export const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
/** Where the SDK's own installer puts it. */
const VEGA = join(homedir(), 'vega');
const NAME = 'emulator-5554';
const DEVICE_PORT = 5554;
/** Free on this Mac when nobody develops for Android. */
const PICTURES_PORT = 8554;
const PICTURE = '/android.emulation.control.EmulatorController/getScreenshot';

/** Runs a command of the SDK, which its `env` file puts on the path. Fails with what the command said. */
export async function vega(args: readonly string[], { cwd, minutes = 2 }: { cwd?: string; minutes?: number } = {}): Promise<string> {
  try {
    const { stdout, stderr } = await promisify(execFile)('/bin/bash', ['-c', 'source "$0" && exec "$@"', join(VEGA, 'env'), ...args], { cwd, timeout: minutes * 60_000, maxBuffer: 64 * 1024 * 1024 });
    return stdout + stderr;
  } catch (e) {
    const { stdout = '', stderr = '' } = e as { stdout?: string; stderr?: string };
    throw new Error(`${args.slice(0, 3).join(' ')} failed\n${(stdout + stderr).trim().split('\n').slice(-25).join('\n')}`, { cause: e });
  }
}

/** The newest SDK here, and the device that was made for it. */
function installed(): { agent: string; instance: string } {
  const versions = join(VEGA, 'sdk/vega-sdk/main');
  const version = existsSync(versions) ? readdirSync(versions).filter((v) => /^\d/.test(v)).toSorted((a, b) => b.localeCompare(a, 'en', { numeric: true }))[0] : undefined;
  if (!version) throw new Error('The Vega SDK is not on this machine. docs/PLAN.md says how to install it');
  const vvd = join(versions, version, 'vvd');
  const instance = existsSync(join(vvd, 'instances')) ? readdirSync(join(vvd, 'instances')).find((n) => existsSync(join(vvd, 'instances', n, 'userdata.qcow2'))) : undefined;
  if (!instance) throw new Error('There is no virtual device yet. Start it once with "vega virtual-device start", and stop it again');
  return { agent: join(vvd, 'images/tv/vmtools/agent'), instance: join(vvd, 'instances', instance) };
}
const answers = (port: number) => new Promise<boolean>((done) => {
  const probe = connect(port, '127.0.0.1');
  probe.once('connect', () => (probe.destroy(), done(true))).once('error', () => done(false));
});

export class VirtualDevice {
  readonly #child: ChildProcess;
  readonly #folder: string;
  private constructor(child: ChildProcess, folder: string) {
    this.#child = child;
    this.#folder = folder;
  }

  /**
   * As `vega virtual-device start` does it, without a window or a sound, unless JELLYMIND_TEST_SHOW=1, and with one door more. None of Vega's own ways to take a
   * picture works on this device, and the emulator below it can. Of all that the emulator lets a program do through that
   * door, the list allows the picture alone, and only from this machine.
   */
  static async start(): Promise<VirtualDevice> {
    if (await answers(DEVICE_PORT)) throw new Error('A virtual device is running already. Stop it first, as this test needs its own');
    const { agent, instance } = installed();
    const folder = mkdtempSync(join(tmpdir(), 'jellymind tv device '));
    const unseen = process.env['JELLYMIND_TEST_SHOW'] === '1' ? [] : ['-no-window', '-audio', 'none'];
    const allowed = join(folder, 'allowed.json');
    writeFileSync(allowed, JSON.stringify({ unprotected: [PICTURE], allowlist: [] }));
    const child = spawn(join(agent, 'emulator'), [
      '-avd-arch', 'arm64', '-skindir', join(agent, 'skins'), '-skin', 'tv-remote', '-ports', `${DEVICE_PORT},${DEVICE_PORT + 1}`, '-dns-server', 'auto',
      '-sysdir', instance, '-datadir', instance, '-data', join(instance, 'userdata.qcow2'), ...unseen,
      '-grpc', String(PICTURES_PORT), '-grpc-use-jwt', '-grpc-allowlist', allowed, '-keyboard-mapping', 'KEY_ESC:KEY_BACK',
    ], { stdio: 'ignore' });
    const device = new VirtualDevice(child, folder);
    let failed: Error | undefined;
    child.once('error', (e) => (failed = e));
    for (const end = Date.now() + 180_000; Date.now() < end; await wait(1000)) {
      if (failed || child.exitCode !== null) break;
      // It listens well before it has a network. 10.0.2.2 is this machine, seen from there.
      if (await device.shell('ping -c 1 -W 1 10.0.2.2').then((said) => said.includes(' 0% packet loss'), () => false)) return device;
    }
    await device.stop();
    throw new Error('The virtual device did not start', { cause: failed });
  }
  async stop(): Promise<void> {
    if (this.#child.pid !== undefined && this.#child.exitCode === null && !this.#child.signalCode) {
      const gone = once(this.#child, 'exit');
      this.#child.kill('SIGTERM');
      await Promise.race([gone, wait(20_000).then(() => this.#child.kill('SIGKILL'))]);
      await gone;
    }
    rmSync(this.#folder, { recursive: true, force: true });
  }

  /** The line to the device drops now and then while it settles after starting. Then nothing was done yet. */
  async shell(command: string): Promise<string> {
    for (let tries = 0; ; tries++) {
      try {
        return await vega(['vega', 'exec', 'vda', '-s', NAME, 'shell', command]);
      } catch (e) {
        if (tries >= 15 || !/device '[^']*' not found|device offline/.test((e as Error).message)) throw e;
        await wait(1000);
      }
    }
  }
  /** Everything the device logs from now on, as it comes. It ends with the device. */
  log(hear: (text: string) => void): void {
    // Without following it, the log says nothing at all on this device.
    const child = spawn('/bin/bash', ['-c', 'source "$0" && exec vega exec vda -s "$1" shell loggingctl log -f', join(VEGA, 'env'), NAME], { stdio: ['ignore', 'pipe', 'ignore'] });
    child.once('error', () => {});
    child.stdout.setEncoding('utf8').on('data', hear);
  }
  async run(vpkg: string, app: string): Promise<void> {
    await vega(['vega', 'run-app', vpkg, app, '-d', 'VirtualDevice']);
  }
  async again(app: string): Promise<void> {
    await vega(['vega', 'device', 'terminate-app', '-d', 'VirtualDevice', '-a', app]);
    await vega(['vega', 'device', 'launch-app', '-d', 'VirtualDevice', '-a', app]);
  }
  /** Back to an app that is running, as from Vega's own Home. The SDK's "launch-app" would end it first. */
  async return(app: string): Promise<void> {
    await this.shell(`vlcm launch-app pkg://${app}`);
  }
  /** Keys of the remote, such as "DOWN DOWN SELECT", at the pace of a person. */
  async press(keys: string): Promise<void> {
    await this.shell(keys.split(' ').map((k) => `inputd-cli button_press KEY_${k === 'SELECT' ? 'KPENTER' : k}; sleep 0.3`).join('; '));
  }
  /** Two keys held together. The television itself listens for some of these, for what helps people who do not see well. */
  async hold(one: string, other: string): Promise<void> {
    const keys = [one, other].map((k) => `KEY_${k}`);
    await this.shell(`{ ${keys.map((k) => `echo button_hold ${k}; `).join('')}sleep 3; ${keys.map((k) => `echo button_release ${k}; `).join('')}echo exit; } | inputd-cli start`);
  }
  /** Into the keyboard that is on the screen, and then its last button. */
  async type(text: string): Promise<void> {
    if (!/^[\w.:-]+(?: [\w.:-]+)*$/.test(text)) throw new Error('Only plain letters, digits, dots, colons, dashes and single spaces');
    // Letters are still coming when the command is over, and a space pressed meanwhile would stand among them.
    await this.shell(text.split(' ').map((word) => `inputd-cli send_text ${word}`).join('; sleep 1; inputd-cli button_press KEY_SPACE; sleep 0.3; '));
  }

  /** The screen as PNG. */
  picture(): Promise<Buffer> {
    return new Promise((done, failed) => {
      const session = open(`http://127.0.0.1:${PICTURES_PORT}`);
      session.once('error', failed);
      const call = session.request({ ':method': 'POST', ':path': PICTURE, 'content-type': 'application/grpc', te: 'trailers' });
      const parts: Buffer[] = [];
      call.on('data', (d: Buffer) => parts.push(d)).once('error', failed).once('end', () => {
        session.close();
        const all = Buffer.concat(parts);
        const from = all.indexOf(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
        if (from < 0) failed(new Error('The emulator sent no picture'));
        // The time it was taken follows after it.
        else done(all.subarray(from, all.lastIndexOf('IEND') + 8));
      });
      // An empty question: the whole screen, as it is.
      call.end(Buffer.alloc(5));
    });
  }
  /** The screen once nothing moves on it any more, or after a while in any case. */
  async still(): Promise<Buffer> {
    let last = await this.picture();
    for (let same = 0, tries = 0; same < 3 && tries < 40; tries++) {
      await wait(150);
      const now = await this.picture();
      same = now.equals(last) ? same + 1 : 0;
      last = now;
    }
    return last;
  }
}
