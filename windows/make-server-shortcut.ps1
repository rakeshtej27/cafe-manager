# Creates a "Cafe Server" shortcut on the desktop that uses the cafe icon (run from the project folder: right-click > Run with PowerShell).
$root = Split-Path -Parent $PSScriptRoot
$ws = New-Object -ComObject WScript.Shell
$lnk = $ws.CreateShortcut((Join-Path ([Environment]::GetFolderPath('Desktop')) 'Cafe Server.lnk'))
$lnk.TargetPath = Join-Path $root 'Start-Server-App.bat'
$lnk.WorkingDirectory = $root
$lnk.IconLocation = (Join-Path $root 'build-assets\icon.ico')
$lnk.WindowStyle = 7
$lnk.Save()
Write-Host 'Shortcut "Cafe Server" created on the desktop.'
