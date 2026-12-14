# RAM of the release (measure) exe around the file dialog, opening a file and "Show in folder" (BUILD_V1.md 4.15).
# Each run: fresh start, read (before), do the action once, read 30 s and 3 min after. The app is driven through
# Windows UI Automation. Run helper-ram-seed.mjs first, then close every copy of the test builds.
#   powershell -File scripts/devtools/helper-ram.ps1 -Exe <exe> -Label step6 [-Runs 5] [-Actions dialog,open,show]
#
# Privacy: in the file dialog only two controls are looked up, by their fixed ids (the file-name box and Open); nothing
# else there is listed, read, logged or captured, and no screenshot is taken. Opened windows are left alone (they may be
# the user's own program); close them by hand afterwards.
param(
  [Parameter(Mandatory)][string]$Exe,
  [Parameter(Mandatory)][string]$Label,
  [int]$Runs = 5,
  [int]$SettleSeconds = 150,
  [string[]]$Actions = @('dialog', 'open', 'show')
)
$ErrorActionPreference = 'Stop'
# The page's accessibility tree is what gets driven; WebView2 builds it on request. The same for every build measured.
$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = '--force-renderer-accessibility'
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
Add-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices;
public static class Dlg {
  [DllImport("user32.dll")] static extern IntPtr GetDlgItem(IntPtr dialog, int id);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr FindWindowEx(IntPtr parent, IntPtr after, string cls, string name);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr SendMessage(IntPtr h, uint msg, IntPtr w, string l);
  [DllImport("user32.dll")] static extern bool PostMessage(IntPtr h, uint msg, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr h);
  // 1148: the file-name box (ComboBoxEx > ComboBox > Edit). 1: Open (IDOK).
  public static bool Choose(IntPtr dialog, string path) {
    IntPtr box = GetDlgItem(dialog, 1148);
    if (box == IntPtr.Zero) return false;
    IntPtr combo = FindWindowEx(box, IntPtr.Zero, "ComboBox", null);
    IntPtr edit = FindWindowEx(combo == IntPtr.Zero ? box : combo, IntPtr.Zero, "Edit", null);
    if (edit == IntPtr.Zero) return false;
    SendMessage(edit, 0x000C /* WM_SETTEXT */, IntPtr.Zero, path);
    PostMessage(dialog, 0x0111 /* WM_COMMAND */, (IntPtr)1, IntPtr.Zero);
    return true;
  }
}
'@

Add-Type -TypeDefinition 'public static class Awake { [System.Runtime.InteropServices.DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint f); }'
[Awake]::SetThreadExecutionState([uint32]'0x80000003') | Out-Null # continuous | system | display
$exePath = (Resolve-Path -LiteralPath $Exe).Path
# Only a build with a test identifier: never the real data folder.
$bytes = [System.Text.Encoding]::ASCII.GetString([System.IO.File]::ReadAllBytes($exePath))
if (-not $bytes.Contains('app.desktopglasscalendar.test')) { throw 'refusing: not a test-identifier build' }
$winctl = Join-Path $PSScriptRoot 'winctl.ps1'
$procStats = Join-Path $PSScriptRoot 'proc-stats.ps1'
$files = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..\..\devtools-out\ram-files')).Path
$pictures = Join-Path $files 'pictures'
if (-not (Test-Path -LiteralPath $pictures)) {
  New-Item -ItemType Directory -Force $pictures | Out-Null
  Add-Type -AssemblyName System.Drawing
  foreach ($i in 1..24) {
    $b = New-Object System.Drawing.Bitmap 1200, 800
    $g = [System.Drawing.Graphics]::FromImage($b)
    $g.Clear([System.Drawing.Color]::FromArgb(255, ($i * 37) % 256, ($i * 83) % 256, ($i * 151) % 256))
    $g.Dispose(); $b.Save((Join-Path $pictures "sample-$i.png"), [System.Drawing.Imaging.ImageFormat]::Png); $b.Dispose()
  }
}

$scope = [System.Windows.Automation.TreeScope]::Descendants
function Find-One($root, $property, $value, [int]$seconds = 20) {
  $cond = New-Object System.Windows.Automation.PropertyCondition($property, $value)
  $end = (Get-Date).AddSeconds($seconds)
  do {
    $found = $root.FindFirst($scope, $cond)
    if ($found) { return $found }
    Start-Sleep -Milliseconds 300
  } while ((Get-Date) -lt $end)
  return $null
}
# A control of the app's own page, by its accessible name (the page holds only fictional probe data).
function Press-Button($root, [string]$name) {
  $el = Find-One $root ([System.Windows.Automation.AutomationElement]::NameProperty) $name
  if (-not $el) {
    $n = $root.FindAll($scope, [System.Windows.Automation.Condition]::TrueCondition).Count
    $r = $root.Current.BoundingRectangle
    throw "no control '$name' in the app ($n controls, window $($r.Width) x $($r.Height))"
  }
  # A button with a pressed state (the view switch) offers Toggle instead of Invoke.
  $pattern = $null
  if ($el.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$pattern)) { $pattern.Invoke() }
  else { $el.GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern).Toggle() }
  Start-Sleep -Milliseconds 700
}
function Press-Chip($root) {
  # The chip's name starts with the event's title; its exact ending depends on the view.
  $buttons = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::Button)
  $end = (Get-Date).AddSeconds(20)
  do {
    foreach ($b in $root.FindAll($scope, $buttons)) {
      if ($b.Current.Name -like 'RAM probe,*') {
        $b.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
        Start-Sleep -Milliseconds 1200
        return
      }
    }
    Start-Sleep -Milliseconds 400
  } while ((Get-Date) -lt $end)
  throw 'the RAM probe event is not shown (run helper-ram-seed.mjs today, with the Month view)'
}
function Use-Dialog($appPid) {
  $found = (& powershell -NoProfile -ExecutionPolicy Bypass -File $winctl -Action wait-window -Title 'Attach files' | Select-Object -Last 1 | ConvertFrom-Json)
  if (-not $found.hwnd) { throw 'the file dialog did not appear' }
  Start-Sleep -Seconds 2
  # Plain window messages to two controls, addressed by their fixed ids. Nothing else in the dialog is searched,
  # listed or read. The first value navigates into the fictional picture folder, the second picks a file there.
  $dialog = [IntPtr][long]$found.hwnd
  foreach ($target in @($pictures, (Join-Path $pictures 'sample-1.png'))) {
    if (-not [Dlg]::Choose($dialog, $target)) { throw 'the dialog has no file-name box' }
    Start-Sleep -Seconds 4 # thumbnails of the picture folder
    if ($target -eq $pictures) { Show-Reading 'dialog open' (Read-Stats $appPid) }
  }
  if ([Dlg]::IsWindow($dialog)) { throw 'the dialog did not close after the file was chosen' }
}
function Read-Stats($appPid) {
  & powershell -NoProfile -ExecutionPolicy Bypass -File $procStats -RootPid $appPid | Select-Object -Last 1 | ConvertFrom-Json
}
# Programs started by the action whose starting process is already gone (the helper): no longer the app's children, so
# listed here. Names and memory only.
function Show-Opened([datetime]$since) {
  $all = Get-CimInstance Win32_Process
  $alive = @{}; foreach ($p in $all) { $alive[[int]$p.ProcessId] = $true }
  $new = $all | Where-Object { $_.CreationDate -gt $since -and -not $alive[[int]$_.ParentProcessId] }
  $list = foreach ($p in $new) {
    $perf = Get-CimInstance Win32_PerfFormattedData_PerfProc_Process -Filter "IDProcess=$($p.ProcessId)"
    if ($perf) { '{0} {1}' -f $p.Name, [math]::Round($perf.WorkingSetPrivate / 1MB, 1) }
  }
  Write-Host "  opened, no longer the app's children: $($list -join ', ')"
}
function Show-Reading([string]$what, $s) {
  $others = ($s.others | ForEach-Object { '{0} {1}' -f $_.name, $_.MB }) -join ', '
  Write-Host ('  {0,-12} all {1,6} MB   app+WebView2 {2,6} MB   app GDI {3,3}   others: {4}' -f $what, $s.privateMB, $s.appMB, $s.gdi, $others)
}

$results = @()
foreach ($action in $Actions) {
  foreach ($run in 1..$Runs) {
    if (Get-Process -Name ([IO.Path]::GetFileNameWithoutExtension($exePath)) -ErrorAction SilentlyContinue) {
      throw 'a copy of the app is already running; close it first'
    }
    $app = $null
    try {
      $app = Start-Process -FilePath $exePath -PassThru
      Start-Sleep -Seconds 8
      $found = (& powershell -NoProfile -ExecutionPolicy Bypass -File $winctl -Action find-any -ProcId $app.Id | Select-Object -Last 1 | ConvertFrom-Json)
      # The app may come back as the pill (its saved state): a second launch opens the widget (single instance).
      $status = (& powershell -NoProfile -ExecutionPolicy Bypass -File $winctl -Action status -Hwnd $found.hwnd | Select-Object -Last 1 | ConvertFrom-Json)
      if (-not $status.visible -or $status.rect[2] -lt 900) {
        Start-Process -FilePath $exePath | Out-Null
        Start-Sleep -Seconds 3
      }
      $root = [System.Windows.Automation.AutomationElement]::FromHandle([IntPtr][long]$found.hwnd)
      # Ask for the page's tree once before the first reading, so its cost is in "before" too.
      Find-One $root ([System.Windows.Automation.AutomationElement]::NameProperty) 'New event' | Out-Null
      Press-Button $root 'Month'
      Press-Button $root 'Today'
      Start-Sleep -Seconds 16
      $before = Read-Stats $app.Id
      Write-Host "$Label  $action  run $run"
      Show-Reading 'before' $before
      $notepadBefore = @(Get-Process Notepad -ErrorAction SilentlyContinue).Count
      $actionStart = Get-Date
      if ($action -eq 'dialog') {
        Press-Button $root 'New event'
        Press-Button $root 'Attach files'
        Use-Dialog $app.Id
        Press-Button $root 'Cancel'
        Press-Button $root 'Discard'
      }
      elseif ($action -eq 'editor') {
        # Control for 'dialog': the editor alone, opened and closed.
        Press-Button $root 'New event'
        Start-Sleep -Seconds 8
        Press-Button $root 'Cancel'
      }
      elseif ($action -eq 'card') {
        # Control for 'open' and 'show': the summary card alone.
        Press-Chip $root
        Start-Sleep -Seconds 3
        Press-Button $root 'Close'
      }
      else {
        Press-Chip $root
        if ($action -eq 'open') { Press-Button $root 'Open probe.txt' } else { Press-Button $root 'Show in folder: probe.xlsm' }
        Start-Sleep -Seconds 3
        Press-Button $root 'Close'
      }
      Start-Sleep -Seconds 30
      $soon = Read-Stats $app.Id
      Show-Reading '30 s after' $soon
      Show-Opened $actionStart
      Start-Sleep -Seconds $SettleSeconds
      $later = Read-Stats $app.Id
      Show-Reading '3 min after' $later
      $results += [pscustomobject]@{ action = $action; before = $before; soon = $soon; later = $later }
    }
    catch {
      Write-Host "  RUN FAILED: $($_.Exception.Message)"
    }
    finally {
      if ($app -and -not $app.HasExited) { Stop-Process -Id $app.Id -Force }
      # Notepad is closed only when none was open before this run's action, so it is the one this run opened.
      if ($actionStart -and $notepadBefore -eq 0) {
        Get-Process Notepad -ErrorAction SilentlyContinue | Where-Object { $_.StartTime -gt $actionStart } |
          Stop-Process -Force -ErrorAction SilentlyContinue
      }
      $actionStart = $null
      Start-Sleep -Seconds 3
    }
  }
}

function Median($list) { $s = @($list | Sort-Object); $s[[int][math]::Floor(($s.Count - 1) / 2)] }
Write-Host "`n$Label  summary, MB: median (worst) of $Runs runs"
foreach ($action in $Actions) {
  $r = @($results | Where-Object { $_.action -eq $action })
  Write-Host "  $action : $($r.Count) of $Runs runs succeeded"
  if ($r.Count -eq 0) { continue }
  foreach ($field in 'appMB', 'privateMB') {
    $line = foreach ($when in 'before', 'soon', 'later') {
      $v = @($r | ForEach-Object { $_.$when.$field })
      '{0} {1} ({2})' -f $when, (Median $v), ($v | Measure-Object -Maximum).Maximum
    }
    $added = @($r | ForEach-Object { [math]::Round($_.later.$field - $_.before.$field, 1) })
    $method = if ($field -eq 'appMB') { 'app+WebView2' } else { 'all children' }
    Write-Host ('  {0,-7} {1,-13} {2}   added after 3 min {3} ({4})' -f $action, $method, ($line -join '  '), (Median $added), ($added | Measure-Object -Maximum).Maximum)
  }
}
