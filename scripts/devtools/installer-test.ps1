# Installs the real release installer for the current user, runs the installed app once, switches "Launch at login"
# through the tray menu, then uninstalls, and checks the registry after every step in BOTH the user's hive (HKCU) and
# the machine-wide one (HKLM): the app must only ever write HKCU. Nothing is deleted by this script (the uninstaller
# is the thing being tested) and it does not touch the data folder itself; the data folder and the database must survive
# the uninstall (a silent uninstall leaves "Delete app data" unticked, as the dialog does by default).
#   pnpm build:measure --bundle
#   powershell -File scripts/devtools/installer-test.ps1 -Installer <path-to-that-setup.exe>
# Only installers of a .test.dev / .test build are meant for this: the real data folder is never involved. A data folder
# that does not exist yet makes it a fresh install (first-run "Launch at login").
param([Parameter(Mandatory)][string]$Installer, [string]$DataFolderName = 'app.desktopglasscalendar.test.dev')
$ErrorActionPreference = 'Stop'
if ($DataFolderName -notmatch '\.test(\.dev)?$') { throw "refusing to use '$DataFolderName': tests only use .test / .test.dev data folders" }
if ((Get-Item $Installer).Name -notmatch 'test') { throw "refusing to install '$Installer': build it with pnpm build:measure --bundle" }
$valueName = 'Desktop Glass Calendar'
$runSub = 'Software\Microsoft\Windows\CurrentVersion\Run'
$approvedSub = 'Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run'
$markerKey = 'HKCU:\Software\app.desktopglasscalendar'
$installCandidates = @((Join-Path $env:LOCALAPPDATA 'Programs\Desktop Glass Calendar'), (Join-Path $env:LOCALAPPDATA 'Desktop Glass Calendar'))
$dataDir = Join-Path $env:LOCALAPPDATA $DataFolderName
$winctl = Join-Path $PSScriptRoot 'winctl.ps1'
$script:failed = 0

function Get-Value([string]$hive, [string]$sub) { (Get-ItemProperty -Path "${hive}:\$sub" -Name $valueName -ErrorAction SilentlyContinue).$valueName }
function Get-Marker { (Get-ItemProperty -Path $markerKey -Name InstallDir -ErrorAction SilentlyContinue).InstallDir }
function Get-InstallDir { $m = Get-Marker; if ($m -and (Test-Path $m)) { return $m }; foreach ($c in $installCandidates) { if (Test-Path $c) { return $c } }; return $installCandidates[0] }
function Get-UninstallEntries {
  Get-ChildItem 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall', 'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall', 'HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall' -ErrorAction SilentlyContinue |
    Where-Object { (Get-ItemProperty $_.PSPath).DisplayName -like "*$valueName*" }
}
function Assert([string]$name, [bool]$ok) { if ($ok) { Write-Host "PASS  $name" } else { Write-Host "FAIL  $name"; $script:failed++ } }

# Every build shares the Run value name, the InstallDir marker and these registry keys with the real app, so this test
# must not run over an existing installation: it would rewrite and then remove the real app's startup settings.
$found = @()
if (Get-Value 'HKCU' $runSub) { $found += 'the Run value' }
if (Get-Value 'HKCU' $approvedSub) { $found += 'the StartupApproved value' }
if (Get-Marker) { $found += 'the InstallDir marker' }
if (Get-UninstallEntries) { $found += 'an uninstall entry' }
if ($found) { throw "refusing to run: Desktop Glass Calendar already has $($found -join ', ') on this PC. Uninstall it first." }

function Show-State([string]$title) {
  Write-Host "`n=== $title"
  foreach ($hive in 'HKCU', 'HKLM') {
    $run = Get-Value $hive $runSub
    Write-Host ("$hive Run value        : " + $(if ($run) { $run } else { '(absent)' }))
    $ap = Get-Value $hive $approvedSub
    Write-Host ("$hive StartupApproved  : " + $(if ($ap) { ($ap | ForEach-Object { '{0:x2}' -f $_ }) -join ' ' } else { '(absent)' }))
  }
  $marker = Get-Marker
  Write-Host ("InstallDir marker    : " + $(if ($marker) { $marker } else { '(absent)' }))
  $uninst = Get-UninstallEntries
  Write-Host ("Uninstall entry      : " + $(if ($uninst) { ($uninst | ForEach-Object { $_.PSChildName }) -join ', ' } else { '(absent)' }))
  Write-Host ("Install folder       : " + $(if (Test-Path (Get-InstallDir)) { "present: " + ((Get-ChildItem (Get-InstallDir) -Name) -join ', ') } else { '(absent)' }))
  Write-Host ("Data folder          : " + $(if (Test-Path $dataDir) { "present: " + ((Get-ChildItem $dataDir -Name) -join ', ') } else { '(absent)' }))
}
function Assert-NothingInHklm([string]$when) {
  Assert "$when : nothing in HKLM (Run, StartupApproved)" (-not (Get-Value 'HKLM' $runSub) -and -not (Get-Value 'HKLM' $approvedSub))
}
function Invoke-LoginMenu([int]$processId) {
  $r = & powershell -NoProfile -ExecutionPolicy Bypass -File $winctl -Action tray-menu -ProcId $processId -X 1001 | ConvertFrom-Json
  if (-not $r.ok) { Assert 'the tray window was found' $false }
  Start-Sleep -Seconds 2
}

Show-State 'BEFORE install'
Assert 'before: no Run value in HKCU' (-not (Get-Value 'HKCU' $runSub))
Assert-NothingInHklm 'before'
$settings = Join-Path $dataDir 'window.json'
$alreadySetUp = (Test-Path $settings) -and [bool](Get-Content -Raw $settings | ConvertFrom-Json).autostart_initialized

Write-Host "`n>>> installing silently: $Installer"
Start-Process -FilePath $Installer -ArgumentList '/S' -Wait
Show-State 'AFTER install (app not started yet)'
Assert 'after install: no Run value in HKCU' (-not (Get-Value 'HKCU' $runSub))
Assert-NothingInHklm 'after install'

$exe = Get-ChildItem (Get-InstallDir) -Filter '*.exe' -ErrorAction SilentlyContinue | Where-Object { $_.Name -notmatch 'uninstall' } | Select-Object -First 1
Assert 'the installed exe exists' ([bool]$exe)
if ($exe) {
  $expected = '"{0}" --autostarted' -f $exe.FullName
  Write-Host "`n>>> starting the installed app once: $($exe.FullName)"
  $p = Start-Process -FilePath $exe.FullName -PassThru
  try {
    Start-Sleep -Seconds 8
    Show-State 'AFTER first run of the installed app'
    Assert-NothingInHklm 'after first run'
    if ($alreadySetUp) {
      Write-Host 'NOTE  the kept data folder already records that launch at login was set up, so the first-run default does not apply here'
      Assert 'first run: the user''s earlier choice is left alone (no Run value)' (-not (Get-Value 'HKCU' $runSub))
    } else {
      Assert 'first run: Run value written to HKCU' ((Get-Value 'HKCU' $runSub) -ceq $expected)
      Invoke-LoginMenu $p.Id # off, so that the steps below start from the same state
    }
    Write-Host "`n>>> tray menu: Launch at login ON"
    Invoke-LoginMenu $p.Id
    Show-State 'AFTER switching it on'
    Assert 'on: HKCU Run value is the installed exe with --autostarted' ((Get-Value 'HKCU' $runSub) -ceq $expected)
    Assert-NothingInHklm 'on'
    Write-Host "`n>>> tray menu: Launch at login OFF"
    Invoke-LoginMenu $p.Id
    Assert 'off: HKCU Run value removed' (-not (Get-Value 'HKCU' $runSub))
    Assert-NothingInHklm 'off'
    Write-Host "`n>>> tray menu: Launch at login ON again (so the uninstaller has something to remove)"
    Invoke-LoginMenu $p.Id
    Assert 'on again: HKCU Run value written' ((Get-Value 'HKCU' $runSub) -ceq $expected)
    Assert-NothingInHklm 'on again'
  } finally {
    Write-Host "`n>>> stopping the app I started (pid $($p.Id))"
    Stop-Process -Id $p.Id -Force
    Start-Sleep -Seconds 2
  }
}

$un = Join-Path (Get-InstallDir) 'uninstall.exe'
if (Test-Path $un) {
  Write-Host "`n>>> uninstalling silently (keeping the data folder)"
  Start-Process -FilePath $un -ArgumentList '/S' -Wait
  Start-Sleep -Seconds 3
}
Show-State 'AFTER uninstall'
Assert 'uninstall: no Run value or StartupApproved in HKCU' (-not (Get-Value 'HKCU' $runSub) -and -not (Get-Value 'HKCU' $approvedSub))
Assert-NothingInHklm 'uninstall'
Assert 'uninstall: marker, entry and install folder gone' (-not (Get-Marker) -and -not (Get-UninstallEntries) -and -not (Test-Path (Get-InstallDir)))
Assert 'uninstall: data folder kept' (Test-Path $settings)
Assert 'uninstall: database kept' (Test-Path (Join-Path $dataDir 'calendar.db'))
if ($script:failed) { Write-Host "`n$($script:failed) check(s) FAILED"; exit 1 } else { Write-Host "`nall installer checks passed" }
