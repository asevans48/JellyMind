import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Control, runningIn, stopServer } from '../src/control.ts';
import { lineWriter } from '../src/log-file.ts';
import { manage, type Machine } from '../src/manage.ts';
import { powershellArgs, scripts, taskXml } from '../src/task.ts';

let folder: string;
beforeEach(() => void (folder = mkdtempSync(join(tmpdir(), 'jellymind manage '))));
afterEach(() => rmSync(folder, { recursive: true, force: true }));

describe('the task that starts with Windows', () => {
  const options = { node: 'C:\\Program Files\\nodejs\\node.exe', main: 'C:\\R&D\\JellyMind\\apps\\server\\src\\main.ts', settings: "C:\\Users\\O'Hara\\App Data\\settings.env", user: 'S-1-5-21-1-2-3-1001' };
  it('runs as the owner, without a password or more rights, and is started again when it dies', () => {
    const xml = taskXml(options);
    for (const part of [
      '<BootTrigger>', '<Interval>PT1M</Interval>', '<MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>', '<LogonType>S4U</LogonType>', '<RunLevel>LeastPrivilege</RunLevel>',
      '<UserId>S-1-5-21-1-2-3-1001</UserId>', '<ExecutionTimeLimit>PT0S</ExecutionTimeLimit>', '<Command>C:\\Program Files\\nodejs\\node.exe</Command>',
      `<Arguments>&quot;C:\\R&amp;D\\JellyMind\\apps\\server\\src\\main.ts&quot; --settings &quot;C:\\Users\\O'Hara\\App Data\\settings.env&quot; --service</Arguments>`,
    ]) expect(xml).toContain(part);
  });
  it('is made by PowerShell without anything that quoting could break', () => {
    const script = scripts.install({ file: "C:\\Users\\O'Hara\\task.xml", node: options.node, port: 8765 });
    expect(script).toContain("Register-ScheduledTask -TaskName 'JellyMind server' -Xml ([IO.File]::ReadAllText('C:\\Users\\O''Hara\\task.xml')) -Force");
    expect(script).toContain("-LocalPort 8765 -Program 'C:\\Program Files\\nodejs\\node.exe' -RemoteAddress LocalSubnet");
    expect(scripts.install({ file: 'x', node: 'y' })).not.toContain('New-NetFirewallRule');
    for (const s of [script, scripts.who, scripts.hold, scripts.start, scripts.remove]) expect(powershellArgs(s).join('')).not.toContain('"');
  });
  it('ends with success unless something went wrong, also when a task or rule that was looked for is not there', () => {
    expect(powershellArgs(scripts.hold).at(-1)).toMatch(/^\$ErrorActionPreference = 'Stop'; try \{ .* \} catch \{ .*; exit 1 \}; exit 0$/);
  });

  const windows = (over: Partial<Machine> = {}) => {
    const [ran, said]: [string[], string[]] = [[], []];
    const machine: Machine = {
      platform: 'win32', env: {}, waitMs: 3000, say: (line) => said.push(line),
      shell: async (script) => (ran.push(script), script === scripts.who ? 'S-1-5-21-9\r\nTrue' : ''), ...over,
    };
    return { ran, said, machine, run: (...args: string[]) => manage([...args, '--settings', join(folder, 'settings.env')], machine) };
  };
  const settings = (port: number, host = '0.0.0.0') => {
    writeFileSync(join(folder, 'settings.env'), `JELLYMIND_JELLYFIN_URL=http://127.0.0.1:1\nJELLYMIND_SERVER_HOST=${host}\nJELLYMIND_SERVER_PORT=${port}`);
    writeFileSync(join(folder, 'secrets.env'), 'JELLYMIND_JELLYFIN_API_KEY=k\nJELLYMIND_JELLYFIN_USERNAME=demo');
  };
  it('is installed, held while the server is stopped, and removed, in that order', async () => {
    const answering = createServer((_, res) => res.end('{}'));
    await new Promise<void>((done) => answering.listen(0, '127.0.0.1', done));
    settings((answering.address() as AddressInfo).port);
    const { ran, said, run } = windows();
    await run('install');
    expect(ran[0]).toBe(scripts.who);
    expect(ran[1]).toContain('Register-ScheduledTask');
    expect(ran[1]).toContain('New-NetFirewallRule');
    expect(readFileSync(join(folder, 'task.xml'), 'utf8')).toContain('S-1-5-21-9');
    expect(said.at(-1)).toContain('is running');
    ran.length = 0;
    await run('stop');
    await run('start');
    await run('remove');
    expect(ran).toEqual([scripts.who, scripts.hold, scripts.who, scripts.start, scripts.who, scripts.who, scripts.hold, scripts.remove]);
    expect(existsSync(join(folder, 'task.xml'))).toBe(false);
    expect(existsSync(join(folder, 'settings.env'))).toBe(true);
    answering.close();
  });
  it('changes nothing without an administrator, with settings that are wrong, or only to be looked at', async () => {
    settings(1);
    const { ran, said, run } = windows({ shell: async (s) => (s === scripts.who ? 'S-1\r\nFalse' : Promise.reject(new Error('ran'))) });
    await expect(run('install')).rejects.toThrow('needs an administrator');
    await run('install', '--print');
    expect(said.join()).toContain('Register-ScheduledTask');
    const other = windows({ platform: 'linux' });
    await expect(other.run('install')).rejects.toThrow('only made for Windows');
    writeFileSync(join(folder, 'secrets.env'), '');
    await expect(windows().run('install')).rejects.toThrow('JELLYMIND_JELLYFIN_API_KEY is missing');
    expect([...ran, ...other.ran]).toEqual([]);
    expect(existsSync(join(folder, 'task.xml'))).toBe(false);
  });
});

describe('asking the server to stop', () => {
  it('reaches it, also the second time', async () => {
    const stop = vi.fn();
    writeFileSync(join(folder, 'stop-request'), 'from before');
    const control = new Control(folder, true, stop);
    expect(runningIn(folder)).toEqual({ pid: process.pid, service: true });
    for (const times of [1, 2]) {
      expect(await stopServer(folder, 1500)).toBe('still running');
      expect(stop).toHaveBeenCalledTimes(times);
    }
    control.done();
    expect(await stopServer(folder)).toBe('not running');
  });
  it('is not misled by what a server that was cut off left behind', async () => {
    writeFileSync(join(folder, 'running.json'), JSON.stringify({ pid: 2 ** 22 + 1, service: false }));
    expect(await stopServer(folder)).toBe('not running');
  });
});

it('keeps a few log files of a limited size', () => {
  mkdirSync(join(folder, 'logs'));
  const file = join(folder, 'logs', 'server.log');
  const write = lineWriter(file, 100);
  for (let i = 0; i < 60; i++) write(`line ${i}`);
  expect(readFileSync(file, 'utf8')).toMatch(/line 59\n$/);
  expect(existsSync(`${file}.3`)).toBe(true);
  expect(existsSync(`${file}.4`)).toBe(false);
  for (const f of [file, `${file}.1`, `${file}.3`]) expect(readFileSync(f, 'utf8').length).toBeLessThan(150);
});
