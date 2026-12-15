# Editor and card memory, phase 1: does it depend on WebView2's accessibility support? The release (measure) exe is
# driven three ways: UI Automation with accessibility forced on, UI Automation without forcing it, and real mouse
# clicks (no accessibility at all). Each run: fresh start, read, do one action, read 30 s and 3 min after.
# First: node scripts/devtools/memory-geometry.mjs ; node scripts/devtools/memory-seed.mjs
#   powershell -File scripts/devtools/memory-phase1.ps1 -Exe <exe> [-Runs 5] [-SettleSeconds 150]
# No screenshots; in click mode only single pixel colours inside the app's own window are read, to confirm that the
# action happened. Every click and key is sent only if the app's window is the one under the pointer / in front.
param(
  [Parameter(Mandatory)][string]$Exe,
  [int]$Runs = 5,
  [int]$SettleSeconds = 150,
  [string[]]$Drives = @('uia-forced', 'uia', 'click'),
  [string[]]$Actions = @('idle', 'card', 'editor'),
  [string]$Out = 'devtools-out\memory-phase1.jsonl'
)
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices;
public static class In {
  [StructLayout(LayoutKind.Sequential)] public struct P { public int X, Y; }
  [StructLayout(LayoutKind.Sequential)] public struct R { public int L, T, Ri, B; }
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] static extern void mouse_event(uint f, uint x, uint y, uint d, IntPtr e);
  [DllImport("user32.dll")] static extern void keybd_event(byte vk, byte scan, uint f, IntPtr e);
  [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(P p);
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr h, uint f);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out R r);
  [DllImport("user32.dll")] public static extern uint GetDpiForWindow(IntPtr h);
  [DllImport("user32.dll")] static extern IntPtr GetDC(IntPtr h);
  [DllImport("user32.dll")] static extern int ReleaseDC(IntPtr h, IntPtr dc);
  [DllImport("gdi32.dll")] static extern uint GetPixel(IntPtr dc, int x, int y);
  [DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint f);
  public static bool Ours(IntPtr app, int x, int y) { P p; p.X = x; p.Y = y; return GetAncestor(WindowFromPoint(p), 2) == app; }
  public static bool Click(IntPtr app, int x, int y) {
    if (!Ours(app, x, y)) return false;
    SetCursorPos(x, y); System.Threading.Thread.Sleep(120);
    if (!Ours(app, x, y)) return false;
    mouse_event(2, 0, 0, 0, IntPtr.Zero); System.Threading.Thread.Sleep(40); mouse_event(4, 0, 0, 0, IntPtr.Zero);
    return true;
  }
  public static bool Escape(IntPtr app) {
    if (GetForegroundWindow() != app) return false;
    keybd_event(0x1B, 0, 0, IntPtr.Zero); keybd_event(0x1B, 0, 2, IntPtr.Zero);
    return true;
  }
  // Colours of an 8 x 6 grid of single points inside the window (never an image).
  public static uint[] Sample(IntPtr app) {
    R r; GetWindowRect(app, out r); var c = new uint[48]; IntPtr dc = GetDC(IntPtr.Zero);
    for (int i = 0; i < 48; i++) {
      int x = r.L + (r.Ri - r.L) * (2 * (i % 8) + 1) / 16, y = r.T + (r.B - r.T) * (2 * (i / 8) + 1) / 12;
      c[i] = Ours(app, x, y) ? GetPixel(dc, x, y) : 0xFFFFFFFF;
    }
    ReleaseDC(IntPtr.Zero, dc); return c;
  }
  public static int Changed(uint[] a, uint[] b) {
    int n = 0;
    for (int i = 0; i < a.Length; i++) {
      int d = Math.Abs((int)(a[i] & 255) - (int)(b[i] & 255)) + Math.Abs((int)((a[i] >> 8) & 255) - (int)((b[i] >> 8) & 255)) + Math.Abs((int)((a[i] >> 16) & 255) - (int)((b[i] >> 16) & 255));
      if (d > 24) n++;
    }
    return n;
  }
}
'@
[In]::SetProcessDPIAware() | Out-Null
[In]::SetThreadExecutionState([uint32]'0x80000003') | Out-Null # keep the PC and screen awake; no setting is changed
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes

$exePath = (Resolve-Path -LiteralPath $Exe).Path
$bytes = [System.Text.Encoding]::ASCII.GetString([System.IO.File]::ReadAllBytes($exePath))
if (-not $bytes.Contains('app.desktopglasscalendar.test')) { throw 'refusing: not a test-identifier build' }
$winctl = Join-Path $PSScriptRoot 'winctl.ps1'
$procStats = Join-Path $PSScriptRoot 'proc-stats.ps1'
$geo = Get-Content -Raw devtools-out\memory-geometry.json | ConvertFrom-Json
$day = (Get-Content -Raw devtools-out\memory-probe.json | ConvertFrom-Json).day
$cell = $geo.cells.$day
if (-not $cell) { throw "no cell for $day in the geometry (run both helper scripts in the same month)" }

function Run-Winctl([string[]]$a) { & powershell -NoProfile -ExecutionPolicy Bypass -File $winctl @a | Select-Object -Last 1 | ConvertFrom-Json }
function Read-Stats($appPid) { & powershell -NoProfile -ExecutionPolicy Bypass -File $procStats -RootPid $appPid | Select-Object -Last 1 | ConvertFrom-Json }
function Wait-Change($hwnd, $reference, [bool]$different) {
  $end = (Get-Date).AddSeconds(8)
  do {
    Start-Sleep -Milliseconds 500
    $n = [In]::Changed($reference, [In]::Sample($hwnd))
    if (($different -and $n -ge 3) -or (-not $different -and $n -lt 3)) { return }
  } while ((Get-Date) -lt $end)
  throw "the window did not $(if ($different) { 'change' } else { 'return' }) ($n of 48 points differ)"
}
# CSS point of the widget -> screen pixels.
function Click-At($hwnd, [double]$x, [double]$y) {
  $r = New-Object In+R; [In]::GetWindowRect($hwnd, [ref]$r) | Out-Null
  $scale = [In]::GetDpiForWindow($hwnd) / 96.0
  if (-not [In]::Click($hwnd, [int]($r.L + $x * $scale), [int]($r.T + $y * $scale))) { throw 'the app is covered at the click point; nothing was clicked' }
  Start-Sleep -Milliseconds 700
}
function Park-Pointer($hwnd) {
  $r = New-Object In+R; [In]::GetWindowRect($hwnd, [ref]$r) | Out-Null
  [In]::SetCursorPos($r.L - 60, $r.B + 20) | Out-Null
}
$scope = [System.Windows.Automation.TreeScope]::Descendants
function Find-Control($root, [scriptblock]$match, [string]$what) {
  $buttons = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::Button)
  $end = (Get-Date).AddSeconds(20)
  do {
    foreach ($b in $root.FindAll($scope, $buttons)) { if (& $match $b.Current.Name) { return $b } }
    Start-Sleep -Milliseconds 400
  } while ((Get-Date) -lt $end)
  throw "no control '$what'"
}
function Press($root, [scriptblock]$match, [string]$what) {
  $el = Find-Control $root $match $what
  $pattern = $null
  if ($el.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$pattern)) { $pattern.Invoke() }
  else { $el.GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern).Toggle() }
  Start-Sleep -Milliseconds 700
}

function Measure-Run([string]$drive, [string]$action, [int]$run) {
  if (Get-Process -Name ([IO.Path]::GetFileNameWithoutExtension($exePath)) -ErrorAction SilentlyContinue) { throw 'a copy of the app is already running' }
  if ($drive -eq 'uia-forced') { $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = '--force-renderer-accessibility' }
  else { Remove-Item Env:\WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS -ErrorAction SilentlyContinue }
  $app = $null
  try {
    $app = Start-Process -FilePath $exePath -PassThru
    Start-Sleep -Seconds 8
    $hwnd = [IntPtr][long](Run-Winctl @('-Action', 'find-any', '-ProcId', "$($app.Id)")).hwnd
    # A second launch shows the widget in front (also when it came back as the pill).
    Start-Process -FilePath $exePath | Out-Null
    Start-Sleep -Seconds 4
    $r = New-Object In+R; [In]::GetWindowRect($hwnd, [ref]$r) | Out-Null
    $scale = [In]::GetDpiForWindow($hwnd) / 96.0
    if ([math]::Abs(($r.Ri - $r.L) / $scale - 1200) -gt 2 -or [math]::Abs(($r.B - $r.T) / $scale - 660) -gt 2) { throw 'the widget is not at its default 1200 x 660' }
    $root = $null
    if ($drive -ne 'click') {
      $root = [System.Windows.Automation.AutomationElement]::FromHandle($hwnd)
      Press $root { param($n) $n -eq 'Month' } 'Month'
    }
    else { Click-At $hwnd $geo.month.x $geo.month.y }
    Park-Pointer $hwnd
    Start-Sleep -Seconds 16
    $before = Read-Stats $app.Id
    $closed = [In]::Sample($hwnd)
    if ($action -ne 'idle') {
      if ($drive -eq 'click') {
        if ($action -eq 'card') { Click-At $hwnd ($cell.x + $cell.width / 2) ($cell.y + $geo.chipY) }
        else { Click-At $hwnd $geo.newEvent.x $geo.newEvent.y }
      }
      elseif ($action -eq 'card') { Press $root { param($n) $n -like 'RAM probe,*' } 'RAM probe' }
      else { Press $root { param($n) $n -eq 'New event' } 'New event' }
      Park-Pointer $hwnd
      Wait-Change $hwnd $closed $true
      Start-Sleep -Seconds 4
      if ($drive -eq 'click') { if (-not [In]::Escape($hwnd)) { throw 'the app is not in front; Esc was not sent' } }
      elseif ($action -eq 'card') { Press $root { param($n) $n -eq 'Close' } 'Close' }
      else { Press $root { param($n) $n -eq 'Cancel' } 'Cancel' }
      Wait-Change $hwnd $closed $false
    }
    Start-Sleep -Seconds 30
    $soon = Read-Stats $app.Id
    Start-Sleep -Seconds $SettleSeconds
    $later = Read-Stats $app.Id
    $row = [pscustomobject]@{ drive = $drive; action = $action; run = $run; before = $before.appMB; soon = $soon.appMB; later = $later.appMB; types = $later.types }
    Add-Content -LiteralPath $Out -Value ($row | ConvertTo-Json -Compress -Depth 4)
    $byType = ($later.types.PSObject.Properties | ForEach-Object { '{0} {1}' -f $_.Name, $_.Value }) -join ', '
    Write-Host ('{0,-10} {1,-6} run {2}: before {3,6}  30 s {4,6}  3 min {5,6}   [{6}]' -f $drive, $action, $run, $before.appMB, $soon.appMB, $later.appMB, $byType)
    return $row
  }
  catch {
    Write-Host "$drive $action run $run : RUN FAILED: $($_.Exception.Message)"
  }
  finally {
    if ($app -and -not $app.HasExited) { Stop-Process -Id $app.Id -Force }
    Start-Sleep -Seconds 3
  }
}

function Median($list) { $s = @($list | Sort-Object); $s[[int][math]::Floor(($s.Count - 1) / 2)] }
$results = @()
# Run by run across all combinations, so drift during the night affects every combination alike.
foreach ($run in 1..$Runs) {
  foreach ($drive in $Drives) {
    foreach ($action in $Actions) { $results += @(Measure-Run $drive $action $run | Where-Object { $_ }) }
  }
}
Write-Host "`nSummary, app + WebView2 MB: median (worst)"
foreach ($drive in $Drives) {
  foreach ($action in $Actions) {
    $r = @($results | Where-Object { $_.drive -eq $drive -and $_.action -eq $action })
    if (-not $r.Count) { Write-Host "  $drive $action : no successful run"; continue }
    $line = foreach ($when in 'before', 'soon', 'later') { '{0} {1} ({2})' -f $when, (Median @($r.$when)), (@($r.$when) | Measure-Object -Maximum).Maximum }
    $added = @($r | ForEach-Object { [math]::Round($_.later - $_.before, 1) })
    Write-Host ('  {0,-10} {1,-6} n={2}  {3}   added {4} ({5})' -f $drive, $action, $r.Count, ($line -join '  '), (Median $added), ($added | Measure-Object -Maximum).Maximum)
  }
}
Write-Host 'PHASE 1 FINISHED'
