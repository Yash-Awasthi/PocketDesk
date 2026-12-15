<#
.SYNOPSIS
  Memory soak for the phone app: samples its memory over a desktop session and says whether it climbs.

.DESCRIPTION
  Start a desktop session on the phone first. For a fast run, start the PC daemon with
  RH_GOP_FRAMES=1 so every frame is a keyframe: each keyframe opens a new iroh stream, so a
  per-stream leak that takes 20+ minutes at the normal rate shows within 2-3 minutes.
  Use the iroh route (phone off the PC's Wi-Fi, for example on mobile data) to exercise that path.

  Each sample is the app's TOTAL PSS and Native Heap from dumpsys meminfo, plus the app's own
  stats line from logcat (resolution, codec, fps, route). The verdict compares the slope of the
  second half of the run with -MaxSlopeMb, so the warm-up at the start does not count.

.EXAMPLE
  ./soak.ps1 -Minutes 3 -EverySeconds 10
#>
param(
  [double]$Minutes = 3,
  [int]$EverySeconds = 10,
  [double]$MaxSlopeMb = 2.0,
  [string]$Package = "com.yasha.pocketdesk",
  [string]$Adb = "$env:LOCALAPPDATA\Android\Sdk\platform-tools\adb.exe"
)

if (-not (Test-Path $Adb)) { $Adb = (Get-Command adb -ErrorAction SilentlyContinue).Source }
if (-not $Adb) { Write-Error "adb not found: install platform-tools or pass -Adb"; exit 2 }
$devices = & $Adb devices | Select-Object -Skip 1 | Where-Object { $_ -match "\tdevice$" }
if (-not $devices) { Write-Error "no phone attached: plug it in and allow USB debugging"; exit 2 }

function Get-Sample {
  $mem = & $Adb shell dumpsys meminfo $Package 2>$null
  $total = ($mem | Select-String "TOTAL PSS:\s+(\d+)" | Select-Object -First 1).Matches.Groups[1].Value
  if (-not $total) { $total = ($mem | Select-String "^\s*TOTAL\s+(\d+)" | Select-Object -First 1).Matches.Groups[1].Value }
  $native = ($mem | Select-String "Native Heap:\s+(\d+)" | Select-Object -First 1).Matches.Groups[1].Value
  if (-not $native) { $native = ($mem | Select-String "^\s*Native Heap\s+(\d+)" | Select-Object -First 1).Matches.Groups[1].Value }
  $stats = & $Adb logcat -d -s "PocketDesk.stats:I" 2>$null | Select-String "PocketDesk\.stats" | Select-Object -Last 1 | ForEach-Object { $_.Line }
  [pscustomobject]@{
    Second   = 0
    TotalMb  = if ($total) { [math]::Round([double]$total / 1024, 1) } else { $null }
    NativeMb = if ($native) { [math]::Round([double]$native / 1024, 1) } else { $null }
    Stats    = if ($stats) { ($stats -replace "^.*PocketDesk\.stats:\s*", "") } else { "" }
  }
}

function Get-Slope($points) {
  # Least squares, MB per minute.
  $n = $points.Count
  if ($n -lt 2) { return 0 }
  $mx = ($points | Measure-Object Second -Average).Average
  $my = ($points | Measure-Object TotalMb -Average).Average
  $num = 0; $den = 0
  foreach ($p in $points) { $num += ($p.Second - $mx) * ($p.TotalMb - $my); $den += [math]::Pow($p.Second - $mx, 2) }
  if ($den -eq 0) { return 0 }
  return [math]::Round($num / $den * 60, 2)
}

$samples = @()
$start = Get-Date
$end = $start.AddMinutes($Minutes)
"time    total MB  native MB  app stats"
while ((Get-Date) -lt $end) {
  $s = Get-Sample
  $s.Second = [int]((Get-Date) - $start).TotalSeconds
  if ($null -eq $s.TotalMb) { Write-Warning "$Package is not running"; Start-Sleep -Seconds $EverySeconds; continue }
  $samples += $s
  "{0,5}s  {1,8}  {2,9}  {3}" -f $s.Second, $s.TotalMb, $s.NativeMb, $s.Stats
  Start-Sleep -Seconds $EverySeconds
}

if ($samples.Count -lt 4) { Write-Error "too few samples for a verdict"; exit 2 }
$late = $samples | Select-Object -Last ([math]::Ceiling($samples.Count / 2))
$slope = Get-Slope $late
$growth = [math]::Round($samples[-1].TotalMb - $samples[0].TotalMb, 1)
""
"growth over the run: $growth MB; slope of the second half: $slope MB/min (limit $MaxSlopeMb)"
if ($slope -gt $MaxSlopeMb) { "verdict: CLIMBING - memory keeps growing"; exit 1 }
"verdict: FLAT"
exit 0
