import { execFile } from 'node:child_process';
import { join } from 'node:path';

/**
 * The server as a scheduled task of Windows. A real Windows service has to answer the service manager, which node cannot do
 * without a program in between. A task can start before anyone signs in, needs no password and nothing to download.
 */
export const TASK = 'JellyMind server';
const RULE = 'JellyMind-Server';

export interface TaskOptions {
  /** This node, and the server's main.ts and settings file. */
  node: string;
  main: string;
  settings: string;
  /** The account it runs as, as Windows numbers it. */
  user: string;
}
const xml = (v: string) => v.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');

/**
 * Started with the machine, and looked at every minute: Windows leaves a running one alone and starts one that died. It
 * runs as whoever installs it, without a password kept (S4U) and without administrator rights.
 */
export const taskXml = ({ node, main, settings, user }: TaskOptions): string => `<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo>
    <Description>The JellyMind server. Installed and removed with apps\\server\\src\\manage.ts.</Description>
  </RegistrationInfo>
  <Triggers>
    <BootTrigger>
      <Enabled>true</Enabled>
    </BootTrigger>
    <TimeTrigger>
      <Repetition>
        <Interval>PT1M</Interval>
        <StopAtDurationEnd>false</StopAtDurationEnd>
      </Repetition>
      <StartBoundary>2026-01-01T00:00:00</StartBoundary>
      <Enabled>true</Enabled>
    </TimeTrigger>
  </Triggers>
  <Principals>
    <Principal id="Author">
      <UserId>${xml(user)}</UserId>
      <LogonType>S4U</LogonType>
      <RunLevel>LeastPrivilege</RunLevel>
    </Principal>
  </Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <StartWhenAvailable>true</StartWhenAvailable>
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
    <Priority>6</Priority>
    <Enabled>true</Enabled>
  </Settings>
  <Actions Context="Author">
    <Exec>
      <Command>${xml(node)}</Command>
      <Arguments>${xml(`"${main}" --settings "${settings}" --service`)}</Arguments>
      <WorkingDirectory>${xml(join(main, '../../../..'))}</WorkingDirectory>
    </Exec>
  </Actions>
</Task>
`;

const quoted = (v: string) => `'${v.replaceAll("'", "''")}'`;
/** PowerShell, which every Windows has. None of it holds a double quote, so it survives being passed on. */
export const scripts = {
  who: `$me = [Security.Principal.WindowsIdentity]::GetCurrent(); $me.User.Value; (New-Object Security.Principal.WindowsPrincipal $me).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)`,
  /** `file` holds the task. The rule lets the home network in, which Windows would otherwise not ask about. */
  install: ({ file, node, port }: { file: string; node: string; port?: number | undefined }) => [
    `Register-ScheduledTask -TaskName ${quoted(TASK)} -Xml ([IO.File]::ReadAllText(${quoted(file)})) -Force | Out-Null`,
    `Remove-NetFirewallRule -Name ${quoted(RULE)} -ErrorAction SilentlyContinue`,
    ...(port === undefined ? [] : [`New-NetFirewallRule -Name ${quoted(RULE)} -DisplayName ${quoted(TASK)} -Direction Inbound -Action Allow -Protocol TCP -LocalPort ${port} -Program ${quoted(node)} -RemoteAddress LocalSubnet | Out-Null`]),
    `Start-ScheduledTask -TaskName ${quoted(TASK)}`,
  ].join('; '),
  /** Kept from starting it again. Says whether there was one. */
  hold: `$task = Get-ScheduledTask -TaskName ${quoted(TASK)} -ErrorAction SilentlyContinue; if ($task) { Disable-ScheduledTask -TaskName ${quoted(TASK)} | Out-Null; 'held' }`,
  start: `Enable-ScheduledTask -TaskName ${quoted(TASK)} | Out-Null; Start-ScheduledTask -TaskName ${quoted(TASK)}`,
  remove: [
    `Get-ScheduledTask -TaskName ${quoted(TASK)} -ErrorAction SilentlyContinue | Unregister-ScheduledTask -Confirm:$false`,
    `Remove-NetFirewallRule -Name ${quoted(RULE)} -ErrorAction SilentlyContinue`,
  ].join('; '),
};

export type Shell = (script: string) => Promise<string>;
/**
 * Ends with a plain 0. Left to itself PowerShell ends with 1 when the last command found nothing, such as a task that
 * was never installed, even though that was asked to pass quietly.
 */
export const powershellArgs = (script: string): string[] => [
  '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command',
  `$ErrorActionPreference = 'Stop'; try { ${script} } catch { [Console]::Error.WriteLine($_.Exception.Message); exit 1 }; exit 0`,
];
export const powershell: Shell = (script) => new Promise((ok, no) => {
  // Started from the newer PowerShell, this would tell the older one to load the newer one's modules.
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => k.toLowerCase() !== 'psmodulepath'));
  execFile('powershell.exe', powershellArgs(script), { env, windowsHide: true }, (e, out, err) => (e ? no(new Error(err.trim() || e.message)) : ok(out.trim())));
});
