param(
    [Parameter(Mandatory = $true)][string]$Installer,
    [Parameter(Mandatory = $true)][string]$WorkDirectory,
    [Parameter(Mandatory = $true)][Guid]$AppId,
    [string]$Manifest,
    [string]$ReportDirectory
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$utf8 = New-Object System.Text.UTF8Encoding($false)
$productionAppId = [Guid]'499c4254-1362-4ac0-acb8-a12bd6863402'
if ($AppId -eq $productionAppId) { throw 'Use a test installer with a separate AppId.' }
$Installer = (Resolve-Path -LiteralPath $Installer).ProviderPath
if (!$Manifest) { $Manifest = Join-Path (Split-Path -Parent $Installer) 'manifest.json' }
$package = Get-Content -LiteralPath $Manifest -Raw | ConvertFrom-Json
if ([Guid]$package.app_id -ne $AppId) { throw 'The installer manifest has a different AppId.' }
$installerHash = (Get-FileHash -LiteralPath $Installer -Algorithm SHA256).Hash.ToLowerInvariant()
$asset = @($package.assets | Where-Object { $_.name -eq [System.IO.Path]::GetFileName($Installer) })
if ($asset.Count -ne 1 -or $asset[0].sha256 -ne $installerHash) { throw 'The installer does not match its manifest.' }
$root = [System.IO.Path]::GetFullPath($WorkDirectory)
if (Test-Path -LiteralPath $root) { throw 'Use a new work directory for each installation test.' }
$driveRoot = [System.IO.Path]::GetPathRoot($root)
if ($driveRoot.StartsWith('\\')) { throw 'Use a local NTFS work directory for this installation test.' }
$drive = New-Object System.IO.DriveInfo($driveRoot)
if ($drive.DriveType -ne [System.IO.DriveType]::Fixed -or $drive.DriveFormat -ne 'NTFS') { throw 'Use a local NTFS work directory for this installation test.' }
$reportRoot = if ($ReportDirectory) { [System.IO.Path]::GetFullPath($ReportDirectory) } else { $root }
if ($reportRoot -ne $root -and (Test-Path -LiteralPath $reportRoot)) { throw 'Use a new report directory for each installation test.' }
$uninstallName = '{' + $AppId.ToString().ToUpperInvariant() + '}_is1'
$uninstallSubkey = 'Software\Microsoft\Windows\CurrentVersion\Uninstall\' + $uninstallName
foreach ($view in @([Microsoft.Win32.RegistryView]::Registry32, [Microsoft.Win32.RegistryView]::Registry64)) {
    $registry = [Microsoft.Win32.RegistryKey]::OpenBaseKey([Microsoft.Win32.RegistryHive]::CurrentUser, $view)
    try {
        $existing = $registry.OpenSubKey($uninstallSubkey)
        if ($null -ne $existing) { $existing.Dispose(); throw 'The test AppId already has an installation.' }
    } finally { $registry.Dispose() }
}
[System.IO.Directory]::CreateDirectory($root) | Out-Null
[System.IO.Directory]::CreateDirectory($reportRoot) | Out-Null
$program = Join-Path $root 'program'
$profile = Join-Path $root 'profile'
$data = Join-Path $root 'data'
$otherData = Join-Path $root 'different-data'
$temporary = Join-Path $root 'temp'
$config = Join-Path $profile 'config.yaml'
$desktop = Join-Path $program 'coral-desktop.exe'
$uninstaller = Join-Path $program 'unins000.exe'
$reportPath = Join-Path $reportRoot 'report.json'
$group = 'Coral verification ' + $AppId.ToString('N')
$checks = New-Object System.Collections.Generic.List[object]
$commands = New-Object System.Collections.Generic.List[object]
$report = [ordered]@{
    started = [DateTime]::UtcNow.ToString('o')
    installer = $Installer
    installer_sha256 = $installerHash
    app_id = $AppId.ToString()
    work_directory = $root
    report_directory = $reportRoot
    status = 'running'
    checks = $checks
    commands = $commands
}
$savedEnvironment = @{}
foreach ($name in @('TMP', 'TEMP', 'CORAL_CONFIG', 'CORAL_DATA_DIR', 'CORAL_HOST', 'CORAL_PORT')) {
    $savedEnvironment[$name] = [Environment]::GetEnvironmentVariable($name, 'Process')
}
$owned = $null
$installed = $false

function Save-Report {
    [System.IO.File]::WriteAllText($reportPath, ($report | ConvertTo-Json -Depth 12) + "`n", $utf8)
}

function Assert-True([bool]$Condition, [string]$Message) {
    if (!$Condition) { throw $Message }
}

function Quote-Argument([string]$Value) {
    if ($Value.Contains('"')) { throw 'An argument contains an unsupported quote.' }
    return '"' + $Value + '"'
}

function Start-Command([string]$File, [string[]]$Arguments) {
    $start = New-Object System.Diagnostics.ProcessStartInfo
    $start.FileName = $File
    $start.Arguments = $Arguments -join ' '
    $start.UseShellExecute = $false
    $start.CreateNoWindow = $true
    $start.WorkingDirectory = $root
    $process = New-Object System.Diagnostics.Process
    $process.StartInfo = $start
    if (!$process.Start()) { throw "The process could not start: $File" }
    return $process
}

function Run-Command([string]$File, [string[]]$Arguments, [int]$TimeoutMilliseconds = 60000) {
    $process = Start-Command $File $Arguments
    if (!$process.WaitForExit($TimeoutMilliseconds)) { throw "The process did not exit: $File" }
    $process.WaitForExit()
    $exitCode = $process.ExitCode
    $commands.Add([ordered]@{ file = $File; arguments = $Arguments; exit_code = $exitCode })
    Save-Report
    Assert-True ($null -ne $exitCode -and $exitCode -eq 0) "The process failed with exit code ${exitCode}: $File"
}

function Check([string]$Name, [scriptblock]$Action) {
    & $Action
    $checks.Add([ordered]@{ name = $Name; passed = $true })
    Save-Report
    Write-Output $Name
}

function Assert-UninstallRegistration([bool]$Expected) {
    $found = $false
    foreach ($view in @([Microsoft.Win32.RegistryView]::Registry32, [Microsoft.Win32.RegistryView]::Registry64)) {
        $registry = [Microsoft.Win32.RegistryKey]::OpenBaseKey([Microsoft.Win32.RegistryHive]::CurrentUser, $view)
        try {
            $key = $registry.OpenSubKey($uninstallSubkey)
            if ($null -ne $key) {
                try {
                    $found = $true
                    Assert-True ($Expected) 'Uninstall retained the test registration.'
                    Assert-True (([string]$key.GetValue('InstallLocation')).TrimEnd('\') -eq $program) 'The test registration uses a different installation folder.'
                } finally { $key.Dispose() }
            }
        } finally { $registry.Dispose() }
    }
    Assert-True ($found -eq $Expected) 'The test uninstall registration has an unexpected state.'
}

function Install([string]$DataDirectory, [string]$LogName) {
    Run-Command $Installer @('/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', '/SP-', '/TASKS=""',
        ('/DIR=' + (Quote-Argument $program)), ('/PROFILEDIR=' + (Quote-Argument $profile)),
        ('/DATADIR=' + (Quote-Argument $DataDirectory)), ('/GROUP=' + (Quote-Argument $group)),
        ('/LOG=' + (Quote-Argument (Join-Path $reportRoot $LogName)))) 120000
}

function Start-Desktop {
    $script:owned = Start-Command $desktop @('--profile-dir', (Quote-Argument $profile), '--no-open')
    return $script:owned
}

function Wait-Ready {
    $deadline = [DateTime]::UtcNow.AddSeconds(20)
    while ([DateTime]::UtcNow -lt $deadline) {
        $owned.Refresh()
        Assert-True (!$owned.HasExited) 'The desktop process exited before the server was ready.'
        try {
            $response = Invoke-WebRequest -UseBasicParsing -Uri $url -TimeoutSec 1
            if ($response.StatusCode -eq 200) { return }
        } catch { }
        Start-Sleep -Milliseconds 100
    }
    throw 'The isolated server did not become ready.'
}

function Assert-DesktopStopped {
    Assert-True ($owned.WaitForExit(15000)) 'The desktop process did not exit after --quit.'
    $owned.WaitForExit()
    Assert-True ($owned.ExitCode -eq 0) 'The desktop process returned an error during shutdown.'
    try {
        $client = New-Object System.Net.Sockets.TcpClient
        try { $client.Connect('127.0.0.1', $port); throw 'The server still accepts connections after --quit.' }
        finally { $client.Dispose() }
    } catch [System.Net.Sockets.SocketException] { }
    $script:owned = $null
}

function Quit-Desktop {
    Run-Command $desktop @('--profile-dir', (Quote-Argument $profile), '--quit') 15000
    Assert-DesktopStopped
}

try {
    [System.IO.Directory]::CreateDirectory($temporary) | Out-Null
    [Environment]::SetEnvironmentVariable('TMP', $temporary, 'Process')
    [Environment]::SetEnvironmentVariable('TEMP', $temporary, 'Process')
    foreach ($name in @('CORAL_CONFIG', 'CORAL_DATA_DIR', 'CORAL_HOST', 'CORAL_PORT')) {
        [Environment]::SetEnvironmentVariable($name, $null, 'Process')
    }
    $listener = New-Object System.Net.Sockets.TcpListener([System.Net.IPAddress]::Loopback, 0)
    $listener.Start()
    $port = $listener.LocalEndpoint.Port
    $listener.Stop()
    Assert-True ($port -ne 8300) 'The test must not use the user service port.'
    $url = 'http://127.0.0.1:' + $port + '/'
    $report.port = $port
    [System.IO.Directory]::CreateDirectory($profile) | Out-Null
    $vault = Join-Path $data 'obsdian\default'
    [System.IO.Directory]::CreateDirectory($vault) | Out-Null
    $note = Join-Path $vault 'install-fixture.md'
    $noteContent = "# Installation fixture`n`nKeep this note during an upgrade and uninstall.`n"
    [System.IO.File]::WriteAllText($note, $noteContent, $utf8)
    $fixtureConfig = [ordered]@{ server = @{ host = '127.0.0.1'; port = $port }; data_dir = $data; vaults = @{}; search = @{ results_per_page = 20 } }
    [System.IO.File]::WriteAllText($config, ($fixtureConfig | ConvertTo-Json -Depth 4) + "`n", $utf8)
    $originalConfigHash = (Get-FileHash -LiteralPath $config -Algorithm SHA256).Hash
    Save-Report
    Check 'Silent installation preserves the selected data and configuration' {
        $script:installed = $true
        Install $data 'install.log'
        Assert-True (Test-Path -LiteralPath $desktop -PathType Leaf) 'The desktop launcher was not installed.'
        Assert-True (Test-Path -LiteralPath $uninstaller -PathType Leaf) 'The uninstaller was not installed.'
        Assert-UninstallRegistration $true
        $settings = Get-Content -LiteralPath (Join-Path $profile 'desktop.json') -Raw | ConvertFrom-Json
        Assert-True ([System.IO.Path]::GetFullPath($settings.config) -eq $config) 'The desktop profile uses a different configuration.'
        Assert-True ((Get-FileHash -LiteralPath $config -Algorithm SHA256).Hash -eq $originalConfigHash) 'Installation changed the existing configuration.'
    }
    Check 'A new desktop profile uses the Windows Documents folder without creating notes or starting a server' {
        $documents = [Environment]::GetFolderPath('MyDocuments')
        $defaultData = Join-Path $documents 'Coral'
        $documentsExisted = Test-Path -LiteralPath $documents -PathType Container
        $dataExisted = Test-Path -LiteralPath $defaultData -PathType Container
        $listenersBefore = @([System.Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners() |
            Where-Object { $_.Port -eq 8300 -or $_.Port -eq $port } | ForEach-Object { $_.ToString() } | Sort-Object) -join ';'
        $defaultProfile = Join-Path $root 'default-profile'
        Run-Command $desktop @('--configure', '--profile-dir', (Quote-Argument $defaultProfile)) 15000
        $defaults = Get-Content -LiteralPath (Join-Path $defaultProfile 'config.yaml') -Raw | ConvertFrom-Json
        Assert-True ($defaults.data_dir -eq $defaultData) 'The default data folder does not use Windows Documents.'
        Assert-True ($defaults.server.host -eq '127.0.0.1' -and $defaults.server.port -eq 8300) 'The default server address changed.'
        Assert-True ((Test-Path -LiteralPath $documents -PathType Container) -eq $documentsExisted) 'Configure changed the Windows Documents folder state.'
        Assert-True ((Test-Path -LiteralPath $defaultData -PathType Container) -eq $dataExisted) 'Configure created or removed the real default data folder.'
        $listenersAfter = @([System.Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners() |
            Where-Object { $_.Port -eq 8300 -or $_.Port -eq $port } | ForEach-Object { $_.ToString() } | Sort-Object) -join ';'
        Assert-True ($listenersBefore -eq $listenersAfter) 'Configure changed a Coral listener.'
    }
    Check 'The installed launcher serves the isolated note with --no-open' {
        Start-Desktop | Out-Null
        Wait-Ready
        $vaults = Invoke-RestMethod -Uri ($url + 'api/vaults') -TimeoutSec 5
        [System.IO.File]::WriteAllText((Join-Path $reportRoot 'vaults-response.json'), ($vaults | ConvertTo-Json -Depth 12) + "`n", $utf8)
        try { $documents = Invoke-RestMethod -Uri ($url + 'api/documents?vault=default') -TimeoutSec 5 }
        catch { $documents = [ordered]@{ error = $_.ErrorDetails.Message; message = $_.Exception.Message } }
        [System.IO.File]::WriteAllText((Join-Path $reportRoot 'documents-response.json'), ($documents | ConvertTo-Json -Depth 12) + "`n", $utf8)
        $search = Invoke-RestMethod -Uri ($url + 'api/search?q=Installation%20fixture') -TimeoutSec 5
        [System.IO.File]::WriteAllText((Join-Path $reportRoot 'search-response.json'), ($search | ConvertTo-Json -Depth 12) + "`n", $utf8)
        Assert-True (@($search.results).Count -gt 0) 'The installed server did not read the selected data folder.'
    }
    Check 'Repeated launch keeps the existing service process' {
        $firstId = $owned.Id
        Run-Command $desktop @('--profile-dir', (Quote-Argument $profile), '--no-open') 15000
        $owned.Refresh()
        Assert-True (!$owned.HasExited -and $owned.Id -eq $firstId) 'Repeated launch replaced the running desktop process.'
        Wait-Ready
        $processPath = (Get-CimInstance Win32_Process -Filter "ProcessId = $firstId").ExecutablePath
        Assert-True (![string]::IsNullOrEmpty($processPath)) 'The desktop process path could not be verified.'
        $processes = @(Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -eq $processPath })
        Assert-True ($processes.Count -eq 1) 'Repeated launch created another installed desktop process.'
    }
    Check 'Quit stops the service and returns a successful exit code' { Quit-Desktop }
    $profileHash = (Get-FileHash -LiteralPath (Join-Path $profile 'desktop.json') -Algorithm SHA256).Hash
    Check 'Reinstallation stops the running service and preserves its data and profile' {
        Start-Desktop | Out-Null
        Wait-Ready
        Install $otherData 'upgrade.log'
        Assert-DesktopStopped
        Assert-True ((Get-FileHash -LiteralPath $config -Algorithm SHA256).Hash -eq $originalConfigHash) 'Reinstallation changed the configuration.'
        Assert-True ((Get-FileHash -LiteralPath (Join-Path $profile 'desktop.json') -Algorithm SHA256).Hash -eq $profileHash) 'Reinstallation changed the desktop profile.'
        Assert-True ([System.IO.File]::ReadAllText($note) -eq $noteContent) 'Reinstallation changed the note.'
        Start-Desktop | Out-Null
        Wait-Ready
        Quit-Desktop
    }
    Check 'Quit also works shortly after launch' {
        for ($attempt = 0; $attempt -lt 3; $attempt++) {
            Start-Desktop | Out-Null
            Start-Sleep -Milliseconds 150
            Quit-Desktop
        }
    }
    Check 'Silent uninstall stops the running service and retains its data and profile' {
        Start-Desktop | Out-Null
        Wait-Ready
        Run-Command $uninstaller @('/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', ('/LOG=' + (Quote-Argument (Join-Path $reportRoot 'uninstall.log')))) 120000
        $script:installed = $false
        Assert-DesktopStopped
        Assert-True (!(Test-Path -LiteralPath $desktop)) 'Uninstall retained the desktop executable.'
        Assert-UninstallRegistration $false
        Assert-True ([System.IO.File]::ReadAllText($note) -eq $noteContent) 'Uninstall changed or removed the note.'
        Assert-True ((Get-FileHash -LiteralPath $config -Algorithm SHA256).Hash -eq $originalConfigHash) 'Uninstall changed or removed the configuration.'
        Assert-True ((Get-FileHash -LiteralPath (Join-Path $profile 'desktop.json') -Algorithm SHA256).Hash -eq $profileHash) 'Uninstall changed or removed the desktop profile.'
    }
    $report.status = 'passed'
} catch {
    $report.status = 'failed'
    $report.error = $_.Exception.Message
    throw
} finally {
    if ($null -ne $owned) {
        try { Quit-Desktop } catch { $report.cleanup_error = $_.Exception.Message }
    }
    if ($installed -and (Test-Path -LiteralPath $uninstaller)) {
        try { Run-Command $uninstaller @('/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART') 120000 }
        catch { $report.uninstall_cleanup_error = $_.Exception.Message }
    }
    foreach ($name in $savedEnvironment.Keys) {
        [Environment]::SetEnvironmentVariable($name, $savedEnvironment[$name], 'Process')
    }
    $serviceLog = Join-Path $profile 'coral.log'
    if ($reportRoot -ne $root -and (Test-Path -LiteralPath $serviceLog)) { Copy-Item -LiteralPath $serviceLog -Destination (Join-Path $reportRoot 'coral.log') }
    $report.finished = [DateTime]::UtcNow.ToString('o')
    Save-Report
}
