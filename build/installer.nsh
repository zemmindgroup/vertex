; Vertex custom NSIS hooks (electron-builder include).
; Default per-user install: %LOCALAPPDATA%\Programs\Vertex (no admin).
; Choosing "all users" in the wizard installs to Program Files.
; User data always stays in %APPDATA%\Vertex and is NOT deleted on
; uninstall or update (chats, keys, MCP tokens, cache preserved),
; unless the user checks "Delete all cache and data" while uninstalling.
;
; NOTE: electron-builder includes this file in the script header, BEFORE
; MUI2/LogicLib are loaded by installer.nsi. The page functions below are
; parsed immediately, so nsDialogs (which itself includes LogicLib.nsh and
; WinMessages.nsh, giving ${If}, ${NSD_*} and ${BST_CHECKED}) must be
; included here first. Without it makensis fails: Invalid command: "${If}".

!include "nsDialogs.nsh"

; The delete-data page only exists in the uninstaller. Guard its vars and
; functions with BUILD_UNINSTALLER: electron-builder compiles this header
; twice (installer + uninstaller, warnings as errors), and un.* functions
; defined but not referenced by an UninstPage in a pass fail the build
; with warning 6010.
!ifdef BUILD_UNINSTALLER
Var DeleteAllDataCheckbox
Var DeleteAllDataState
!endif

!macro customInstall
  ; "Open with Vertex" Explorer context menu (files + folders)
  WriteRegStr HKCU "Software\Classes\*\shell\Open with Vertex" "" "Open with Vertex"
  WriteRegStr HKCU "Software\Classes\*\shell\Open with Vertex" "Icon" "$INSTDIR\Vertex.exe"
  WriteRegStr HKCU "Software\Classes\*\shell\Open with Vertex\command" "" '"$INSTDIR\Vertex.exe" "%1"'
  WriteRegStr HKCU "Software\Classes\Directory\shell\Open with Vertex" "" "Open with Vertex"
  WriteRegStr HKCU "Software\Classes\Directory\shell\Open with Vertex" "Icon" "$INSTDIR\Vertex.exe"
  WriteRegStr HKCU "Software\Classes\Directory\shell\Open with Vertex\command" "" '"$INSTDIR\Vertex.exe" "%1"'
  ; Add install dir to user PATH (vertex command), if not present
  ReadRegStr $0 HKCU "Environment" "Path"
  StrCpy $1 "$0;$INSTDIR"
  WriteRegExpandStr HKCU "Environment" "Path" "$1"
  SendMessage ${HWND_BROADCAST} ${WM_WININICHANGE} 0 "STR:Environment" /TIMEOUT=5000
!macroend

!macro customUnInstall
  DeleteRegKey HKCU "Software\Classes\*\shell\Open with Vertex"
  DeleteRegKey HKCU "Software\Classes\Directory\shell\Open with Vertex"
  ${If} $DeleteAllDataState == ${BST_CHECKED}
    ; Always delete the current user's data, even for all-users installs
    ; (where $APPDATA would otherwise point at ProgramData).
    SetShellVarContext current
    RMDir /r "$APPDATA\Vertex"
    RMDir /r "$LOCALAPPDATA\Vertex"
  ${EndIf}
  ; Unchecked (or silent uninstall/update): %APPDATA%\Vertex data is
  ; preserved on purpose, so reinstalling restores everything.
!macroend

; electron-builder inserts customUninstallPage AFTER MUI_UNPAGE_INSTFILES,
; which is too late: the uninstall section (and customUnInstall above) has
; already run before the user could tick the box. So the delete-data page is
; added through customUnWelcomePage instead, right after the welcome page
; and before the install-files page.
!macro customUnWelcomePage
  !insertmacro MUI_UNPAGE_WELCOME
  ; UninstPage, not Page: "Page custom un...." registers an installer page,
  ; leaving the un.* functions unreferenced in the uninstaller build
  ; (warning 6010, treated as error).
  UninstPage custom un.VertexDeleteDataPageCreate un.VertexDeleteDataPageLeave
!macroend

!ifdef BUILD_UNINSTALLER
Function un.VertexDeleteDataPageCreate
  nsDialogs::Create 1018
  Pop $0
  ${If} $0 == error
    Abort
  ${EndIf}
  ${NSD_CreateLabel} 0 0 100% 36u "Vertex will be uninstalled. Your chats, settings, API keys and MCP connections are kept by default, so reinstalling restores everything."
  Pop $0
  ${NSD_CreateCheckbox} 0 44u 100% 14u "Delete all cache and data"
  Pop $DeleteAllDataCheckbox
  ${NSD_CreateLabel} 12u 62u 100% 28u "Warning: if checked, ALL Vertex data will be permanently deleted, including chats, settings, API keys and MCP connections. This cannot be undone."
  Pop $0
  nsDialogs::Show
FunctionEnd

Function un.VertexDeleteDataPageLeave
  ${NSD_GetState} $DeleteAllDataCheckbox $DeleteAllDataState
FunctionEnd
!endif
