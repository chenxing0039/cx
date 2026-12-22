!include "MUI2.nsh"

Unicode True
Name "Stage Visual Player 3.0"
OutFile "..\dist-native\StageVisualPlayer-3.0.0-Native-Setup-x64.exe"
InstallDir "$PROGRAMFILES64\Stage Visual Player 3.0"
InstallDirRegKey HKCU "Software\StageVisualPlayer3" "InstallDir"
RequestExecutionLevel admin

!define MUI_ICON "..\assets\icon.ico"
!define MUI_UNICON "..\assets\icon.ico"
!define MUI_ABORTWARNING

!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!define MUI_FINISHPAGE_RUN "$INSTDIR\StageVisualPlayer.exe"
!insertmacro MUI_PAGE_FINISH

!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES

!insertmacro MUI_LANGUAGE "SimpChinese"
!insertmacro MUI_LANGUAGE "English"

Section "Stage Visual Player 3.0 (Native C++)" SecMain
  SetOutPath "$INSTDIR"
  File "..\dist-native\StageVisualPlayer_Win64\StageVisualPlayer.exe"
  File "..\dist-native\StageVisualPlayer_Win64\libmpv-2.dll"

  WriteRegStr HKCU "Software\StageVisualPlayer3" "InstallDir" "$INSTDIR"
  WriteUninstaller "$INSTDIR\Uninstall.exe"

  CreateDirectory "$SMPROGRAMS\Stage Visual Player 3.0"
  CreateShortcut "$SMPROGRAMS\Stage Visual Player 3.0\Stage Visual Player 3.0.lnk" "$INSTDIR\StageVisualPlayer.exe" "" "$INSTDIR\StageVisualPlayer.exe" 0
  CreateShortcut "$SMPROGRAMS\Stage Visual Player 3.0\卸载 Stage Visual Player 3.0.lnk" "$INSTDIR\Uninstall.exe"
  CreateShortcut "$DESKTOP\Stage Visual Player 3.0.lnk" "$INSTDIR\StageVisualPlayer.exe" "" "$INSTDIR\StageVisualPlayer.exe" 0
SectionEnd

Section "Uninstall"
  Delete "$DESKTOP\Stage Visual Player 3.0.lnk"
  Delete "$SMPROGRAMS\Stage Visual Player 3.0\Stage Visual Player 3.0.lnk"
  Delete "$SMPROGRAMS\Stage Visual Player 3.0\卸载 Stage Visual Player 3.0.lnk"
  RMDir "$SMPROGRAMS\Stage Visual Player 3.0"
  Delete "$INSTDIR\StageVisualPlayer.exe"
  Delete "$INSTDIR\libmpv-2.dll"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
  DeleteRegKey HKCU "Software\StageVisualPlayer3"
SectionEnd
