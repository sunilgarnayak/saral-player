; Saral Player WEB installer: tiny launcher that downloads the full app from the GitHub
; release and installs it. Requires internet on the target machine.
Unicode true
!include "MUI2.nsh"

!define APP_NAME "Saral Player"
!define APP_VERSION "@@VERSION@@"
!define APP_PUBLISHER "Saral Software Suite"
!define APP_EXE "Saral Player.exe"
!define ZIP_URL "@@ZIPURL@@"
!define PS1 "..\installer\web-install.ps1"
!define OUT "..\release\Saral Player Web Setup @@VERSION@@.exe"

Name "${APP_NAME} ${APP_VERSION} (Web Installer)"
OutFile "${OUT}"
InstallDir "$LOCALAPPDATA\Programs\Saral Player"
InstallDirRegKey HKCU "Software\Saral Player" "InstallDir"
RequestExecutionLevel user
XPStyle on

!define MUI_ABORTWARNING
!define MUI_ICON "..\build\icon.ico"
!define MUI_FINISHPAGE_RUN "$INSTDIR\${APP_EXE}"
!define MUI_FINISHPAGE_RUN_TEXT "Launch ${APP_NAME}"

!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"

Section "Install ${APP_NAME}" SecMain
  SectionIn RO
  SetDetailsView show
  SetOutPath "$INSTDIR"
  DetailPrint "Downloading ${APP_NAME} (about 282 MB, needs internet)..."
  InitPluginsDir
  File /oname=$PLUGINSDIR\web-install.ps1 "${PS1}"
  nsExec::ExecToLog 'powershell -NoProfile -ExecutionPolicy Bypass -File "$PLUGINSDIR\web-install.ps1" -ZipUrl "${ZIP_URL}" -Zip "$PLUGINSDIR\saral.zip" -Dest "$INSTDIR"'
  Pop $0
  ${If} $0 != 0
    MessageBox MB_ICONSTOP "The download or extraction did not finish (code $0).$\nCheck your internet connection and try again."
    Abort
  ${EndIf}
  WriteUninstaller "$INSTDIR\Uninstall.exe"

  CreateDirectory "$SMPROGRAMS\${APP_NAME}"
  CreateShortCut "$SMPROGRAMS\${APP_NAME}\${APP_NAME}.lnk" "$INSTDIR\${APP_EXE}"
  CreateShortCut "$SMPROGRAMS\${APP_NAME}\Uninstall.lnk" "$INSTDIR\Uninstall.exe"
  CreateShortCut "$DESKTOP\${APP_NAME}.lnk" "$INSTDIR\${APP_EXE}"

  WriteRegStr HKCU "Software\Saral Player" "InstallDir" "$INSTDIR"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${APP_NAME}" "DisplayName" "${APP_NAME}"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${APP_NAME}" "DisplayVersion" "${APP_VERSION}"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${APP_NAME}" "Publisher" "${APP_PUBLISHER}"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${APP_NAME}" "DisplayIcon" "$INSTDIR\${APP_EXE}"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${APP_NAME}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${APP_NAME}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${APP_NAME}" "QuietUninstallString" '"$INSTDIR\Uninstall.exe" /S'
  WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${APP_NAME}" "NoModify" 1
  WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${APP_NAME}" "NoRepair" 1
SectionEnd

Section "Uninstall"
  nsExec::ExecToLog 'taskkill /IM "${APP_EXE}" /F'
  Delete "$DESKTOP\${APP_NAME}.lnk"
  RMDir /r "$SMPROGRAMS\${APP_NAME}"
  RMDir /r "$INSTDIR"
  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${APP_NAME}"
  DeleteRegKey HKCU "Software\Saral Player"
  ; Library data and settings stay in %APPDATA%\Saral Player on purpose.
SectionEnd
