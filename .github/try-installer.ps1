# Installs the app as a person would, for this account alone, starts it, and removes it again. It is installed twice, the
# second time over the first: once looking for a C++ runtime that does not exist, and once for the one that this machine has.
$ErrorActionPreference = 'Stop'
$setup = (Get-Item out/JellyMind-*-setup.exe).FullName
foreach ($try in @(@('/RUNTIMEKEY=none', 'missing or too old'), @('', 'nothing to install'))) {
  $log = Join-Path $env:RUNNER_TEMP 'setup.log'
  $p = Start-Process $setup "/VERYSILENT /SUPPRESSMSGBOXES /NORESTART /CURRENTUSER /LOG=`"$log`" $($try[0])" -Wait -PassThru
  if ($p.ExitCode) { throw "The installer ended with $($p.ExitCode)" }
  $said = (Select-String -Path $log -Pattern 'Visual C\+\+ runtime: .*').Matches.Value -join '; '
  Write-Output "::notice title=Runtime check of the installer::$($try[0]) $said"
  if ($said -notlike "*$($try[1])*") { throw "The installer did not say '$($try[1])'" }
}
$folder = Join-Path $env:LOCALAPPDATA 'Programs\JellyMind'
$env:JELLYMIND_DATA_DIR = Join-Path $env:RUNNER_TEMP 'installed-app'
$app = Start-Process (Join-Path $folder 'JellyMind.exe') -PassThru
Start-Sleep 15
if ($app.HasExited) { throw "The installed app stopped by itself, with $($app.ExitCode)" }
Write-Output 'installed, and the app runs'
Stop-Process -Id $app.Id
Start-Sleep 3
$p = Start-Process (Join-Path $folder 'unins000.exe') '/VERYSILENT /SUPPRESSMSGBOXES /NORESTART' -Wait -PassThru
if ($p.ExitCode) { throw "Removing it ended with $($p.ExitCode)" }
Start-Sleep 5
if (Test-Path (Join-Path $folder 'JellyMind.exe')) { throw 'The app is still there after removing it' }
Write-Output 'removed'
