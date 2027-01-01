; Makes the Windows installer out of the packaged app, with Inno Setup 6. Run by package.ts, which gives Version, App and Runtime….
; It installs for one person and needs no administrator. Removing the app leaves that person's settings alone.

[Setup]
; Never change this: it is how a newer version finds the one it replaces.
AppId={{6B0C5B0E-6B51-4D0B-9C0C-3E1C2F7B8A54}
AppName=JellyMind
AppVersion={#Version}
AppVerName=JellyMind {#Version}
PrivilegesRequired=lowest
DefaultDirName={autopf}\JellyMind
DisableProgramGroupPage=yes
DisableDirPage=auto
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0
SetupIconFile=icon\icon.ico
UninstallDisplayIcon={app}\JellyMind.exe
WizardStyle=modern
Compression=lzma2
SolidCompression=no

[InstallDelete]
; What an older version had and this one does not.
Type: filesandordirs; Name: "{app}\resources"

[Files]
Source: "{#App}\*"; DestDir: "{app}"; Flags: recursesubdirs createallsubdirs ignoreversion

[Icons]
Name: "{autoprograms}\JellyMind"; Filename: "{app}\JellyMind.exe"

[Run]
Filename: "{app}\JellyMind.exe"; Description: "{cm:LaunchProgram,JellyMind}"; Flags: nowait postinstall skipifsilent

[Code]
{ ONNX Runtime needs Microsoft's Visual C++ runtime, at least as new as the compiler that made it. Microsoft documents
  these values for finding out which one is installed. The key can be named on the command line, to try this on a
  computer that has the runtime: /RUNTIMEKEY=none }
function FoundRuntime(Root: Integer): Boolean;
var
  Key: String;
  Major, Minor: Cardinal;
begin
  Key := 'SOFTWARE\Microsoft\VisualStudio\14.0\VC\Runtimes\' + ExpandConstant('{param:RUNTIMEKEY|X64}');
  Result := RegQueryDWordValue(Root, Key, 'Major', Major) and RegQueryDWordValue(Root, Key, 'Minor', Minor);
  if Result then begin
    Log('Visual C++ runtime: ' + IntToStr(Major) + '.' + IntToStr(Minor) + ' is installed');
    Result := (Major > {#RuntimeMajor}) or ((Major = {#RuntimeMajor}) and (Minor >= {#RuntimeMinor}));
  end;
end;

function InitializeSetup(): Boolean;
begin
  Result := True;
  { The second place is the one for 32-bit programs, where its installer writes too. }
  if FoundRuntime(HKLM64) or FoundRuntime(HKLM32) then
    Log('Visual C++ runtime: nothing to install')
  else begin
    Log('Visual C++ runtime: missing or too old');
    { Nobody is there to answer when the installer runs silently. The app says the same when it starts. }
    if not WizardSilent then
      Result := MsgBox('JellyMind needs Microsoft''s Visual C++ runtime for search by meaning, recommendations and speech, and this computer does not have it, or has an older version.' + #13#10#13#10 +
        'You can get it from Microsoft, before or after installing JellyMind:' + #13#10 + '{#RuntimeAddress}' + #13#10#13#10 +
        'Without it, JellyMind plays your videos and finds them by name.' + #13#10#13#10 + 'Install JellyMind now?', mbConfirmation, MB_YESNO) = IDYES;
  end;
end;
