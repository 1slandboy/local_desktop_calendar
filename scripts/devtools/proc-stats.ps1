# Resource use of a process and ALL its descendants (the app plus its msedgewebview2.exe children).
# Prints one JSON object: private working set (MB), handles, CPU seconds, GDI and USER objects of the root.
param([Parameter(Mandatory)][int]$RootPid)
Add-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices;
public class G { [DllImport("user32.dll")] public static extern uint GetGuiResources(IntPtr h, uint f); }
'@
$procs = Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId
$pids = New-Object System.Collections.Generic.List[int]; $pids.Add($RootPid)
for ($i = 0; $i -lt $pids.Count; $i++) { foreach ($c in ($procs | Where-Object { $_.ParentProcessId -eq $pids[$i] })) { if (-not $pids.Contains([int]$c.ProcessId)) { $pids.Add([int]$c.ProcessId) } } }
$perf = Get-CimInstance Win32_PerfFormattedData_PerfProc_Process | Where-Object { $pids -contains [int]$_.IDProcess }
$privateBytes = ($perf | Measure-Object -Property WorkingSetPrivate -Sum).Sum
$handles = ($perf | Measure-Object -Property HandleCount -Sum).Sum
$cpu = 0.0; foreach ($p in $pids) { $q = Get-Process -Id $p -ErrorAction SilentlyContinue; if ($q) { $cpu += $q.TotalProcessorTime.TotalSeconds } }
$root = Get-Process -Id $RootPid -ErrorAction SilentlyContinue
$gdi = 0; $user = 0; if ($root) { $gdi = [G]::GetGuiResources($root.Handle, 0); $user = [G]::GetGuiResources($root.Handle, 1) }
@{ procs = $pids.Count; privateMB = [math]::Round($privateBytes / 1MB, 1); handles = [int]$handles; cpuSeconds = [math]::Round($cpu, 2); gdi = [int]$gdi; user = [int]$user } | ConvertTo-Json -Compress
