import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { defaultSettingsFile, parseSettings, pathsIn, readSettings, SettingsError, settingsFrom, writeTemplates } from '../src/settings.ts';

let folder: string;
let file: string;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'jellymind settings '));
  file = join(folder, 'settings.env');
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));
const secrets = (text: string) => writeFileSync(join(folder, 'secrets.env'), text);
const problems = (f: () => unknown): string[] => {
  try {
    f();
  } catch (e) {
    if (e instanceof SettingsError) return e.problems;
    throw e;
  }
  return [];
};

describe('the settings files', () => {
  it('take values as they are, as scripts/load-env.sh does', () => {
    expect(parseSettings('# note\r\nA=1\r\n B=2\r\nPATH_1=C:\\Media Files\\x#y\r\nQ=" a b "\nS=\'x\'\nEMPTY=\nK=a=$b \nnothing')).toEqual({
      A: '1', PATH_1: 'C:\\Media Files\\x#y', Q: ' a b ', S: 'x', K: 'a=$b',
    });
  });
  it('are read as Notepad and PowerShell write them', () => {
    secrets('JELLYMIND_JELLYFIN_API_KEY=k\nJELLYMIND_JELLYFIN_USERNAME=demo');
    for (const bytes of [Buffer.from('\uFEFFJELLYMIND_JELLYFIN_URL=http://jf.test:8096', 'utf8'), Buffer.from('\uFEFFJELLYMIND_JELLYFIN_URL=http://jf.test:8096', 'utf16le')]) {
      writeFileSync(file, bytes);
      expect(settingsFrom(readSettings({}, file)).config.jellyfin.url).toBe('http://jf.test:8096');
    }
  });
  it('say what is missing or wrong, a line for each, where to set it, and never a value', () => {
    writeFileSync(file, 'JELLYMIND_SERVER_PORT=hunter2\nJELLYMIND_JELLYFIN_PUBLIC_URL=ftp://hunter2\nJELLYMIND_COPIES_KEPT=-1');
    const said = problems(() => settingsFrom(readSettings({}, file)));
    expect(said).toHaveLength(6);
    expect(said).toContain(`JELLYMIND_JELLYFIN_URL is missing. Set it in ${file}`);
    expect(said).toContain(`JELLYMIND_JELLYFIN_API_KEY is missing. Set it in ${join(folder, 'secrets.env')}`);
    expect(said).toContain(`JELLYMIND_SERVER_PORT is not in the expected form. Correct it in ${file}`);
    expect(said.join()).not.toContain('hunter2');
    expect(problems(() => readSettings({}, join(folder, 'none.env')))[0]).toContain('There is no settings file');
  });
  it('put everything beside themselves, and give way to the environment', () => {
    writeFileSync(file, 'JELLYMIND_JELLYFIN_URL=http://jf.test:8096\nJELLYMIND_SERVER_PORT=1\nJELLYMIND_JELLYFIN_API_KEY=k\nJELLYMIND_COPIES_FOLDER=other\nJELLYMIND_TYPO=1');
    secrets('JELLYMIND_JELLYFIN_USERNAME=demo');
    const s = settingsFrom(readSettings({ JELLYMIND_SERVER_PORT: '2', JELLYMIND_SERVER_HOST: '' }, file));
    expect(s).toMatchObject({ port: 2, host: '127.0.0.1', folder, index: join(folder, 'jellymind.duckdb'), copies: { folder: join(folder, 'other'), everyHours: 24, keep: 7 } });
    expect(s.warnings).toHaveLength(2);
    expect(s.warnings.join()).toContain('JELLYMIND_TYPO is not a setting');
    expect(s.warnings.join()).toContain('JELLYMIND_JELLYFIN_API_KEY belongs in');
  });
  it('say what a process is for, and that several need Postgres', () => {
    const base = { JELLYMIND_JELLYFIN_URL: 'http://jf.test', JELLYMIND_JELLYFIN_API_KEY: 'k', JELLYMIND_JELLYFIN_USERNAME: 'demo' };
    const role = (more: object) => settingsFrom(readSettings({ ...base, ...more })).role;
    expect([role({}), role({ JELLYMIND_SERVER_ROLE: '' }), role({ JELLYMIND_SERVER_ROLE: 'both' })]).toEqual(['both', 'both', 'both']);
    for (const r of ['api', 'worker']) {
      expect(role({ JELLYMIND_SERVER_ROLE: r, JELLYMIND_DATABASE_URL: 'postgres://db.test/x' })).toBe(r);
      expect(problems(() => role({ JELLYMIND_SERVER_ROLE: r }))).toEqual([
        `JELLYMIND_SERVER_ROLE is ${r}, and several processes can only share a Postgres database. Set JELLYMIND_DATABASE_URL in the environment, or take the role away for one process that does everything`,
      ]);
    }
    expect(problems(() => role({ JELLYMIND_SERVER_ROLE: 'media' }))).toEqual(['JELLYMIND_SERVER_ROLE has to be api, worker or both. Correct it']);
  });
  it('are not looked at when the environment has the settings', () => {
    const read = readSettings({ JELLYMIND_JELLYFIN_URL: 'http://jf.test', JELLYMIND_INDEX_FILE: ':memory:' });
    expect(read.file).toBeUndefined();
    expect(pathsIn(read).index).toBe(':memory:');
  });
  it('are made once, with every name one the server knows', () => {
    expect(writeTemplates(file).map((f) => f.made)).toEqual([true, true]);
    if (process.platform !== 'win32') expect(statSync(join(folder, 'secrets.env')).mode & 0o777).toBe(0o600);
    const names = (f: string) => [...readFileSync(join(folder, f), 'utf8').matchAll(/^([A-Z_]+)=/gm)].map((m) => `${m[1]}=1`).join('\n');
    const [plain, secret] = [names('settings.env'), names('secrets.env')];
    writeFileSync(file, plain);
    expect(writeTemplates(file).map((f) => f.made)).toEqual([false, false]);
    expect(readFileSync(file, 'utf8')).toBe(plain);
    secrets(secret);
    expect(readSettings({}, file).warnings).toEqual([]);
  });
  it('have a place on each system that is not the app\'s', () => {
    expect(defaultSettingsFile({ LOCALAPPDATA: join('C:', 'Users', 'me') }, 'win32')).toBe(join('C:', 'Users', 'me', 'JellyMindServer', 'settings.env'));
    expect(defaultSettingsFile({}, 'darwin')).toContain('JellyMindServer');
  });
});
