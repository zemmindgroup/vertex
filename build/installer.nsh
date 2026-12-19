; Vertex custom NSIS hooks (electron-builder include).
;
; SINGLE-INSTALL RULE: Vertex must never exist twice on one machine
; (no per-user + all-users pair, no 32-bit + 64-bit pair, no duplicate
; shortcuts / context menu / PATH entries).
; How that is enforced:
;  * package.json pins nsis.guid to the GUID electron-builder already
;    derived from appId com.vertex.desktop, so every build (x64 and
;    ia32 payloads alike) uses the SAME registry keys:
;      Software\<guid>  (InstallLocation)
;      Software\Microsoft\Windows\CurrentVersion\Uninstall\<guid>
;    The x64+ia32 target is ONE universal installer; at install time
;    electron-builder extracts only the payload matching the OS
;    (extractEmbeddedAppPackage / RunningX64), and SetRegView 64 is
;    used on 64-bit Windows in both installer and uninstaller, so the
;    two architectures can never register as two installs.
;  * customInstallMode below removes the "install for all users /
;    only for me" choice: a fresh install is always per-user
;    (%LOCALAPPDATA%\Programs\Vertex, no admin), an update keeps the
;    mode of the existing install, and if BOTH modes somehow exist
;    (older builds offered the choice) the install is forced to
;    all-users, whose install section uninstalls BOTH the old
;    all-users and the old per-user copy before installing.
;    (Silent installs never show that page; electron-builder's
;    initMultiUser + the silent per-machine elevation in
;    installSection.nsh already pick the existing mode the same way.)
;  * electron-builder itself then, before copying files: closes a
;    running Vertex (CHECK_APP_RUNNING: prompt in the wizard,
;    taskkill when silent/--updated), runs the previous uninstaller
;    silently with --updated (old files, shortcuts and registry keys
;    removed, user data kept), and reuses the previous InstallLocation
;    as the default folder. Changing the folder in the wizard still
;    removes the old folder's install first.
;  * The hooks below only add what electron-builder does not manage:
;    the "Open with Vertex" context menu and the user PATH entry,
;    both written exactly once and removed on uninstall.
;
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
!else
; Previous install folders, captured in customInit before anything is
; uninstalled, so customInstall can clean their PATH entries even when
; the previous version's uninstaller did not know how to.
Var VertexPrevPerUserDir
Var VertexPrevPerMachineDir
!endif

; ---------------------------------------------------------------------------
; User PATH helpers (HKCU\Environment\Path).
; Remove drops EVERY occurrence of one directory (case-insensitive, with
; or without a trailing backslash) and empty entries; Add removes first,
; then appends once, so updates can never duplicate the entry.
; Macros, not functions: the same code must expand in the installer and
; in the uninstaller, where plain Function names are not callable.
; SUFFIX makes the labels unique per expansion.
; ---------------------------------------------------------------------------
!macro VertexRemoveFromUserPath DIR SUFFIX
  StrCpy $R6 "${DIR}"
  ${If} $R6 != ""
    StrLen $R5 $R6
    ${If} $R5 > 3
      IntOp $R5 $R5 - 1
      StrCpy $R4 $R6 1 $R5
      ${If} $R4 == "\"
        StrCpy $R6 $R6 $R5
      ${EndIf}
    ${EndIf}
    ReadRegStr $R0 HKCU "Environment" "Path"
    ${If} $R0 != ""
      StrCpy $R1 ""
      StrCpy $R2 $R0
      VertexPathLoop_${SUFFIX}:
        ${If} $R2 == ""
          Goto VertexPathDone_${SUFFIX}
        ${EndIf}
        StrLen $R5 $R2
        StrCpy $R3 0
        VertexPathFind_${SUFFIX}:
          ${If} $R3 >= $R5
            Goto VertexPathToken_${SUFFIX}
          ${EndIf}
          StrCpy $R4 $R2 1 $R3
          ${If} $R4 == ";"
            Goto VertexPathToken_${SUFFIX}
          ${EndIf}
          IntOp $R3 $R3 + 1
          Goto VertexPathFind_${SUFFIX}
        VertexPathToken_${SUFFIX}:
          StrCpy $R4 $R2 $R3
          ${If} $R3 >= $R5
            StrCpy $R2 ""
          ${Else}
            IntOp $R3 $R3 + 1
            StrCpy $R2 $R2 "" $R3
          ${EndIf}
          StrCpy $R7 $R4
          StrLen $R5 $R7
          ${If} $R5 > 3
            IntOp $R5 $R5 - 1
            StrCpy $R8 $R7 1 $R5
            ${If} $R8 == "\"
              StrCpy $R7 $R7 $R5
            ${EndIf}
          ${EndIf}
          ${If} $R4 != ""
          ${AndIf} $R7 != $R6
            ${If} $R1 == ""
              StrCpy $R1 $R4
            ${Else}
              StrCpy $R1 "$R1;$R4"
            ${EndIf}
          ${EndIf}
          Goto VertexPathLoop_${SUFFIX}
      VertexPathDone_${SUFFIX}:
        ; Only rewrite when something actually changed: ReadRegStr
        ; expands %VARS% in a REG_EXPAND_SZ value, so an unchanged
        ; PATH must be left untouched.
        ${If} $R1 != $R0
          WriteRegExpandStr HKCU "Environment" "Path" "$R1"
          SendMessage ${HWND_BROADCAST} ${WM_WININICHANGE} 0 "STR:Environment" /TIMEOUT=5000
        ${EndIf}
    ${EndIf}
  ${EndIf}
!macroend

!macro VertexAddToUserPath DIR SUFFIX
  !insertmacro VertexRemoveFromUserPath "${DIR}" ${SUFFIX}
  ReadRegStr $R0 HKCU "Environment" "Path"
  ${If} $R0 == ""
    StrCpy $R1 "${DIR}"
  ${Else}
    StrLen $R5 $R0
    IntOp $R5 $R5 - 1
    StrCpy $R4 $R0 1 $R5
    ${If} $R4 == ";"
      StrCpy $R1 "$R0${DIR}"
    ${Else}
      StrCpy $R1 "$R0;${DIR}"
    ${EndIf}
  ${EndIf}
  WriteRegExpandStr HKCU "Environment" "Path" "$R1"
  SendMessage ${HWND_BROADCAST} ${WM_WININICHANGE} 0 "STR:Environment" /TIMEOUT=5000
!macroend

; "Open with Vertex" Explorer context menu (files + folders).
; ROOT is HKCU for a per-user install and HKLM for all-users
; (SHELL_CONTEXT), so the menu belongs to the single install's mode.
!macro VertexWriteContextMenu ROOT DIR
  WriteRegStr ${ROOT} "Software\Classes\*\shell\Open with Vertex" "" "Open with Vertex"
  WriteRegStr ${ROOT} "Software\Classes\*\shell\Open with Vertex" "Icon" "${DIR}\Vertex.exe"
  WriteRegStr ${ROOT} "Software\Classes\*\shell\Open with Vertex\command" "" '"${DIR}\Vertex.exe" "%1"'
  WriteRegStr ${ROOT} "Software\Classes\Directory\shell\Open with Vertex" "" "Open with Vertex"
  WriteRegStr ${ROOT} "Software\Classes\Directory\shell\Open with Vertex" "Icon" "${DIR}\Vertex.exe"
  WriteRegStr ${ROOT} "Software\Classes\Directory\shell\Open with Vertex\command" "" '"${DIR}\Vertex.exe" "%1"'
!macroend

!macro VertexDeleteContextMenu ROOT
  DeleteRegKey ${ROOT} "Software\Classes\*\shell\Open with Vertex"
  DeleteRegKey ${ROOT} "Software\Classes\Directory\shell\Open with Vertex"
!macroend

; Drop a leftover install/uninstall registry entry whose folder no
; longer contains Vertex.exe (e.g. deleted by hand), so Settings >
; Apps never shows a second, dead Vertex. A still-valid other-mode
; install is left alone; deleting HKLM without admin simply fails
; and is ignored.
!macro VertexCleanStaleInstall ROOT
  ReadRegStr $R7 ${ROOT} "${INSTALL_REGISTRY_KEY}" InstallLocation
  ${If} $R7 != ""
  ${AndIf} $R7 != $INSTDIR
  ${AndIfNot} ${FileExists} "$R7\Vertex.exe"
    DeleteRegKey ${ROOT} "${UNINSTALL_REGISTRY_KEY}"
    DeleteRegKey ${ROOT} "${INSTALL_REGISTRY_KEY}"
    ClearErrors
  ${EndIf}
!macroend

; Runs in .onInit after initMultiUser has read the registry. Reading
; both hives directly (instead of trusting $hasPer*Installation)
; also defeats /allusers and /currentuser flags that would otherwise
; hide an existing install of the other mode and create a second one.
!macro customInit
  ReadRegStr $VertexPrevPerUserDir HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation
  ReadRegStr $VertexPrevPerMachineDir HKLM "${INSTALL_REGISTRY_KEY}" InstallLocation
!macroend

; No install-mode choice page: keep the existing install's mode.
; Any all-users trace forces all-users (elevating if needed); the
; install section then uninstalls the old all-users copy AND any old
; per-user copy, collapsing a legacy pair into one. Otherwise the
; install is per-user, replacing any old per-user copy. The folder
; page still follows, prefilled with the previous InstallLocation.
; In the uninstaller this stays empty: electron-builder already
; skips its mode page when only one install exists, and keeps the
; choice when a legacy pair does, so either can be removed.
!ifndef BUILD_UNINSTALLER
!macro customInstallMode
  ${If} $VertexPrevPerMachineDir != ""
    StrCpy $isForceMachineInstall "1"
  ${Else}
    StrCpy $isForceCurrentInstall "1"
  ${EndIf}
!macroend
!else
!macro customInstallMode
!macroend
!endif

!macro customInstall
  ; Context menu exactly once, in this install's hive: clear the
  ; per-user entry older builds always wrote (it would shadow the
  ; all-users entry and could point at a previous folder), clear a
  ; stale all-users entry on a per-user install, then write ours.
  !insertmacro VertexDeleteContextMenu HKCU
  ${If} $installMode != "all"
    !insertmacro VertexDeleteContextMenu HKLM
    ClearErrors
  ${EndIf}
  !insertmacro VertexWriteContextMenu SHELL_CONTEXT $INSTDIR
  ; PATH exactly once, pointing at the current folder: drop the
  ; previous folders' entries (duplicates left by older builds
  ; included), then add $INSTDIR a single time.
  !insertmacro VertexRemoveFromUserPath $VertexPrevPerUserDir prevuser
  !insertmacro VertexRemoveFromUserPath $VertexPrevPerMachineDir prevmachine
  !insertmacro VertexAddToUserPath $INSTDIR addinstdir
  ; No dead second entry in Settings > Apps.
  !insertmacro VertexCleanStaleInstall HKCU
  !insertmacro VertexCleanStaleInstall HKLM
!macroend

!macro customUnInstall
  ; PATH: remove this install's entry (all copies of it). A remaining
  ; other-mode install keeps its own entry.
  !insertmacro VertexRemoveFromUserPath $INSTDIR uninstall
  ; Context menu: electron-builder has already deleted this mode's
  ; InstallLocation key, so a surviving location is the other mode's
  ; install. Point the menu at it if it still exists; otherwise
  ; remove the menu from both hives.
  ReadRegStr $R7 HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation
  ReadRegStr $R8 HKLM "${INSTALL_REGISTRY_KEY}" InstallLocation
  ${If} $R7 != ""
  ${AndIf} $R7 != $INSTDIR
  ${AndIf} ${FileExists} "$R7\Vertex.exe"
    !insertmacro VertexDeleteContextMenu HKLM
    !insertmacro VertexWriteContextMenu HKCU $R7
  ${ElseIf} $R8 != ""
  ${AndIf} $R8 != $INSTDIR
  ${AndIf} ${FileExists} "$R8\Vertex.exe"
    !insertmacro VertexDeleteContextMenu HKCU
    !insertmacro VertexWriteContextMenu HKLM $R8
  ${Else}
    !insertmacro VertexDeleteContextMenu HKCU
    !insertmacro VertexDeleteContextMenu HKLM
  ${EndIf}
  ClearErrors
  ${If} $DeleteAllDataState == ${BST_CHECKED}
    ; Always delete the current user's data, even for all-users installs
    ; (where $APPDATA would otherwise point at ProgramData).
    SetShellVarContext current
    RMDir /r "$APPDATA\Vertex"
    RMDir /r "$LOCALAPPDATA\Vertex"
    ${If} $installMode == "all"
      SetShellVarContext all
    ${EndIf}
  ${EndIf}
  ; Unchecked (or silent uninstall/update): %APPDATA%\Vertex data is
  ; preserved on purpose, so reinstalling restores everything.
  ; App files, shortcuts, registry keys and the uninstall entry are
  ; removed by electron-builder's uninstall section itself.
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
