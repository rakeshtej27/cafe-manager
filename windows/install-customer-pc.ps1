<#
.SYNOPSIS
  Turns a Windows 10/11 PC into a locked-down cafe customer PC.
  Run in an ELEVATED PowerShell (Run as administrator), from the folder you copied to the PC.

.DESCRIPTION
  - Creates a standard local user (default "cafeuser") with no way to change its password.
  - Replaces that user's shell (Explorer) with the cafe client, restarted automatically if it exits.
  - Blocks Task Manager, Registry Editor, cmd, Run, Control Panel, drive browsing, Win-key shortcuts,
    sticky-keys popups and Ctrl+Alt+Del extras for that user only. Your admin account is untouched.
  - Makes the client folder read-only for the customer user, so they cannot edit its config or code.
  - Staff mode: creates a local administrator account (default "cafestaff") and turns off UAC prompts for administrators, so
    staff who sign in on the lock screen ("Staff sign-in") get a full desktop with no restrictions and no per-task prompts.
    The customer account is a standard user and is not affected. Skip with -NoStaffAccount.
  - Optional: block USB storage (-BlockUsb) and sign in automatically (-AutoLogon).

  Everything it changes is recorded in lockdown-state.json so uninstall-customer-pc.ps1 can undo it.

.EXAMPLE
  .\install-customer-pc.ps1 -ClientPath C:\CafeClient -AutoLogon -BlockUsb -KeyBlock
  (-KeyBlock needs AutoHotkey v2; add -BlockAltTab to block Alt+Tab as well)
#>
param(
  [string]$ClientPath = 'C:\CafeClient',
  [string]$CustomerUser = 'cafeuser',
  [switch]$AutoLogon,
  [switch]$BlockUsb,
  [switch]$KeyBlock,
  [switch]$BlockAltTab,
  [string]$StaffUser = 'cafestaff',
  [switch]$NoStaffAccount,
  [string]$StaffPassword = '',
  [string]$LancacheDns = ''
)
$ErrorActionPreference = 'Stop'

if (-not ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  throw 'Run this script as Administrator.'
}
$exeClient = Join-Path $ClientPath 'CafeClient.exe'
$electron = Join-Path $ClientPath 'node_modules\electron\dist\electron.exe'
$clientDir = Join-Path $ClientPath 'client'
if (Test-Path $exeClient) {
  # portable CafeClient.exe: config.json and ca.pem sit next to it
  if (-not (Test-Path (Join-Path $ClientPath 'config.json'))) { throw 'config.json is missing next to CafeClient.exe. Run Setup-Client.bat first.' }
  $clientDir = $ClientPath
} else {
  if (-not (Test-Path $electron))  { throw "Neither CafeClient.exe nor Electron ($electron) was found in $ClientPath. Copy CafeClient.exe there, or copy the project and run 'npm install'." }
  if (-not (Test-Path (Join-Path $clientDir 'main.js'))) { throw "client\main.js not found in $ClientPath." }
  if (-not (Test-Path (Join-Path $clientDir 'config.json'))) { throw 'client\config.json is missing. Run Setup-Client.bat first.' }
}
if ($env:USERNAME -eq $CustomerUser) { throw "Run this from your admin account, not from $CustomerUser." }

Write-Host "`nThis will lock down this PC for customers. Keep a separate administrator account for yourself." -ForegroundColor Yellow
if ((Read-Host "Type YES to continue") -ne 'YES') { return }

$state = @{ created = (Get-Date).ToString('s'); customerUser = $CustomerUser; clientPath = $ClientPath; createdUser = $false; usbstorStart = $null; autologon = $null; keyblock = $false }

# 1. Launcher: restarts the client if it ever exits, so the customer never sees a bare desktop
$ahkLine = ''
if ($KeyBlock -or $BlockAltTab) {
  $ahk = @("$env:ProgramFiles\AutoHotkey\v2\AutoHotkey64.exe", "$env:ProgramFiles\AutoHotkey\v2\AutoHotkey.exe") | Where-Object { Test-Path $_ } | Select-Object -First 1
  if (-not $ahk) { throw 'AutoHotkey v2 is not installed. Install it from https://www.autohotkey.com (v2.0) and run this again, or leave out -KeyBlock.' }
  $script = Join-Path $ClientPath 'windows\keyblock.ahk'
  if (-not (Test-Path $script)) { throw "windows\keyblock.ahk not found in $ClientPath." }
  $extra = if ($BlockAltTab) { ' /blockalttab' } else { '' }
  $ahkLine = "sh.Run """"""$ahk"""" """"$script""""$extra"", 0, False"
  $state.keyblock = $true
}
$runCmd = if (Test-Path $exeClient) { '"""' + $exeClient + '"""' } else { '"""' + $electron + '"" ""' + $clientDir + '"""' }
$vbs = @"
Set sh = CreateObject("WScript.Shell")
sh.CurrentDirectory = "$clientDir"
$ahkLine
Do
  sh.Run $runCmd, 1, True
  WScript.Sleep 1500
Loop
"@
Set-Content -Path (Join-Path $ClientPath 'launch.vbs') -Value $vbs -Encoding ASCII

# 1b. Staff account for "Staff sign-in" on the lock screen: a normal local administrator with a full desktop
if (-not $NoStaffAccount) {
  $su = Get-LocalUser -Name $StaffUser -ErrorAction SilentlyContinue
  Write-Host "`nStaff sign-in on the lock screen needs only the cafe staff login. The desktop itself runs as the local administrator account $StaffUser." -ForegroundColor Yellow
  Write-Host "Use the SAME password you saved in the manager console (Setup > Permissions > Staff desktop on Windows PCs)." -ForegroundColor Yellow
  if ($StaffPassword) { $p1 = ConvertTo-SecureString $StaffPassword -AsPlainText -Force }
  else {
    do {
      $p1 = Read-Host "Windows password for $StaffUser (4+ characters)" -AsSecureString
      $p2 = Read-Host 'Repeat it' -AsSecureString
      $a = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($p1))
      $b = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($p2))
      $ok = ($a -eq $b) -and ($a.Length -ge 4); if (-not $ok) { Write-Host 'They differ or are too short. Try again.' -ForegroundColor Red }
    } until ($ok)
  }
  if (-not $su) {
    New-LocalUser -Name $StaffUser -Password $p1 -FullName 'Cafe staff' -Description 'Staff mode desktop (administrator)' -PasswordNeverExpires | Out-Null
    Add-LocalGroupMember -Group 'Administrators' -Member $StaffUser
    $state.staffCreated = $true
    Write-Host "Created administrator account $StaffUser" -ForegroundColor Green
  } else {
    Set-LocalUser -Name $StaffUser -Password $p1 -PasswordNeverExpires $true
    Enable-LocalUser -Name $StaffUser -ErrorAction SilentlyContinue
    if (-not (Get-LocalGroupMember -SID S-1-5-32-544 -ErrorAction SilentlyContinue | Where-Object { $_.Name -like "*\$StaffUser" })) { Add-LocalGroupMember -Group 'Administrators' -Member $StaffUser }
    Write-Host "Staff account $StaffUser already existed; its password was set to the one you entered." -ForegroundColor Green
  }
  $state.staffUser = $StaffUser
  # No UAC prompts for administrators: staff mode must not ask for permission on every task. Standard users (customers) are unaffected.
  $sys = 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System'
  $state.consentPrev = (Get-ItemProperty $sys -Name ConsentPromptBehaviorAdmin -ErrorAction SilentlyContinue).ConsentPromptBehaviorAdmin
  $state.secureDesktopPrev = (Get-ItemProperty $sys -Name PromptOnSecureDesktop -ErrorAction SilentlyContinue).PromptOnSecureDesktop
  Set-ItemProperty $sys -Name ConsentPromptBehaviorAdmin -Value 0 -Type DWord
  Set-ItemProperty $sys -Name PromptOnSecureDesktop -Value 0 -Type DWord
  # staff mode starts the desktop through the Secondary Logon service
  Set-Service -Name seclogon -StartupType Manual -ErrorAction SilentlyContinue; Start-Service seclogon -ErrorAction SilentlyContinue
  # tell the client the account name if it is not the default
  foreach ($cj in @((Join-Path $ClientPath 'config.json'), (Join-Path $clientDir 'config.json'))) {
    if (Test-Path $cj) { try { $c = Get-Content $cj -Raw | ConvertFrom-Json; $c | Add-Member -NotePropertyName staffAccount -NotePropertyValue $StaffUser -Force; $c | ConvertTo-Json | Set-Content $cj -Encoding UTF8 } catch {} }
  }
}

# 2. Customer account
$pwPlain = $null
$user = Get-LocalUser -Name $CustomerUser -ErrorAction SilentlyContinue
if (-not $user) {
  Add-Type -AssemblyName System.Web
  $pwPlain = [System.Web.Security.Membership]::GeneratePassword(20, 4)
  $user = New-LocalUser -Name $CustomerUser -Password (ConvertTo-SecureString $pwPlain -AsPlainText -Force) `
    -FullName 'Cafe customer' -Description 'Locked-down customer account' -PasswordNeverExpires -UserMayNotChangePassword
  Add-LocalGroupMember -Group 'Users' -Member $CustomerUser -ErrorAction SilentlyContinue
  $state.createdUser = $true
  Write-Host "Created user $CustomerUser" -ForegroundColor Green
} else {
  Write-Host "User $CustomerUser already exists; reusing it." -ForegroundColor Yellow
}
if ((Get-LocalGroupMember -Group 'Administrators' -ErrorAction SilentlyContinue | Where-Object { $_.Name -like "*\$CustomerUser" })) {
  throw "$CustomerUser is an administrator. Remove it from Administrators first; lockdown does not protect admin accounts."
}

# 3. Create the profile now so its registry hive exists
Add-Type -TypeDefinition @"
using System; using System.Runtime.InteropServices; using System.Text;
public static class Prof {
  [DllImport("userenv.dll", CharSet=CharSet.Unicode)] public static extern int CreateProfile(string sid, string user, StringBuilder path, uint size);
}
"@
$sb = New-Object System.Text.StringBuilder 260
$hr = [Prof]::CreateProfile($user.SID.Value, $CustomerUser, $sb, 260)
if ($hr -ne 0 -and $hr -ne -2147024713) { throw "Could not create the profile (0x{0:X8})." -f $hr }
$profile = (Get-CimInstance Win32_UserProfile | Where-Object { $_.SID -eq $user.SID.Value }).LocalPath
$hive = Join-Path $profile 'NTUSER.DAT'
if (-not (Test-Path $hive)) { throw "Profile hive not found at $hive." }

# 4. Per-user restrictions (written into the customer's own registry hive)
$key = 'HKU\CafeCustomerHive'
reg load $key $hive | Out-Null
try {
  function RegSet($path, $name, $type, $value) { reg add "$key\$path" /v $name /t $type /d $value /f | Out-Null }
  $pol = 'Software\Microsoft\Windows\CurrentVersion\Policies'
  RegSet "$pol\System"   DisableTaskMgr        REG_DWORD 1
  RegSet "$pol\System"   DisableRegistryTools  REG_DWORD 1
  RegSet "$pol\System"   DisableLockWorkstation REG_DWORD 1
  RegSet "$pol\System"   DisableChangePassword REG_DWORD 1
  RegSet "$pol\Explorer" NoRun                 REG_DWORD 1
  RegSet "$pol\Explorer" NoControlPanel        REG_DWORD 1
  RegSet "$pol\Explorer" NoDrives              REG_DWORD 67108863
  RegSet "$pol\Explorer" NoViewOnDrive         REG_DWORD 67108863
  RegSet "$pol\Explorer" NoWinKeys             REG_DWORD 1
  RegSet "$pol\Explorer" NoFind                REG_DWORD 1
  RegSet 'Software\Policies\Microsoft\Windows\System' DisableCMD REG_DWORD 2   # 2 = block the prompt but still allow scripts
  RegSet 'Software\Policies\Microsoft\Windows\Explorer' DisableNotificationCenter REG_DWORD 1
  # Xbox Game Bar (Win+G) can launch any installed game without going through the cafe app list: switch it off
  RegSet 'Software\Microsoft\Windows\CurrentVersion\GameDVR' AppCaptureEnabled REG_DWORD 0
  RegSet 'System\GameConfigStore' GameDVR_Enabled REG_DWORD 0
  RegSet 'Software\Microsoft\GameBar' UseNexusForGameBarEnabled REG_DWORD 0
  RegSet 'Software\Microsoft\GameBar' ShowStartupPanel REG_DWORD 0
  RegSet 'Software\Microsoft\GameBar' AutoGameModeEnabled REG_DWORD 0
  # accessibility hotkeys (Shift x5, Filter/Toggle keys) can open Settings dialogs
  RegSet 'Control Panel\Accessibility\StickyKeys'       Flags REG_SZ 506
  RegSet 'Control Panel\Accessibility\ToggleKeys'       Flags REG_SZ 58
  RegSet 'Control Panel\Accessibility\Keyboard Response' Flags REG_SZ 122
  # replace the shell: the client is the only thing this user ever sees
  RegSet 'Software\Microsoft\Windows NT\CurrentVersion\Winlogon' Shell REG_SZ ('wscript.exe //B //Nologo "' + (Join-Path $ClientPath 'launch.vbs') + '"')
} finally {
  [gc]::Collect(); Start-Sleep -Milliseconds 500
  reg unload $key | Out-Null
}
# machine-wide Game Bar switch-off, and remove the overlay app for everyone
reg add 'HKLM\SOFTWARE\Policies\Microsoft\Windows\GameDVR' /v AllowGameDVR /t REG_DWORD /d 0 /f | Out-Null
try { Get-AppxPackage -AllUsers Microsoft.XboxGamingOverlay | Remove-AppxPackage -AllUsers -ErrorAction SilentlyContinue; Get-AppxPackage -AllUsers Microsoft.XboxApp | Remove-AppxPackage -AllUsers -ErrorAction SilentlyContinue } catch {}
if ($LancacheDns) {   # send DNS to the LanCache machine so game downloads come from the shared cache
  Get-NetAdapter | Where-Object Status -eq 'Up' | ForEach-Object { Set-DnsClientServerAddress -InterfaceIndex $_.ifIndex -ServerAddresses $LancacheDns }
  $state.lancacheDns = $LancacheDns
  Write-Host "DNS set to the LanCache at $LancacheDns" -ForegroundColor Green
}
Write-Host 'Customer restrictions applied.' -ForegroundColor Green

# 5. Protect the client folder from the customer
icacls $ClientPath /inheritance:r /grant:r "Administrators:(OI)(CI)F" "SYSTEM:(OI)(CI)F" "${CustomerUser}:(OI)(CI)RX" | Out-Null
Write-Host 'Client folder is now read-only for the customer account.' -ForegroundColor Green

# 6. Optional machine-wide settings
if ($BlockUsb) {
  $k = 'HKLM:\SYSTEM\CurrentControlSet\Services\USBSTOR'
  $state.usbstorStart = (Get-ItemProperty $k).Start
  Set-ItemProperty $k -Name Start -Value 4
  Write-Host 'USB storage blocked for everyone, including admins (reversible).' -ForegroundColor Green
}
if ($AutoLogon) {
  if (-not $pwPlain) {
    $sec = Read-Host "Password of $CustomerUser (needed for auto sign-in)" -AsSecureString
    $pwPlain = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec))
  }
  $wl = 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon'
  $p = Get-ItemProperty $wl
  $state.autologon = @{ AutoAdminLogon = $p.AutoAdminLogon; DefaultUserName = $p.DefaultUserName; DefaultPassword = $null; DefaultDomainName = $p.DefaultDomainName }
  Set-ItemProperty $wl AutoAdminLogon '1'; Set-ItemProperty $wl DefaultUserName $CustomerUser
  Set-ItemProperty $wl DefaultDomainName $env:COMPUTERNAME; Set-ItemProperty $wl DefaultPassword $pwPlain
  Write-Host 'Auto sign-in enabled. NOTE: Windows stores this password in the registry in plain text.' -ForegroundColor Yellow
  Write-Host '      The account has no admin rights, but use a unique password. Sysinternals Autologon is a safer alternative.' -ForegroundColor Yellow
}

$state | ConvertTo-Json -Depth 4 | Set-Content (Join-Path $ClientPath 'lockdown-state.json')
icacls (Join-Path $ClientPath 'lockdown-state.json') /inheritance:r /grant:r "Administrators:F" "SYSTEM:F" | Out-Null

Write-Host "`nDone." -ForegroundColor Green
if ($state.createdUser -and -not $AutoLogon) { Write-Host "Customer account password (shown once, needed only if you do not use -AutoLogon): $pwPlain" -ForegroundColor Cyan }
Write-Host "Restart the PC. It will show the cafe lock screen. To get back to admin: Ctrl+Alt+Del > Sign out, then sign in as your admin account."
Write-Host "(With auto sign-in on, hold Shift during startup to skip it.)"
