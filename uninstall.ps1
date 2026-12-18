# Removes PocketDesk installed by install.ps1: every running PocketDesk process, its autostart and the program files.
# Settings, keys and paired phones in %USERPROFILE%\.pocketdesk stay unless -RemoveData is given.
# Bundled Clippy captures and history are always deleted.
#
#   powershell -ExecutionPolicy Bypass -File uninstall.ps1 [-RemoveData]

param(
    [string]$InstallDir = "$env:LOCALAPPDATA\PocketDesk",
    # The admin-only copy the elevated daemon runs from; passed on re-run, since another admin's elevation changes the SID.
    [string]$UserRoot = (Join-Path $env:ProgramFiles ("PocketDesk\" + [Security.Principal.WindowsIdentity]::GetCurrent().User.Value)),
    [switch]$RemoveData,
    # Keep settings and paired phones without asking (the default answer is also keep).
    [switch]$KeepData
)
$ErrorActionPreference = "Stop"

# The console endpoint runs as SYSTEM, so only an elevated uninstall can stop and remove it.
$consoleRoot = Join-Path $env:ProgramData "PocketDesk"
$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltinRole]::Administrator)
if (-not $isAdmin -and ((Test-Path (Join-Path $consoleRoot "bin")) -or (Test-Path $UserRoot))) {
    $elevated = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', "`"$PSCommandPath`"", '-InstallDir', "`"$InstallDir`"", '-UserRoot', "`"$UserRoot`"")
    if ($RemoveData) { $elevated += '-RemoveData' }
    try { Start-Process powershell -Verb RunAs -Wait -ArgumentList $elevated; exit } catch {
        Write-Warning "Not elevated: the console endpoint and $UserRoot stay installed."
    }
}

# Every PocketDesk process, killed as a whole tree so its PowerShell helpers, ffmpeg and terminals go too.
# Matched by name, by the daemon ports, by binaries under the install folders, and by orphaned helpers.
function Stop-PocketDesk {
    $port = 8765
    try {
        $cfg = Get-Content (Join-Path $env:USERPROFILE ".pocketdesk\config.json") -Raw | ConvertFrom-Json
        if ($cfg.port) { $port = [int]$cfg.port }
    } catch {}
    $roots = @($InstallDir, $UserRoot, (Join-Path $consoleRoot "bin")) | ForEach-Object { $_.TrimEnd('\') + '\' }
    $helpers = Join-Path $env:USERPROFILE ".pocketdesk\helpers\"
    $ids = @(Get-Process PocketDesk, PocketDeskLauncher, PocketDeskConsole -ErrorAction SilentlyContinue | ForEach-Object { $_.Id })
    $ids += @(Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | Where-Object { $_.LocalPort -in $port, 8766 } | ForEach-Object { $_.OwningProcess })
    $ids += @(Get-CimInstance Win32_Process | Where-Object {
        $exe = "$($_.ExecutablePath)"; $cmd = "$($_.CommandLine)"
        ($roots | Where-Object { $exe.StartsWith($_, [StringComparison]::OrdinalIgnoreCase) }) -or
            $cmd.IndexOf($helpers, [StringComparison]::OrdinalIgnoreCase) -ge 0
    } | ForEach-Object { $_.ProcessId })
    $self = @($PID, (Get-CimInstance Win32_Process -Filter "ProcessId=$PID").ParentProcessId)
    foreach ($id in $ids | Sort-Object -Unique | Where-Object { $_ -and $self -notcontains $_ }) {
        taskkill /T /F /PID $id 2>$null | Out-Null
    }
}

# An elevated daemon ignores an unelevated taskkill, so it is asked to stop over its loopback CLI port first.
try {
    $tok = (Get-Content (Join-Path $env:USERPROFILE ".pocketdesk\config.json") -Raw | ConvertFrom-Json).token
    Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:4679/shutdown" -Headers @{ Authorization = "Bearer $tok" } -TimeoutSec 3 | Out-Null
    Start-Sleep -Seconds 2
} catch {}
foreach ($task in "PocketDesk", "PocketDeskConsole") { try { schtasks /End /TN $task 2>$null | Out-Null } catch {} }
# Clippy is bundled: stop and unregister its internal task with the rest of PocketDesk.
try { schtasks /End /TN "Clippy" 2>$null | Out-Null } catch {}
Get-Process clippy -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
Stop-PocketDesk
Start-Sleep -Milliseconds 500
Stop-PocketDesk

Remove-NetFirewallRule -DisplayName "PocketDesk (daemon)" -ErrorAction SilentlyContinue
Remove-ItemProperty -Path "HKCU:\Software\Microsoft\Windows\CurrentVersion\Run" -Name "PocketDesk" -ErrorAction SilentlyContinue
foreach ($dir in @([Environment]::GetFolderPath("Programs"), [Environment]::GetFolderPath("Desktop"))) {
    Remove-Item (Join-Path $dir "PocketDesk.lnk") -ErrorAction SilentlyContinue
}
Remove-Item "HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\PocketDesk" -Recurse -ErrorAction SilentlyContinue

foreach ($task in "PocketDesk", "PocketDeskConsole", "Clippy") {
    try { Unregister-ScheduledTask -TaskName $task -Confirm:$false -ErrorAction SilentlyContinue } catch {}
    try { schtasks /Delete /F /TN $task 2>$null | Out-Null } catch {}
}
Get-Process clippy -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
# The protected bin holds no secrets; the console token dir is kept unless the user says otherwise (below).
$consoleBin = Join-Path $consoleRoot "bin"
if (Test-Path $consoleBin) { Remove-Item -Recurse -Force $consoleBin -ErrorAction SilentlyContinue }
# The machine policy belongs to the program, not to the user's data: a removed install must not leave
# a policy behind that the next install silently inherits.
Remove-Item (Join-Path $consoleRoot "policy.json") -Force -ErrorAction SilentlyContinue

$binDir = Join-Path $InstallDir "bin"
$userPath = [Environment]::GetEnvironmentVariable("Path", "User")
if ($userPath -and (($userPath -split ';') -contains $binDir)) {
    [Environment]::SetEnvironmentVariable("Path", (($userPath -split ';') | Where-Object { $_ -and $_ -ne $binDir }) -join ';', "User")
}
if (Test-Path $InstallDir) { Remove-Item -Recurse -Force $InstallDir }
if (Test-Path $UserRoot) { Remove-Item -Recurse -Force $UserRoot -ErrorAction SilentlyContinue }
$pfRoot = Split-Path $UserRoot
if ((Test-Path $pfRoot) -and -not (Get-ChildItem $pfRoot -Force)) { Remove-Item $pfRoot -Force -ErrorAction SilentlyContinue }
# Clippy captures and history belong to the bundled app, not to user settings: always remove them,
# while the rest of .pocketdesk stays unless the user confirms data removal below.
foreach ($clippyData in @(
    (Join-Path $env:ProgramData "PocketDesk\clippy"),
    (Join-Path $env:USERPROFILE ".pocketdesk\clippy"),
    (Join-Path $env:ProgramData "PocketDesk\console\clippy"),
    (Join-Path $env:LOCALAPPDATA "PocketDesk\clippy")
)) {
    if (Test-Path $clippyData) { Remove-Item -Recurse -Force $clippyData -ErrorAction SilentlyContinue }
}

# Settings, paired phones and console access go only on confirmation: -RemoveData says so up front,
# -KeepData says no, and otherwise the person uninstalling is asked once here.
$removeData = [bool]$RemoveData
if (-not $removeData -and -not $KeepData) {
    $answer = ""
    try { $answer = Read-Host "Also delete settings and paired phones in $env:USERPROFILE\.pocketdesk? [y/N]" } catch { }
    $removeData = $answer -match '^(y|yes)$'
}
if ($removeData) {
    $data = Join-Path $env:USERPROFILE ".pocketdesk"
    if (Test-Path $data) { Remove-Item -Recurse -Force $data }
    if (Test-Path $consoleRoot) { Remove-Item -Recurse -Force $consoleRoot -ErrorAction SilentlyContinue }
    Write-Host "PocketDesk and its settings are removed."
} else {
    Write-Host "PocketDesk is removed. Settings and paired phones are kept in $env:USERPROFILE\.pocketdesk."
}
