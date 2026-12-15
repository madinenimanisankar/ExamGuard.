; ExamGuard Desktop Companion Agent — Inno Setup 6 Installer Script
; Per-user installation (no Administrator prompt required for candidates).
; Build after `npm run build:exe`: iscc agent/installer/examguard-agent.iss

#define MyAppName "ExamGuard Desktop Companion Agent"
#define MyAppVersion "2.0.0"
#define MyAppPublisher "ExamGuard"
#define MyAppExeName "examguard-agent.exe"

[Setup]
AppId={{8E92D6D1-2F93-4F8A-8F6B-0F2C2B101100}
AppName={#MyAppName}
AppVersion={#MyAppVersion}
AppPublisher={#MyAppPublisher}
DefaultDirName={localappdata}\ExamGuardAgent
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
CloseApplications=force
OutputDir=..\dist
OutputBaseFilename=ExamGuard-Agent-Setup
Compression=lzma2
SolidCompression=yes
WizardStyle=modern

[Files]
Source: "..\dist\{#MyAppExeName}"; DestDir: "{app}"; Flags: ignoreversion

[Registry]
; Register examguard:// deep-link protocol handler
Root: HKCU; Subkey: "Software\Classes\examguard"; ValueType: string; ValueName: ""; ValueData: "URL:ExamGuard Companion Protocol"; Flags: uninsdeletekey
Root: HKCU; Subkey: "Software\Classes\examguard"; ValueType: string; ValueName: "URL Protocol"; ValueData: ""; Flags: uninsdeletekey
Root: HKCU; Subkey: "Software\Classes\examguard\shell\open\command"; ValueType: string; ValueName: ""; ValueData: """{app}\{#MyAppExeName}"" ""%1"""; Flags: uninsdeletekey
; Register Windows Startup so 127.0.0.1:47123 listens idly before exams
Root: HKCU; Subkey: "Software\Microsoft\Windows\CurrentVersion\Run"; ValueType: string; ValueName: "ExamGuardAgent"; ValueData: """{app}\{#MyAppExeName}"" --background"; Flags: uninsdeletevalue

[Run]
Filename: "{app}\{#MyAppExeName}"; Parameters: "--background"; Flags: nowait runhidden skipifdoesntexist

[UninstallRun]
Filename: "taskkill"; Parameters: "/F /IM {#MyAppExeName}"; Flags: runhidden skipifdoesntexist
