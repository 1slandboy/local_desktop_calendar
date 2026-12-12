# Starts the TEST build of the widget shell, but only if it is newer than the source code.
#   launch-shell-test.cmd [glass|white|black|washi] [off]
param([string]$Theme = 'glass', [string]$Fallback = '')
$root = Resolve-Path (Join-Path $PSScriptRoot '..\..')
$exe = Join-Path $root 'src-tauri\target-test-shell\release\desktop-glass-calendar.exe'
if (-not (Test-Path $exe)) { Write-Host "No test build at $exe`nBuild it:  pnpm build:testexe" -ForegroundColor Red; exit 1 }
$built = (Get-Item $exe).LastWriteTime
$paths = 'src','public','index.html','package.json','src-tauri\src','src-tauri\capabilities','src-tauri\windows','src-tauri\Cargo.toml','src-tauri\build.rs','src-tauri\tauri.conf.json','src-tauri\tauri.testhooks.conf.json'
$newest = $null
foreach ($p in $paths) {
  $full = Join-Path $root $p
  if (-not (Test-Path $full)) { continue }
  # (Get-ChildItem -Recurse on a single file hangs, so files and folders are handled separately.)
  if (Test-Path $full -PathType Container) {
    $f = Get-ChildItem $full -Recurse -File -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending | Select-Object -First 1
  } else { $f = Get-Item $full }
  if (-not $f) { continue }
  if (-not $newest -or $f.LastWriteTime -gt $newest.LastWriteTime) { $newest = $f }
}
if ($newest.LastWriteTime -gt $built) {
  Write-Host "The test build is OLDER than the source code, so I won't start it." -ForegroundColor Red
  Write-Host "  exe built   : $built"
  Write-Host "  newest file : $($newest.LastWriteTime)  $($newest.FullName)"
  Write-Host "Rebuild it:  pnpm build:testexe"
  exit 1
}
if (Get-Process desktop-glass-calendar -ErrorAction SilentlyContinue | Where-Object { $_.Path -ne $exe }) {
  Write-Host "Another copy of the app (from a different exe) is running; quit it from its tray icon first." -ForegroundColor Yellow
}
$env:DGC_TEST_THEME = $Theme
if ($Fallback -eq 'off') { $env:DGC_TEST_FORCE_GLASS_OFF = '1' }
Write-Host "Starting $exe`n  exe built $built, newest source $($newest.LastWriteTime)"
Start-Process -FilePath $exe
