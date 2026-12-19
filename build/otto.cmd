@echo off
rem Otto CLI for the installed app: runs the agent in this terminal on Otto's own runtime.
rem Add this folder (the app's "resources" folder) to PATH to type `otto` anywhere.
setlocal
set ELECTRON_RUN_AS_NODE=1
"%~dp0..\Otto.exe" "%~dp0app.asar\dist-electron\electron\cli.js" %*
