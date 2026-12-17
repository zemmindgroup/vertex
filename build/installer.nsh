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
  ; PATH entry and %APPDATA%\Vertex data are left untouched on purpose.
!macroend
