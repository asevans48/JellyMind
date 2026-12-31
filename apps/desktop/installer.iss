; Makes the Windows installer out of the packaged app, with Inno Setup 6. Run by package.ts, which gives Version and App.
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
