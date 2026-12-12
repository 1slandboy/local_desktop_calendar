; Installer hooks (Tauri NSIS). Per-user install, no admin rights.
;
; After install: write the marker that tells the app it is the INSTALLED build (only then does it register
; "Launch at login"). Before uninstall: remove only the autostart entries and that marker. The user's data
; folder and everything else are left alone.

!macro NSIS_HOOK_POSTINSTALL
  WriteRegStr HKCU "Software\app.desktopglasscalendar" "InstallDir" "$INSTDIR"
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "Desktop Glass Calendar"
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run" "Desktop Glass Calendar"
  DeleteRegKey HKCU "Software\app.desktopglasscalendar"
!macroend
