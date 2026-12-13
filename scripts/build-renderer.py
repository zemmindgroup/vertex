#!/usr/bin/env python3
"""Build renderer/index.html from the approved design export.

The design stays the single source of UI truth. This script applies small,
explicit patches that (a) expose design internals to renderer/adapter.js and
(b) route mock behaviours to the real Electron backend when present.
Re-run after every new design export:
    python3 scripts/build-renderer.py [path-to-design.html]
"""
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
SRC = pathlib.Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT.parent / "vertex-software-design" / "vertex-software-design.html"
OUT = ROOT / "renderer" / "index.html"

html = SRC.read_text(encoding="utf-8")
patches = []


def patch(name, old, new, count=1):
    global html
    if old not in html:
        raise SystemExit(f"PATCH FAILED (design changed?): {name}\n  looking for: {old[:120]!r}")
    html = html.replace(old, new, count)
    patches.append(name)


# 1. Expose design internals to the desktop adapter, just before init().
patch(
    "expose-hooks",
    "init();\n</script>",
    """window.__vertexDesign={providers:providers,state:state,projects:projects,extensions:extensions,
 toast:toast,esc:esc,refreshModelLabel:refreshModelLabel,renderSettingsPage:renderSettingsPage,
 openSettings:openSettings,openPanel:openPanel,renderSidebar:renderSidebar,renderCompTop:renderCompTop,
 applyThemeVars:applyThemeVars,applyFont:applyFont,applyFontSize:applyFontSize,
 enabledModels:enabledModels,currentModel:currentModel,iconImg:iconImg,fileIconName:fileIconName,
 folderRow:folderRow,fileRow:fileRow,codePreviewHTML:codePreviewHTML,formatBytes:formatBytes,
 brandIconHTML:brandIconHTML,detectLang:detectLang,syncWinMax:syncWinMax,
 hideLogin:hideLogin,conversations:conversations,goHome:goHome};
init();
</script>
<script src="adapter.js"></script>""",
)

# 2. Real chat instead of the mock agent reply (desktop only).
patch(
    "real-chat",
    """    var holder=document.createElement("div");holder.innerHTML=agentReplyHTML(text);
    th.appendChild(holder.firstChild);""",
    """    var holder=document.createElement("div");
    if(window.__vertexRealChat){holder.innerHTML='<div class="agent-msg">Thinking…</div>';th.appendChild(holder);
      window.__vertexRealChat(text,holder,lang);}
    else{holder.innerHTML=agentReplyHTML(text);th.appendChild(holder.firstChild);}""",
)

# 3. Real files tree / preview (desktop only).
patch(
    "real-files-tree",
    "function filesHTML(){\n  return '<div class=\"tree\">'",
    "function filesHTML(){\n  if(window.__vertexFilesHTML)return window.__vertexFilesHTML();\n  return '<div class=\"tree\">'",
)
patch(
    "real-file-open",
    "function openFileInPanel(path){\n  var rp=$(\"#rpanel\");",
    "function openFileInPanel(path){\n  var rp=$(\"#rpanel\");\n  if(window.__vertexOpenFile){window.__vertexOpenFile(path,rp);return}",
)

# 4. Real terminal (desktop only).
patch(
    "real-terminal-html",
    "function terminalHTML(){\n  return '<div class=\"term\">",
    "function terminalHTML(){\n  if(window.__vertexTerminalHTML)return window.__vertexTerminalHTML();\n  return '<div class=\"term\">",
)
patch(
    "real-terminal-run",
    """    var res=document.createElement("div");
    if(cmd==="help")""",
    """    if(window.__vertexTerminal){window.__vertexTerminal(cmd,out,rp);return}
    var res=document.createElement("div");
    if(cmd==="help")""",
)

# 5. MCP Add -> website login -> Allow -> connected (desktop only).
patch(
    "mcp-connect-flow",
    """function installExt(e){
  e.installed=true;e.setupRequired=false;""",
    """function installExt(e){
  if(window.__vertexMcpConnect&&e.mcp&&!e.connected){
    window.__vertexMcpConnect(e,function(){installExtReal(e);if(window.__vertexRefreshCust)window.__vertexRefreshCust()});
    return;
  }
  installExtReal(e);
}
function installExtReal(e){
  e.installed=true;e.setupRequired=false;""",
)
patch(
    "mcp-remove-persist",
    """function removeExt(e){
  e.installed=false;e.connected=false;e.setupRequired=false;e.expanded=false;""",
    """function removeExt(e){
  if(window.__vertexMcpRemove)window.__vertexMcpRemove(e);
  e.installed=false;e.connected=false;e.setupRequired=false;e.expanded=false;""",
)

# 6. Sign-out clears the persisted mock login.
patch(
    "signout-persist",
    """function signOut(){
  closeMenu();closeColorPicker();closeOverlay();""",
    """function signOut(){
  if(window.__vertexSignOut)window.__vertexSignOut();
  closeMenu();closeColorPicker();closeOverlay();""",
)

OUT.write_text(html, encoding="utf-8")
print(f"Wrote {OUT} ({len(html)/1e6:.2f} MB) with patches: {', '.join(patches)}")
