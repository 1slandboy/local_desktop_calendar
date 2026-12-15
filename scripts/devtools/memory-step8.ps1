# Step 8 Tasks note memory, on the release (measure) exe, driven only by real mouse clicks and real key events (no
# accessibility). Adapted from memory-step7.ps1. Each run: set the stored note, fresh start, read, do one action, read 30 s
# and 3 min after. Actions:
#   idle         control, nothing done (the idle RAM of the release exe)
#   note-empty   click into the empty editor, wait, click elsewhere on the widget (blur)
#   note-typed   click into the editor, type ~1,500 made-up characters with Ctrl+B and Ctrl+Shift+L, wait 2 s, blur
#   note-big     the stored note is ~50 KB of made-up paragraphs and bullets before launch; just open and leave it
#   note-big-pill the ~50 KB note as in note-big, click into the editor (no typing), press Hide, read in the pill, reopen
#   note-pill    type as note-typed, press Hide, read in the pill 30 s / 3 min after, then click the pill to reopen
# First: node scripts/devtools/memory-geometry-step8.mjs   (and `pnpm build:measure`, `pnpm build:testdev`)
#   powershell -File scripts/devtools/memory-step8.ps1 -Exe <exe> [-Runs 5] [-SettleSeconds 150]
# The stored note is set before every launch (and read back after it) by memory-note-step8.mjs in the `.test.dev` data
# folder only. No screenshots; only single pixel colours inside the app's own window are read, to confirm that an action
# happened. Every click is sent only if the app's window is the one under the pointer; keys only if it is the foreground.
param(
  [Parameter(Mandatory)][string]$Exe,
  [int]$Runs = 5,
  [int]$SettleSeconds = 150,
  [string[]]$Actions = @('idle', 'note-empty', 'note-typed', 'note-big', 'note-big-pill', 'note-empty-pill', 'note-pill'),
  [string]$Out = 'devtools-out\memory-step8.jsonl'
)
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices;
public static class In {
  [StructLayout(LayoutKind.Sequential)] public struct P { public int X, Y; }
  [StructLayout(LayoutKind.Sequential)] public struct R { public int L, T, Ri, B; }
  [StructLayout(LayoutKind.Sequential)] struct KI { public ushort vk; public ushort scan; public uint flags; public uint time; public IntPtr extra; }
  [StructLayout(LayoutKind.Sequential)] struct MI { public int dx; public int dy; public uint data; public uint flags; public uint time; public IntPtr extra; }
  [StructLayout(LayoutKind.Explicit)] struct IU { [FieldOffset(0)] public MI mi; [FieldOffset(0)] public KI ki; }
  [StructLayout(LayoutKind.Sequential)] struct INPUT { public uint type; public IU u; }
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] static extern void mouse_event(uint f, uint x, uint y, uint d, IntPtr e);
  [DllImport("user32.dll")] static extern void keybd_event(byte vk, byte scan, uint f, IntPtr e);
  [DllImport("user32.dll")] static extern uint MapVirtualKey(uint code, uint type);
  [DllImport("user32.dll", SetLastError = true)] static extern uint SendInput(uint n, INPUT[] inputs, int size);
  [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(P p);
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr h, uint f);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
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
  // Real key events, sent only while the app's window is the foreground window. Text goes in as Unicode key events
  // (independent of the keyboard layout or IME), Enter and the shortcuts as virtual keys with their scan codes.
  public static bool Type(IntPtr app, string text, int delayMs) {
    foreach (char c in text) {
      if (GetForegroundWindow() != app) return false;
      var a = new INPUT[2];
      a[0].type = 1; a[0].u.ki.scan = c; a[0].u.ki.flags = 4;
      a[1].type = 1; a[1].u.ki.scan = c; a[1].u.ki.flags = 4 | 2;
      if (SendInput(2, a, Marshal.SizeOf(typeof(INPUT))) != 2) return false;
      System.Threading.Thread.Sleep(delayMs);
    }
    return true;
  }
  static void Key(byte vk, bool up) { keybd_event(vk, (byte)MapVirtualKey(vk, 0), up ? 2u : 0u, IntPtr.Zero); }
  public static bool Chord(IntPtr app, bool shift, byte vk) {
    if (GetForegroundWindow() != app) return false;
    Key(0x11, false); if (shift) Key(0x10, false);
    System.Threading.Thread.Sleep(30); Key(vk, false); System.Threading.Thread.Sleep(30); Key(vk, true);
    if (shift) Key(0x10, true); Key(0x11, true);
    System.Threading.Thread.Sleep(80);
    return true;
  }
  public static bool Enter(IntPtr app) {
    if (GetForegroundWindow() != app) return false;
    Key(0x0D, false); System.Threading.Thread.Sleep(30); Key(0x0D, true); System.Threading.Thread.Sleep(60);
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

$exePath = (Resolve-Path -LiteralPath $Exe).Path
$bytes = [System.Text.Encoding]::ASCII.GetString([System.IO.File]::ReadAllBytes($exePath))
if (-not $bytes.Contains('app.desktopglasscalendar.test')) { throw 'refusing: not a test-identifier build' }
$winctl = Join-Path $PSScriptRoot 'winctl.ps1'
$procStats = Join-Path $PSScriptRoot 'proc-stats.ps1'
$noteScript = Join-Path $PSScriptRoot 'memory-note-step8.mjs'
$geo = Get-Content -Raw devtools-out\memory-geometry-step8.json | ConvertFrom-Json

function Run-Winctl([string[]]$a) { & powershell -NoProfile -ExecutionPolicy Bypass -File $winctl @a | Select-Object -Last 1 | ConvertFrom-Json }
function Read-Stats($appPid) { & powershell -NoProfile -ExecutionPolicy Bypass -File $procStats -RootPid $appPid | Select-Object -Last 1 | ConvertFrom-Json }
function Note-Tool([string]$mode) {
  $o = & node $noteScript $mode | Select-Object -Last 1
  if ($LASTEXITCODE -ne 0) { throw "memory-note-step8.mjs $mode failed" }
  $j = $o | ConvertFrom-Json
  if ($j.folder -notlike '*\app.desktopglasscalendar.test.dev') { throw "wrong data folder: $($j.folder)" }
  return $j
}
function Wait-Change($hwnd, $reference, [bool]$different) {
  $end = (Get-Date).AddSeconds(8)
  do {
    Start-Sleep -Milliseconds 500
    $n = [In]::Changed($reference, [In]::Sample($hwnd))
    if (($different -and $n -ge 2) -or (-not $different -and $n -lt 3)) { return }
  } while ((Get-Date) -lt $end)
  throw "the window did not $(if ($different) { 'change' } else { 'return' }) ($n of 48 points differ)"
}
# The window's size in CSS px (from its rectangle and DPI; no pixels read).
function Css-Size($hwnd) {
  $r = New-Object In+R; [In]::GetWindowRect($hwnd, [ref]$r) | Out-Null
  $scale = [In]::GetDpiForWindow($hwnd) / 96.0
  # Parenthesised: the comma binds tighter than "/" in PowerShell.
  return @((($r.Ri - $r.L) / $scale), (($r.B - $r.T) / $scale))
}
function Wait-Size($hwnd, [double]$w, [double]$h, [int]$seconds) {
  $end = (Get-Date).AddSeconds($seconds)
  do {
    $s = Css-Size $hwnd
    if ([math]::Abs($s[0] - $w) -le 3 -and [math]::Abs($s[1] - $h) -le 3) { return $true }
    Start-Sleep -Milliseconds 300
  } while ((Get-Date) -lt $end)
  return $false
}
# CSS point of the window -> screen pixels.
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

# Made-up text, about 1,500 characters in all.
$headline = 'Weekend plan'
$para1 = 'Water the plants on the balcony, wipe the shelves and sort the jars in the pantry. The blue notebook is on the second shelf, next to the lamp. Ask the neighbour about the ladder and return the two books to the little library by the park. Write the shopping list before the shop closes at six.'
$bullets = @('Oat milk, two lemons and a bag of rice', 'Batteries for the clock in the hallway', 'Stamps, an envelope and a pencil', 'Light bulb for the desk lamp')
$para2 = 'Saturday: a slow morning, then the market for vegetables and bread. Cook a large pot of soup and freeze half of it. In the afternoon, tidy the desk, charge the old camera and look through the folder of holiday photos from the lake. Remember to label the box with the winter scarves and put it on top of the wardrobe.'
$para3 = 'Sunday: a long walk along the river if the weather is dry, otherwise bake the apple cake from the recipe card. Call grandma in the evening and plan the next visit. Finish by writing three lines about the week, then close the notebook and turn off the lamp.'
function Type-Note($hwnd) {
  function T([string]$s) { if (-not [In]::Type($hwnd, $s, 5)) { throw 'the app is not the foreground window; nothing was typed' } }
  function E { if (-not [In]::Enter($hwnd)) { throw 'the app is not the foreground window; nothing was typed' } }
  if (-not [In]::Chord($hwnd, $false, 0x42)) {
    $fg = [In]::GetForegroundWindow(); $fgName = ''; $fgProc = Get-Process | Where-Object { $_.MainWindowHandle -eq $fg } | Select-Object -First 1
    if ($fgProc) { $fgName = $fgProc.ProcessName }
    throw ('not foreground: foreground window {0} ({1}), the app is {2}' -f $fg, $fgName, $hwnd)
  }   # Ctrl+B on
  T $headline
  if (-not [In]::Chord($hwnd, $false, 0x42)) { throw 'not foreground' }   # Ctrl+B off
  E; T $para1; E
  if (-not [In]::Chord($hwnd, $true, 0x4C)) { throw 'not foreground' }    # Ctrl+Shift+L: bullets
  for ($i = 0; $i -lt $bullets.Count; $i++) { T $bullets[$i]; if ($i -lt $bullets.Count - 1) { E } }
  E; E                                                                    # a second Enter leaves the list
  T $para2; E; T $para3
}

function Measure-Run([string]$action, [int]$run) {
  if (Get-Process -Name ([IO.Path]::GetFileNameWithoutExtension($exePath)) -ErrorAction SilentlyContinue) { throw 'a copy of the app is already running' }
  Remove-Item Env:\WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS -ErrorAction SilentlyContinue
  $app = $null
  try {
    $seed = Note-Tool $(if ($action -in 'note-big', 'note-big-pill') { 'big' } else { 'empty' })
    Start-Sleep -Seconds 3
    if (Get-Process -Name ([IO.Path]::GetFileNameWithoutExtension($exePath)) -ErrorAction SilentlyContinue) { throw 'a copy of the app is still running after the note was set' }
    $app = Start-Process -FilePath $exePath -PassThru
    Start-Sleep -Seconds 8
    $hwnd = [IntPtr][long](Run-Winctl @('-Action', 'find-any', '-ProcId', "$($app.Id)")).hwnd
    # A second launch shows the widget in front (also when it came back as the pill).
    Start-Process -FilePath $exePath | Out-Null
    Start-Sleep -Seconds 4
    $s = Css-Size $hwnd
    if ([math]::Abs($s[0] - 1200) -gt 2 -or [math]::Abs($s[1] - 660) -gt 2) { throw 'the widget is not at its default 1200 x 660' }
    Click-At $hwnd $geo.month.x $geo.month.y
    Park-Pointer $hwnd
    Start-Sleep -Seconds 16
    $before = Read-Stats $app.Id
    $info = [ordered]@{ seedBytes = $seed.bytes }
    $typed = $action -in 'note-typed', 'note-pill'
    if ($action -in 'note-empty', 'note-typed', 'note-pill', 'note-big-pill', 'note-empty-pill') {
      $quiet = [In]::Sample($hwnd)
      Click-At $hwnd $geo.editor.x $geo.editor.y
      Park-Pointer $hwnd
      Start-Sleep -Seconds 2
      $info.focusPx = [In]::Changed($quiet, [In]::Sample($hwnd))   # information only: how many sampled points changed
      if ($typed) {
        # The pointer stays parked outside the window while typing; the caret is already in the editor.
        # A hidden window of another program can hold the foreground after the click: ask for our own window (the
        # per-key foreground check below still refuses to type anywhere else).
        if ([In]::GetForegroundWindow() -ne $hwnd) { [In]::SetForegroundWindow($hwnd) | Out-Null; Start-Sleep -Milliseconds 600 }
        Type-Note $hwnd
        Start-Sleep -Seconds 2   # the 500 ms autosave pause, with margin
      }
      else { Start-Sleep -Seconds 4 }
      if ($action -in 'note-pill', 'note-big-pill', 'note-empty-pill') {
        Click-At $hwnd $geo.hide.x $geo.hide.y
        Park-Pointer $hwnd
        if (-not (Wait-Size $hwnd 360 64 12)) { $sz = Css-Size $hwnd; throw ('the widget did not become the pill (the window is {0:N0} x {1:N0} CSS px)' -f $sz[0], $sz[1]) }
        $info.pill = $true
      }
      else {
        Click-At $hwnd $geo.blur.x $geo.blur.y
        Park-Pointer $hwnd
      }
    }
    Start-Sleep -Seconds 30
    $soon = Read-Stats $app.Id
    Start-Sleep -Seconds $SettleSeconds
    $later = Read-Stats $app.Id
    $cpuPct = $null
    if ($action -in 'idle', 'note-typed') {
      # Idle CPU after the 3 minutes: the processes' CPU time over about 10 s, as a percentage of one logical core.
      $t0 = Get-Date; $a = Read-Stats $app.Id
      Start-Sleep -Seconds 10
      $b = Read-Stats $app.Id; $t1 = Get-Date
      $cpuPct = [math]::Round(($b.cpuSeconds - $a.cpuSeconds) / ($t1 - $t0).TotalSeconds * 100, 2)
    }
    if ($action -in 'note-pill', 'note-big-pill', 'note-empty-pill') {
      Click-At $hwnd $geo.pill.x $geo.pill.y
      $info.reopened = Wait-Size $hwnd 1200 660 12
      if (-not $info.reopened) { throw 'the widget did not come back from the pill to 1200 x 660' }
    }
    $row = [pscustomobject]@{ action = $action; run = $run; before = $before.appMB; soon = $soon.appMB; later = $later.appMB; types = $later.types; cpuPct = $cpuPct; gdi = $later.gdi; info = $info }
    # Stop the app (by its pid), then read what the note holds, to show that the typing really arrived.
    if ($app -and -not $app.HasExited) { Stop-Process -Id $app.Id -Force }
    Start-Sleep -Seconds 3
    $read = Note-Tool 'read'
    $row | Add-Member -NotePropertyName stored -NotePropertyValue $read
    if ($typed -and ($read.textChars -lt 1200 -or -not $read.hasBold -or -not $read.hasList)) { $row | Add-Member -NotePropertyName invalid -NotePropertyValue 'typed note not stored as expected'; Write-Host "$action run $run : INVALID, stored $($read | ConvertTo-Json -Compress)" }
    if ($action -notin 'note-typed', 'note-pill' -and $action -notin 'note-big', 'note-big-pill' -and $read.bytes -ne 0) { $row | Add-Member -NotePropertyName invalid -NotePropertyValue 'note not empty'; Write-Host "$action run $run : INVALID, note not empty" }
    Add-Content -LiteralPath $Out -Value ($row | ConvertTo-Json -Compress -Depth 5)
    $byType = ($later.types.PSObject.Properties | ForEach-Object { '{0} {1}' -f $_.Name, $_.Value }) -join ', '
    Write-Host ('{0,-10} run {1}: before {2,6}  30 s {3,6}  3 min {4,6}  cpu {5}  [{6}]  stored {7} B' -f $action, $run, $before.appMB, $soon.appMB, $later.appMB, $cpuPct, $byType, $read.bytes)
    return $row
  }
  catch {
    Write-Host "$action run $run : RUN FAILED: $($_.Exception.Message)"
  }
  finally {
    if ($app -and -not $app.HasExited) { Stop-Process -Id $app.Id -Force }
    Start-Sleep -Seconds 3
  }
}

function Median($list) { $s = @($list | Sort-Object); $s[[int][math]::Floor(($s.Count - 1) / 2)] }
$results = @()
# Run by run across all actions, so drift during the measurement affects every action alike.
foreach ($run in 1..$Runs) {
  foreach ($action in $Actions) { $results += @(Measure-Run $action $run | Where-Object { $_ -and -not $_.invalid }) }
}
# Leave the stored note empty.
try { Note-Tool 'empty' | Out-Null } catch { Write-Host "could not reset the note: $($_.Exception.Message)" }
Write-Host "`nSummary, app + WebView2 MB: median (worst)"
foreach ($action in $Actions) {
  $r = @($results | Where-Object { $_.action -eq $action })
  if (-not $r.Count) { Write-Host "  $action : no successful run"; continue }
  $line = foreach ($when in 'before', 'soon', 'later') { '{0} {1} ({2})' -f $when, (Median @($r.$when)), (@($r.$when) | Measure-Object -Maximum).Maximum }
  $added = @($r | ForEach-Object { [math]::Round($_.later - $_.before, 1) })
  $cpu = @($r | Where-Object { $null -ne $_.cpuPct } | ForEach-Object { $_.cpuPct })
  $cpuText = if ($cpu.Count) { '   cpu % of one core: median {0} (worst {1})' -f (Median $cpu), ($cpu | Measure-Object -Maximum).Maximum } else { '' }
  Write-Host ('  {0,-10} n={1}  {2}   added {3} ({4}){5}' -f $action, $r.Count, ($line -join '  '), (Median $added), ($added | Measure-Object -Maximum).Maximum, $cpuText)
}
Write-Host 'STEP 8 MEASUREMENT FINISHED'
