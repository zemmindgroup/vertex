; Vertex custom NSIS hooks (electron-builder include).
; Default per-user install: %LOCALAPPDATA%\Programs\Vertex (no admin).
; Choosing "all users" in the wizard installs to Program Files.
; User data always stays in %APPDATA%\Vertex and is NOT deleted on
; uninstall or update (chats, keys, MCP tokens, cache preserved).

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
    RMDir /r "$APPDATA\Vertex"
    RMDir /r "$LOCALAPPDATA\Vertex"
  ${EndIf}
  ; Unchecked: %APPDATA%\Vertex data is preserved on purpose.
!macroend

Var DeleteAllDataCheckbox
Var DeleteAllDataState

!macro customUninstallPage
  Page custom VertexDeleteDataPageCreate VertexDeleteDataPageLeave
!macroend

Function VertexDeleteDataPageCreate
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

Function VertexDeleteDataPageLeave
  ${NSD_GetState} $DeleteAllDataCheckbox $DeleteAllDataState
FunctionEnd
