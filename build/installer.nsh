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
!else
  Var unHasChatFiles
  Var unChatProfile
  Var unChatTargetBase
  Var unChatDest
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

# Real uninstall (not an update): move any legacy <install folder>\otto_worktrees into
# %USERPROFILE%\Otto before RMDir /r $INSTDIR wipes the install folder, without overwriting
# anything already there.
!ifdef BUILD_UNINSTALLER
!macro customUnInstall
  ${ifNot} ${isUpdated}
    !insertmacro saveChatFoldersOnUninstall
  ${endIf}
!macroend

!macro saveChatFoldersOnUninstall
  # Only preserve when otto_worktrees exists and actually contains files or subfolders.
  StrCpy $unHasChatFiles "0"
  ${if} ${FileExists} "$INSTDIR\otto_worktrees\*.*"
    ClearErrors
    FindFirst $R1 $R2 "$INSTDIR\otto_worktrees\*.*"
    ${ifNot} ${Errors}
      ${do}
        ${if} $R2 == ""
          ${break}
        ${endIf}
        ${if} $R2 != "."
        ${andIf} $R2 != ".."
          StrCpy $unHasChatFiles "1"
          ${break}
        ${endIf}
        FindNext $R1 $R2
      ${loop}
      FindClose $R1
    ${endIf}
    ClearErrors
  ${endIf}

  ${if} $unHasChatFiles == "1"
    # Prefer USERPROFILE (matches Node's os.homedir()), falling back to NSIS $PROFILE.
    ReadEnvStr $unChatProfile "USERPROFILE"
    ${if} $unChatProfile == ""
      StrCpy $unChatProfile "$PROFILE"
    ${endIf}
    StrCpy $R4 $unChatProfile 1 -1
    ${if} $R4 == "\"
      StrCpy $unChatProfile $unChatProfile -1
    ${endIf}
    StrCpy $unChatTargetBase "$unChatProfile\Otto"

    # Guard against the edge case where the user installed Otto directly into %USERPROFILE%\Otto
    # (or an ancestor of it): saving inside $INSTDIR would immediately be deleted by RMDir /r $INSTDIR.
    StrCpy $R3 "$INSTDIR"
    StrCpy $R4 $R3 1 -1
    ${if} $R4 == "\"
      StrCpy $R3 $R3 -1
    ${endIf}
    StrLen $R4 $R3
    StrCpy $R5 "$unChatTargetBase" $R4
    ${if} $R5 == $R3
      StrCpy $R6 "$unChatTargetBase" 1 $R4
      ${if} $R6 == ""
      ${orIf} $R6 == "\"
        StrCpy $unChatTargetBase "$unChatProfile"
      ${endIf}
    ${endIf}

    CreateDirectory "$unChatTargetBase"
    StrCpy $unChatDest "$unChatTargetBase\otto_worktrees"
    ${if} ${FileExists} "$unChatDest"
    ${orIf} ${FileExists} "$unChatDest\*.*"
      # Never overwrite an existing otto_worktrees folder (or file) in %USERPROFILE%\Otto.
      System::Call 'kernel32::GetTickCount()i.r0'
      StrCpy $R1 0
      ${do}
        StrCpy $unChatDest "$unChatTargetBase\otto_worktrees-saved-$0-$R1"
        ${ifNot} ${FileExists} "$unChatDest"
        ${andIfNot} ${FileExists} "$unChatDest\*.*"
          ${break}
        ${endIf}
        IntOp $R1 $R1 + 1
      ${loop}
    ${endIf}

    # Release any working-directory handle inside $INSTDIR before moving.
    SetOutPath $TEMP

    # Same drive: atomic Rename with retries. Different drive: CopyFiles first, abort on error.
    StrCpy $R2 "$INSTDIR" 2
    StrCpy $R3 "$unChatDest" 2
    ${if} $R2 == $R3
      StrCpy $R1 0
      ${do}
        ClearErrors
        Rename "$INSTDIR\otto_worktrees" "$unChatDest"
        ${ifNot} ${Errors}
          ${break}
        ${endIf}
        IntOp $R1 $R1 + 1
        ${if} $R1 >= 5
          MessageBox MB_OK|MB_ICONSTOP "Otto was not uninstalled, because files from your chats are in use and uninstalling now would delete them.$\r$\n$\r$\nClose any program using this folder, then try again:$\r$\n$INSTDIR\otto_worktrees" /SD IDOK
          SetErrorLevel 2
          Quit
        ${endIf}
        Sleep 1000
      ${loop}
    ${else}
      CreateDirectory "$unChatDest"
      ClearErrors
      CopyFiles /SILENT "$INSTDIR\otto_worktrees\*.*" "$unChatDest"
      ${if} ${Errors}
        MessageBox MB_OK|MB_ICONSTOP "Otto was not uninstalled, because files from your chats could not be copied to:$\r$\n$unChatDest$\r$\n$\r$\nYour original files are untouched in:$\r$\n$INSTDIR\otto_worktrees" /SD IDOK
        SetErrorLevel 2
        Quit
      ${endIf}
    ${endIf}

    ${IfNot} ${Silent}
      MessageBox MB_OK|MB_ICONINFORMATION "Files from your older Otto chats were kept here:$\r$\n$unChatDest" /SD IDOK
    ${EndIf}
    ClearErrors
  ${endIf}
!macroend
!endif
