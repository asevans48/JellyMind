# Installs the app as a person would, for this account alone, starts it, and removes it again.
$ErrorActionPreference = 'Stop'
$setup = (Get-Item out/JellyMind-*-setup.exe).FullName
$p = Start-Process $setup '/VERYSILENT /SUPPRESSMSGBOXES /NORESTART /CURRENTUSER' -Wait -PassThru
if ($p.ExitCode) { throw "The installer ended with $($p.ExitCode)" }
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
