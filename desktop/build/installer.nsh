; Replaces electron-builder's running-app check, which ends the process and would skip Minima's clean shutdown:
; ask the running app to quit, then wait for it to finish stopping the node (up to 90 seconds).
!macro customCheckAppRunning
  IfFileExists "$INSTDIR\${APP_EXECUTABLE_FILENAME}" 0 edgeStudioStopped
    nsExec::Exec '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" --quit'
    Pop $0
    StrCpy $1 0
    edgeStudioWait:
      nsExec::Exec 'cmd.exe /c tasklist /FI "IMAGENAME eq ${APP_EXECUTABLE_FILENAME}" /NH | find /I "${APP_EXECUTABLE_FILENAME}"'
      Pop $0
      StrCmp $0 "0" 0 edgeStudioStopped
      IntOp $1 $1 + 1
      IntCmp $1 90 edgeStudioStopped
      Sleep 1000
      Goto edgeStudioWait
  edgeStudioStopped:
!macroend
