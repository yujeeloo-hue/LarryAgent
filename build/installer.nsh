; Larry Agent — Windows installer extensions.
;
; 1. DPI: the stock NSIS stub has no DPI-awareness declaration, so Windows
;    enlarges the whole wizard as a low-resolution bitmap on high-DPI displays.
; 2. Optional developer components: Dev Mode leans on external toolchains a
;    normal install does not ship (clangd for C++ navigation, MSVC + Windows
;    SDK to compile C++/Unreal targets, .NET SDK for managed Unreal projects,
;    Node.js for JS/TypeScript projects, Git for the Changes panel, the VC++
;    runtime for third-party tools). One page asks once; the selected installs
;    then run in a console window after the app files are in place. Nothing is
;    installed without an explicit checkbox.

!include "LogicLib.nsh"
!include "nsDialogs.nsh"

!macro customHeader
  ManifestDPIAware true
!macroend

; The uninstaller build compiles this file too, but has no pages and no install
; section — keep the dependency page installer-only.
!ifndef BUILD_UNINSTALLER

Var DepsDialog
Var DepsClangd
Var DepsDotnet
Var DepsBuildTools
Var DepsNode
Var DepsGit
Var DepsVcRedist
Var DepsMask
Var DetectedClangd
Var DetectedDotnet
Var DetectedBuildTools
Var DetectedNode
Var DetectedGit
Var DetectedVcRedist
Var DepsCmdPath

; Only boxes the user ticked are installed. Detected tools start unticked, so a
; plain "Next" never reinstalls or touches what the PC already has; ticking one
; explicitly still works (winget then repairs/upgrades it).
!macro DEP_PICK CONTROL BIT
  StrCpy $0 "0"
  ${NSD_GetState} ${CONTROL} $0
  ${If} $0 == ${BST_CHECKED}
    IntOp $DepsMask $DepsMask | ${BIT}
  ${EndIf}
!macroend

; One dependency row: the checkbox text says whether the tool is already there,
; and the box itself is always created unticked.
!macro DEP_ROW CONTROL DETECTED X Y W LABEL
  StrCpy $0 "${LABEL}"
  ${If} ${DETECTED} == "1"
    StrCpy $0 "${LABEL} — installed"
  ${EndIf}
  ${NSD_CreateCheckbox} ${X} ${Y} ${W} 10u "$0"
  Pop ${CONTROL}
!macroend

; One winget step in the generated script (bit 1, 2, 8, 16, 32).
!macro WINGET_CMD BIT ID
  IntOp $2 $DepsMask & ${BIT}
  ${If} $2 != "0"
    FileWrite $1 "echo.$\r$\n"
    FileWrite $1 "echo === ${ID} ===$\r$\n"
    FileWrite $1 "winget install --id ${ID} --exact --source winget --accept-source-agreements --accept-package-agreements$\r$\n"
  ${EndIf}
!macroend

; The page and its functions are declared from a macro: this file is included
; before the stock script registers its plugin directories, so plugin calls
; (StdUtils via ${isUpdated}, nsExec) may only be parsed at the insertion point.
!macro DepsDeclarePage

; Each probe records "1" when the toolchain is already usable. The page then
; labels that row "installed" and leaves it unticked: an existing toolchain is
; never reinstalled behind the user's back by the default choice.
; Probes cover per-machine installs, per-user installs (winget user scope) and
; anything already on PATH.
Function DetectDependencies
  StrCpy $DetectedClangd "0"
  StrCpy $DetectedDotnet "0"
  StrCpy $DetectedBuildTools "0"
  StrCpy $DetectedNode "0"
  StrCpy $DetectedGit "0"
  StrCpy $DetectedVcRedist "0"

  ${If} ${FileExists} "$PROGRAMFILES64\LLVM\bin\clangd.exe"
    StrCpy $DetectedClangd "1"
  ${ElseIf} ${FileExists} "$PROGRAMFILES32\LLVM\bin\clangd.exe"
    StrCpy $DetectedClangd "1"
  ${ElseIf} ${FileExists} "$LOCALAPPDATA\Programs\LLVM\bin\clangd.exe"
    StrCpy $DetectedClangd "1"
  ${Else}
    SearchPath $0 "clangd.exe"
    ${If} $0 != ""
      StrCpy $DetectedClangd "1"
    ${EndIf}
  ${EndIf}

  ${If} ${FileExists} "$PROGRAMFILES64\dotnet\dotnet.exe"
    StrCpy $DetectedDotnet "1"
  ${ElseIf} ${FileExists} "$PROGRAMFILES32\dotnet\dotnet.exe"
    StrCpy $DetectedDotnet "1"
  ${ElseIf} ${FileExists} "$LOCALAPPDATA\Microsoft\dotnet\dotnet.exe"
    StrCpy $DetectedDotnet "1"
  ${Else}
    SearchPath $0 "dotnet.exe"
    ${If} $0 != ""
      StrCpy $DetectedDotnet "1"
    ${EndIf}
  ${EndIf}

  ${If} ${FileExists} "$PROGRAMFILES64\nodejs\node.exe"
    StrCpy $DetectedNode "1"
  ${ElseIf} ${FileExists} "$PROGRAMFILES32\nodejs\node.exe"
    StrCpy $DetectedNode "1"
  ${ElseIf} ${FileExists} "$LOCALAPPDATA\Programs\nodejs\node.exe"
    StrCpy $DetectedNode "1"
  ${Else}
    SearchPath $0 "node.exe"
    ${If} $0 != ""
      StrCpy $DetectedNode "1"
    ${EndIf}
  ${EndIf}

  ${If} ${FileExists} "$PROGRAMFILES64\Git\cmd\git.exe"
    StrCpy $DetectedGit "1"
  ${ElseIf} ${FileExists} "$PROGRAMFILES32\Git\cmd\git.exe"
    StrCpy $DetectedGit "1"
  ${ElseIf} ${FileExists} "$LOCALAPPDATA\Programs\Git\cmd\git.exe"
    StrCpy $DetectedGit "1"
  ${Else}
    SearchPath $0 "git.exe"
    ${If} $0 != ""
      StrCpy $DetectedGit "1"
    ${EndIf}
  ${EndIf}

  ; The x64 VC++ 2015-2022 runtime drops vcruntime140_1.dll into system32.
  ${If} ${FileExists} "$SYSDIR\vcruntime140_1.dll"
    StrCpy $DetectedVcRedist "1"
  ${EndIf}

  ; MSVC: ask vswhere (shipped by every VS 2017+ installer) for the C++ tools.
  ${If} ${FileExists} "$PROGRAMFILES32\Microsoft Visual Studio\Installer\vswhere.exe"
    nsExec::ExecToStack '"$PROGRAMFILES32\Microsoft Visual Studio\Installer\vswhere.exe" -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath'
    Pop $0
    Pop $1
    ${If} $0 == "0"
    ${AndIf} $1 != ""
      StrCpy $DetectedBuildTools "1"
    ${EndIf}
  ${EndIf}
FunctionEnd

Function DepsPageCreate
  ${If} ${Silent}
    Abort
  ${EndIf}
  ${If} ${isUpdated}
    Abort
  ${EndIf}

  Call DetectDependencies

  !insertmacro MUI_HEADER_TEXT \
    "Optional development components" \
    "Dev Mode uses these external tools. Select the ones still missing."

  nsDialogs::Create 1018
  Pop $DepsDialog
  ${If} $DepsDialog == error
    Abort
  ${EndIf}

  ${NSD_CreateLabel} 0 0 100% 22u "Tools already found on this PC are marked installed and left unticked. Anything you tick installs after the app, in a console window (winget); needs internet, and the C++ toolchain is the large download."
  Pop $0

  ; Rows stay unticked either way: detected tools are informational, so the
  ; default "Next" never queues a reinstall of something already present.
  !insertmacro DEP_ROW $DepsClangd $DetectedClangd 0 28u 48% "clangd (LLVM)"
  !insertmacro DEP_ROW $DepsDotnet $DetectedDotnet 0 44u 48% ".NET SDK 8"
  !insertmacro DEP_ROW $DepsBuildTools $DetectedBuildTools 0 60u 48% "VS Build Tools (MSVC)"
  !insertmacro DEP_ROW $DepsNode $DetectedNode 52% 28u 48% "Node.js LTS"
  !insertmacro DEP_ROW $DepsGit $DetectedGit 52% 44u 48% "Git"
  !insertmacro DEP_ROW $DepsVcRedist $DetectedVcRedist 52% 60u 48% "VC++ 2015-2022 (x64)"

  ${NSD_CreateLabel} 0 76u 100% 16u "clangd: C++ navigation · VS Build Tools: MSVC + Windows SDK for C++ and Unreal · .NET: managed Unreal projects · Node: JS/TS and Electron projects · Git: Changes panel. Electron itself ships with each project (npm i -D electron)."
  Pop $0

  nsDialogs::Show
FunctionEnd

Function DepsPageLeave
  StrCpy $DepsMask "0"
  !insertmacro DEP_PICK $DepsClangd 1
  !insertmacro DEP_PICK $DepsDotnet 2
  !insertmacro DEP_PICK $DepsBuildTools 4
  !insertmacro DEP_PICK $DepsNode 8
  !insertmacro DEP_PICK $DepsGit 16
  !insertmacro DEP_PICK $DepsVcRedist 32
FunctionEnd

Page custom DepsPageCreate DepsPageLeave

!macroend ; DepsDeclarePage

!macro customPageAfterChangeDir
  !insertmacro DepsDeclarePage
!macroend

; --- install -----------------------------------------------------------------
; One .cmd with the selected winget calls, opened in a console window: the
; installer never blocks on a multi-GB download and the user watches progress.
!macro customInstall
  ${ifNot} ${Silent}
  ${andIfNot} ${isUpdated}
    ${If} $DepsMask != "0"
      StrCpy $DepsCmdPath "$TEMP\larry-agent-dependencies.cmd"
      Delete "$DepsCmdPath"
      FileOpen $1 "$DepsCmdPath" w
      FileWrite $1 "@echo off$\r$\n"
      FileWrite $1 "chcp 65001 >nul$\r$\n"
      FileWrite $1 "title Larry Agent - optional components$\r$\n"
      FileWrite $1 "echo Installing the components selected during setup.$\r$\n"
      FileWrite $1 "echo Keep this window open until every step finished.$\r$\n"

      !insertmacro WINGET_CMD 1 "LLVM.LLVM"
      !insertmacro WINGET_CMD 2 "Microsoft.DotNet.SDK.8"
      IntOp $2 $DepsMask & 4
      ${If} $2 != "0"
        FileWrite $1 "echo.$\r$\n"
        FileWrite $1 "echo === Microsoft.VisualStudio.2022.BuildTools ===$\r$\n"
        FileWrite $1 'winget install --id Microsoft.VisualStudio.2022.BuildTools --exact --source winget --accept-source-agreements --accept-package-agreements --override "--wait --passive --norestart --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended"$\r$\n'
      ${EndIf}
      !insertmacro WINGET_CMD 8 "OpenJS.NodeJS.LTS"
      !insertmacro WINGET_CMD 16 "Git.Git"
      !insertmacro WINGET_CMD 32 "Microsoft.VCRedist.2015+.x64"

      FileWrite $1 "echo.$\r$\n"
      FileWrite $1 "echo Finished. Restart Larry Agent so Dev Mode picks the new tools up.$\r$\n"
      FileWrite $1 "pause$\r$\n"
      FileClose $1
      ExecShell "open" "$SYSDIR\cmd.exe" '/c ""$DepsCmdPath""'
    ${EndIf}
  ${endIf}
!macroend

!endif ; BUILD_UNINSTALLER
