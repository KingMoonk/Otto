# Installed versions up to 1.1.0 kept each new chat's folder in <install folder>\otto_worktrees.
# An update removes the old version by deleting the whole install folder, and the user's files with
# it. So the folder is moved next to the install folder before that, and put back afterwards at the
# same path, because saved chats and git worktrees point at it.
# Newer versions keep chat folders in %USERPROFILE%\Otto (electron/chatWorktrees.ts).

!include "getProcessInfo.nsh"
Var pid

!ifndef BUILD_UNINSTALLER
  Var chatFoldersHome
  Var chatFoldersKept
!endif

# electron-builder runs this once Otto is closed and before it removes the old version.
!macro customCheckAppRunning
  !insertmacro IS_POWERSHELL_AVAILABLE
  !insertmacro _CHECK_APP_RUNNING
  !ifndef BUILD_UNINSTALLER
    !insertmacro keepChatFolders
  !endif
!macroend

!macro keepChatFolders
  # The old version's folder, which is not $INSTDIR when the user picked a new one.
  ReadRegStr $chatFoldersHome SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" InstallLocation
  ${if} $chatFoldersHome == ""
    StrCpy $chatFoldersHome "$INSTDIR"
  ${endIf}
  StrCpy $chatFoldersKept "$chatFoldersHome.otto_worktrees"

  ${if} ${FileExists} "$chatFoldersHome\otto_worktrees\*.*"
    StrCpy $R0 "$chatFoldersKept"
    ${if} ${FileExists} "$chatFoldersKept\*.*"
      # An earlier install stopped halfway and left its copy: keep both.
      System::Call 'kernel32::GetTickCount()i.r0'
      StrCpy $R0 "$chatFoldersKept\recovered-$0"
    ${endIf}

    # A terminal that Otto just closed can hold the folder for a moment.
    StrCpy $R1 0
    ${do}
      ClearErrors
      Rename "$chatFoldersHome\otto_worktrees" "$R0"
      ${ifNot} ${Errors}
        ${break}
      ${endIf}
      IntOp $R1 $R1 + 1
      ${if} $R1 >= 5
        MessageBox MB_OK|MB_ICONSTOP "Otto was not updated, because files from your chats are in use and updating now would delete them.$\r$\n$\r$\nClose any program using this folder, then try again:$\r$\n$chatFoldersHome\otto_worktrees" /SD IDOK
        SetErrorLevel 2
        Quit
      ${endIf}
      Sleep 1000
    ${loop}
  ${endIf}
  ClearErrors
!macroend

!macro customInstall
  ${if} $chatFoldersKept != ""
  ${andIf} ${FileExists} "$chatFoldersKept\*.*"
    CreateDirectory "$chatFoldersHome"
    ClearErrors
    Rename "$chatFoldersKept" "$chatFoldersHome\otto_worktrees"
    ${if} ${Errors}
      MessageBox MB_OK|MB_ICONEXCLAMATION "Files from your older chats are safe, but could not be put back. They are here:$\r$\n$chatFoldersKept" /SD IDOK
    ${endIf}
    ClearErrors
  ${endIf}
!macroend
