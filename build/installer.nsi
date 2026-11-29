; MSGR-16.17-DESKTOP: per-user Windows 10/11 installer, compiled by makensis from scripts/installer.mjs, which
; passes PRODUCT, VERSION, SRC (the signed, staged app directory), OUT (the installer path) and EXE, then signs
; the produced installer with signtool and verifies both. No credential is read here.
Unicode true
!ifndef PRODUCT
  !error "scripts/installer.mjs must define PRODUCT"
!endif
!ifndef VERSION
  !error "scripts/installer.mjs must define VERSION"
!endif
!ifndef SRC
  !error "scripts/installer.mjs must define SRC"
!endif
!ifndef OUT
  !error "scripts/installer.mjs must define OUT"
!endif
!ifndef EXE
  !error "scripts/installer.mjs must define EXE"
!endif
Name "${PRODUCT}"
Icon "app-icon.ico"
UninstallIcon "app-icon.ico"
OutFile "${OUT}"
InstallDir "$LOCALAPPDATA\Programs\${PRODUCT}"
RequestExecutionLevel user
VIProductVersion "${VERSION}.0"
VIAddVersionKey "ProductName" "${PRODUCT}"
VIAddVersionKey "ProductVersion" "${VERSION}"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "FileDescription" "${PRODUCT} installer"
; No directory page: $INSTDIR stays the dedicated per-user folder above, so the uninstaller's RMDir /r can only
; remove what this installer created, never a user-chosen folder holding unrelated data.
Page instfiles
UninstPage uninstConfirm
UninstPage instfiles

Section "Install"
  SetOutPath "$INSTDIR"
  File /r "${SRC}\*.*"
  File "app-icon.ico"
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  CreateShortcut "$SMPROGRAMS\${PRODUCT}.lnk" "$INSTDIR\${EXE}" "" "$INSTDIR\app-icon.ico"
SectionEnd

Section "Uninstall"
  Delete "$SMPROGRAMS\${PRODUCT}.lnk"
  RMDir /r "$INSTDIR"
SectionEnd
