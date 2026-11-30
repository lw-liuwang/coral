#ifndef PayloadDir
  #error PayloadDir is required
#endif
#ifndef OutputDir
  #error OutputDir is required
#endif
#ifndef AppVersion
  #error AppVersion is required
#endif

[Setup]
AppId={{499C4254-1362-4AC0-ACB8-A12BD6863402}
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
SetupIconFile=..\..\internal\desktop\coral.ico
UninstallDisplayIcon={app}\coral.ico
LicenseFile={#PayloadDir}\LICENSE
CloseApplications=no
RestartApplications=no
DisableProgramGroupPage=yes
Uninstallable=yes
VersionInfoVersion={#AppVersion}.0

[Languages]
Name: "chinesesimplified"; MessagesFile: "ChineseSimplified.isl"
Name: "english"; MessagesFile: "compiler:Default.isl"

[Files]
Source: "{#PayloadDir}\coral.exe"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#PayloadDir}\coral-desktop.exe"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#PayloadDir}\LICENSE"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#PayloadDir}\README.md"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#PayloadDir}\BUILD.json"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#PayloadDir}\THIRD_PARTY_NOTICES.txt"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#PayloadDir}\config.example.yaml"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\..\internal\desktop\coral.ico"; DestDir: "{app}"; Flags: ignoreversion
Source: "INNO-LICENSE.txt"; DestDir: "{app}"; Flags: ignoreversion

[Tasks]
Name: "desktopicon"; Description: "创建桌面快捷方式"; Flags: unchecked

[Icons]
Name: "{group}\Coral"; Filename: "{app}\coral-desktop.exe"; Parameters: "{code:DesktopParameters}"; IconFilename: "{app}\coral.ico"
Name: "{autodesktop}\Coral"; Filename: "{app}\coral-desktop.exe"; Parameters: "{code:DesktopParameters}"; IconFilename: "{app}\coral.ico"; Tasks: desktopicon

[Run]
Filename: "{app}\coral-desktop.exe"; Parameters: "{code:DesktopParameters}"; Description: "打开 Coral"; Flags: postinstall nowait skipifsilent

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

procedure InitializeWizard;
begin
  SourcePage := CreateInputOptionPage(wpSelectDir, '笔记保存位置',
    '默认将笔记保存在当前用户的数据目录，升级和卸载不会删除它们。',
    '使用旧版 Coral 时，可以选择已有数据目录或配置文件。不会自动移动或覆盖笔记。', True, False);
  SourcePage.Add('使用默认数据目录');
  SourcePage.Add('使用已有数据目录');
  SourcePage.Add('使用已有 config.yaml');
  SourcePage.SelectedValueIndex := 0;
  DataPage := CreateInputDirPage(SourcePage.ID, '选择已有数据目录',
    '选择包含 obsdian 和 .coral 的数据根目录。',
    'Coral 将直接使用这个位置；不会复制或移动文件。', False, '');
  DataPage.Add('数据目录：');
  ConfigPage := CreateInputFilePage(DataPage.ID, '选择已有配置文件',
    '已有外部知识库时，选择原来的 config.yaml。',
    '保留原配置及其相对路径，不自动改写配置文件。');
  ConfigPage.Add('配置文件：', 'YAML 配置|*.yaml;*.yml|所有文件|*.*', '.yaml');
end;

function ShouldSkipPage(PageID: Integer): Boolean;
begin
  Result := False;
  if (PageID = SourcePage.ID) or (PageID = DataPage.ID) or (PageID = ConfigPage.ID) then begin
    if HasProfile then Result := True
    else if PageID = DataPage.ID then Result := SourcePage.SelectedValueIndex <> 1
    else if PageID = ConfigPage.ID then Result := SourcePage.SelectedValueIndex <> 2;
  end;
end;

function NextButtonClick(CurPageID: Integer): Boolean;
begin
  Result := True;
  if (CurPageID = DataPage.ID) and not DirExists(DataPage.Values[0]) then begin
    MsgBox('请选择已有的数据目录。', mbError, MB_OK); Result := False;
  end;
  if (CurPageID = ConfigPage.ID) and not FileExists(ConfigPage.Values[0]) then begin
    MsgBox('请选择已有配置文件。', mbError, MB_OK); Result := False;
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
    Result := 'Coral 尚未退出。请通过托盘退出后重试；安装程序不会强制结束进程。';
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
      RaiseException('无法创建 Coral 桌面配置。请重新运行安装程序。');
    if Code <> 0 then RaiseException('无法读取所选配置或创建桌面配置。笔记未被移动或覆盖。');
    SetIniString('desktop', 'profile_dir', ProfileDirectory, ExpandConstant('{app}\desktop.ini'));
  end;
end;

function InitializeUninstall: Boolean;
begin
  Result := StopManagedInstance(ExpandConstant('{app}\coral-desktop.exe'));
  if not Result then MsgBox('Coral 尚未退出。请通过托盘退出后重试。', mbError, MB_OK);
end;
