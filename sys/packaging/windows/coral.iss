#ifndef PayloadDir
  #error PayloadDir is required
#endif
#ifndef OutputDir
  #error OutputDir is required
#endif
#ifndef AppVersion
  #error AppVersion is required
#endif
#ifndef SetupAppId
  #define SetupAppId "{{499C4254-1362-4AC0-ACB8-A12BD6863402}"
#endif

[Setup]
AppId={#SetupAppId}
AppName=Coral
AppVersion={#AppVersion}
AppPublisher=Coral
AppPublisherURL=https://github.com/lw-liuwang/coral
DefaultDirName={localappdata}\Programs\Coral
DefaultGroupName=Coral
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0.19045
OutputDir={#OutputDir}
OutputBaseFilename=coral-{#AppVersion}-windows-amd64-setup
Compression=lzma2
SolidCompression=yes
WizardStyle=modern
SetupIconFile=coral.ico
UninstallDisplayIcon={app}\coral.ico
LicenseFile={#PayloadDir}\LICENSE
CloseApplications=no
RestartApplications=no
DisableProgramGroupPage=yes
Uninstallable=yes
VersionInfoVersion={#AppVersion}.0

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"

[Files]
Source: "{#PayloadDir}\coral.exe"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#PayloadDir}\coral-desktop.exe"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#PayloadDir}\coral.ico"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#PayloadDir}\LICENSE"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#PayloadDir}\README.md"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#PayloadDir}\BUILD.json"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#PayloadDir}\THIRD_PARTY_NOTICES.txt"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#PayloadDir}\INNO-LICENSE.txt"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#PayloadDir}\config.example.yaml"; DestDir: "{app}"; Flags: ignoreversion

[Tasks]
Name: "desktopicon"; Description: "Create a desktop shortcut"
Name: "startup"; Description: "Start Coral when I sign in"; Flags: unchecked

[Icons]
Name: "{group}\Coral"; Filename: "{app}\coral-desktop.exe"; Parameters: "{code:DesktopParameters}"; IconFilename: "{app}\coral.ico"
Name: "{autodesktop}\Coral"; Filename: "{app}\coral-desktop.exe"; Parameters: "{code:DesktopParameters}"; IconFilename: "{app}\coral.ico"; Tasks: desktopicon
Name: "{userstartup}\Coral"; Filename: "{app}\coral-desktop.exe"; Parameters: "{code:DesktopParameters} --no-open"; IconFilename: "{app}\coral.ico"; Tasks: startup

[InstallDelete]
Type: files; Name: "{userstartup}\Coral.lnk"; Check: RemoveStartupShortcut

[Run]
Filename: "{app}\coral-desktop.exe"; Parameters: "{code:DesktopParameters}"; Description: "Open Coral"; Flags: postinstall nowait skipifsilent

[UninstallDelete]
Type: files; Name: "{app}\desktop.ini"

[Code]
var
  SourcePage: TInputOptionWizardPage;
  DataPage: TInputDirWizardPage;
  ConfigPage: TInputFileWizardPage;

function ProfileDirectory: String;
begin
  Result := ExpandConstant('{param:PROFILEDIR|}');
  if Result = '' then Result := GetIniString('desktop', 'profile_dir', '', ExpandConstant('{app}\desktop.ini'));
  if Result = '' then Result := ExpandConstant('{localappdata}\Coral');
end;

function DesktopParameters(Param: String): String;
begin
  Result := '--profile-dir ' + AddQuotes(ProfileDirectory);
end;

function HasProfile: Boolean;
begin
  Result := FileExists(AddBackslash(ProfileDirectory) + 'desktop.json');
end;

function RemoveStartupShortcut: Boolean;
begin
  Result := not WizardIsTaskSelected('startup') and
    (GetIniString('desktop', 'startup_link', '', ExpandConstant('{app}\desktop.ini')) <> '');
end;

function InitializeSetup: Boolean;
begin
  Result := (ExpandConstant('{param:CONFIG|}') = '') or (ExpandConstant('{param:DATADIR|}') = '');
  if not Result then MsgBox('Select either a configuration file or a data folder.', mbError, MB_OK);
end;

procedure InitializeWizard;
begin
  SourcePage := CreateInputOptionPage(wpSelectDir, 'Note location',
    'Select where Coral stores your notes.',
    'The default folder is ' + ExpandConstant('{userdocs}\Coral') + '. Upgrades and uninstall keep your notes. You can also use an existing data folder or configuration file.', True, False);
  SourcePage.Add('Use the default data folder');
  SourcePage.Add('Use an existing data folder');
  SourcePage.Add('Use an existing config.yaml');
  SourcePage.SelectedValueIndex := 0;
  DataPage := CreateInputDirPage(SourcePage.ID, 'Existing data folder',
    'Select the folder that contains obsdian and .coral.',
    'Coral uses this folder in place. Setup does not copy or move notes.', False, '');
  DataPage.Add('Data folder:');
  ConfigPage := CreateInputFilePage(DataPage.ID, 'Existing configuration file',
    'Select the original config.yaml if you use external vaults.',
    'Coral keeps the original file and resolves relative paths from its folder.');
  ConfigPage.Add('Configuration file:', 'YAML configuration|*.yaml;*.yml|All files|*.*', '.yaml');
end;

function ShouldSkipPage(PageID: Integer): Boolean;
begin
  Result := False;
  if (PageID = SourcePage.ID) or (PageID = DataPage.ID) or (PageID = ConfigPage.ID) then begin
    if HasProfile or (ExpandConstant('{param:CONFIG|}') <> '') or (ExpandConstant('{param:DATADIR|}') <> '') then Result := True
    else if PageID = DataPage.ID then Result := SourcePage.SelectedValueIndex <> 1
    else if PageID = ConfigPage.ID then Result := SourcePage.SelectedValueIndex <> 2;
  end;
end;

function NextButtonClick(CurPageID: Integer): Boolean;
begin
  Result := True;
  if (CurPageID = DataPage.ID) and not DirExists(DataPage.Values[0]) then begin
    MsgBox('Select an existing data folder.', mbError, MB_OK); Result := False;
  end;
  if (CurPageID = ConfigPage.ID) and not FileExists(ConfigPage.Values[0]) then begin
    MsgBox('Select an existing configuration file.', mbError, MB_OK); Result := False;
  end;
end;

function StopManagedInstance(Executable: String): Boolean;
var Code: Integer;
begin
  Result := True;
  if FileExists(Executable) then begin
    Result := Exec(Executable, '--quit ' + DesktopParameters(''), '', SW_HIDE, ewWaitUntilTerminated, Code);
    if Result then Result := Code = 0;
  end;
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
begin
  Result := '';
  if not StopManagedInstance(ExpandConstant('{app}\coral-desktop.exe')) then
    Result := 'Coral is still running. Select Quit Coral from its tray menu, then retry setup.';
end;

procedure CurStepChanged(CurStep: TSetupStep);
var Params, ConfigValue, DataValue: String; Code: Integer;
begin
  if CurStep = ssPostInstall then begin
    Params := '--configure ' + DesktopParameters('');
    ConfigValue := ExpandConstant('{param:CONFIG|}');
    DataValue := ExpandConstant('{param:DATADIR|}');
    if (ConfigValue = '') and (DataValue = '') and not HasProfile then begin
      if SourcePage.SelectedValueIndex = 1 then DataValue := DataPage.Values[0];
      if SourcePage.SelectedValueIndex = 2 then ConfigValue := ConfigPage.Values[0];
    end;
    if ConfigValue <> '' then Params := Params + ' --config ' + AddQuotes(ConfigValue);
    if DataValue <> '' then Params := Params + ' --data-dir ' + AddQuotes(DataValue);
    if not Exec(ExpandConstant('{app}\coral-desktop.exe'), Params, '', SW_HIDE, ewWaitUntilTerminated, Code) then
      RaiseException('Cannot create the Coral desktop profile. Run setup again.');
    if Code <> 0 then RaiseException('Cannot read the selected configuration or create the desktop profile. Notes were not moved or replaced.');
    SetIniString('desktop', 'profile_dir', ProfileDirectory, ExpandConstant('{app}\desktop.ini'));
    if WizardIsTaskSelected('startup') then
      SetIniString('desktop', 'startup_link', ExpandConstant('{userstartup}\Coral.lnk'), ExpandConstant('{app}\desktop.ini'))
    else SetIniString('desktop', 'startup_link', '', ExpandConstant('{app}\desktop.ini'));
  end;
end;

function InitializeUninstall: Boolean;
begin
  Result := StopManagedInstance(ExpandConstant('{app}\coral-desktop.exe'));
  if not Result then MsgBox('Coral is still running. Select Quit Coral from its tray menu, then retry uninstall.', mbError, MB_OK);
end;
