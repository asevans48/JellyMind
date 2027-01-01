# Lists the compiled files that came with packages in the app for the test, and makes sure that those for graphics cards
# are not among them. Then lets Windows say the sentence that the speech model is tested with.
$ErrorActionPreference = 'Stop'
$app = Split-Path $env:JELLYMIND_TEST_APP
$files = Get-ChildItem (Join-Path $app 'resources\app.asar.unpacked') -Recurse -File
if (-not ($files.Name -contains 'onnxruntime.dll')) { throw 'onnxruntime.dll is not in the app' }
$extra = $files | Where-Object { $_.Name -match '^(DirectML|dxcompiler|dxil)\.dll$' }
if ($extra) { throw "The app holds $($extra.Name -join ', ')" }
# Windows has a DirectML of its own, which would be opened if anything asked for one.
$own = Test-Path (Join-Path $env:SystemRoot 'System32\DirectML.dll')
Write-Output "::notice title=Compiled files in the Windows app::$($files.Name -join ', '). DirectML.dll in this Windows itself: $own"
try {
  Add-Type -AssemblyName System.Speech
  $file = Join-Path $env:RUNNER_TEMP 'spoken.wav'
  $format = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(16000, [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen, [System.Speech.AudioFormat.AudioChannel]::Mono)
  $voice = New-Object System.Speech.Synthesis.SpeechSynthesizer
  $voice.SetOutputToWaveFile($file, $format)
  $voice.Speak('play night ferry')
  $voice.Dispose()
  Add-Content $env:GITHUB_ENV "JELLYMIND_TEST_SPEECH=$file"
} catch {
  Write-Output "::warning title=No voice::The speech model is only given a tone, because Windows could not speak: $($_.Exception.Message)"
}
