# Resource use of a process and ALL its descendants (the app plus its msedgewebview2.exe children).
# Prints one JSON object: private working set (MB), handles, CPU seconds, GDI and USER objects of the root.
# Also (BUILD_V1.md 4.15): appMB counts only the app exe itself (never an instance started as a shell helper, told
# apart by its command line) plus its msedgewebview2.exe descendants; every other descendant (shell helpers, programs
# they started) is listed in `others` by process name and MB. Names only: no command lines or paths are printed.
param([Parameter(Mandatory)][int]$RootPid)
Add-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices;
public class G { [DllImport("user32.dll")] public static extern uint GetGuiResources(IntPtr h, uint f); }
'@
$procs = Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId, Name, CommandLine
$pids = New-Object System.Collections.Generic.List[int]; $pids.Add($RootPid)
for ($i = 0; $i -lt $pids.Count; $i++) { foreach ($c in ($procs | Where-Object { $_.ParentProcessId -eq $pids[$i] })) { if (-not $pids.Contains([int]$c.ProcessId)) { $pids.Add([int]$c.ProcessId) } } }
$perf = Get-CimInstance Win32_PerfFormattedData_PerfProc_Process | Where-Object { $pids -contains [int]$_.IDProcess }
$privateBytes = ($perf | Measure-Object -Property WorkingSetPrivate -Sum).Sum
$handles = ($perf | Measure-Object -Property HandleCount -Sum).Sum
$cpu = 0.0; foreach ($p in $pids) { $q = Get-Process -Id $p -ErrorAction SilentlyContinue; if ($q) { $cpu += $q.TotalProcessorTime.TotalSeconds } }
$root = Get-Process -Id $RootPid -ErrorAction SilentlyContinue
$gdi = 0; $user = 0; if ($root) { $gdi = [G]::GetGuiResources($root.Handle, 0); $user = [G]::GetGuiResources($root.Handle, 1) }

# The app alone: the root (unless it is itself a helper) and the msedgewebview2.exe processes below it.
$appBytes = 0.0
$appCommit = 0.0
$types = [ordered]@{}
$others = @()
foreach ($p in $pids) {
  $info = $procs | Where-Object { [int]$_.ProcessId -eq $p } | Select-Object -First 1
  $row = $perf | Where-Object { [int]$_.IDProcess -eq $p } | Select-Object -First 1
  if (-not $info -or -not $row) { continue }
  $isHelper = ($info.CommandLine -match '(^|\s)--shell-helper(\s|$)')
  $isApp = ($p -eq $RootPid -and -not $isHelper) -or ($p -ne $RootPid -and $info.Name -ieq 'msedgewebview2.exe')
  if ($isApp) {
    $appBytes += [double]$row.WorkingSetPrivate
    $appCommit += [double]$row.PrivateBytes
    $type = if ($p -eq $RootPid) { 'app' } elseif ($info.CommandLine -match '--type=([a-z-]+)') { $Matches[1] } else { 'browser' }
    $types[$type] = [math]::Round([double]$types[$type] + [double]$row.WorkingSetPrivate / 1MB, 1)
  }
  else {
    $name = if ($isHelper) { "$($info.Name) (shell helper)" } else { [string]$info.Name }
    $others += [pscustomobject]@{ name = $name; MB = [math]::Round([double]$row.WorkingSetPrivate / 1MB, 1) }
  }
}

[ordered]@{
  procs = $pids.Count
  privateMB = [math]::Round($privateBytes / 1MB, 1)
  handles = [int]$handles
  cpuSeconds = [math]::Round($cpu, 2)
  gdi = [int]$gdi
  user = [int]$user
  appMB = [math]::Round($appBytes / 1MB, 1)
  appCommitMB = [math]::Round($appCommit / 1MB, 1)
  others = $others
  types = $types
} | ConvertTo-Json -Compress -Depth 4
