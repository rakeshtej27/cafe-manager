<#
.SYNOPSIS  Undoes install-customer-pc.ps1. Run as Administrator, from your admin account.
.EXAMPLE   .\uninstall-customer-pc.ps1 -ClientPath C:\CafeClient -RemoveUser
#>
param([string]$ClientPath = 'C:\CafeClient', [switch]$RemoveUser)
$ErrorActionPreference = 'Stop'
if (-not ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { throw 'Run as Administrator.' }
$f = Join-Path $ClientPath 'lockdown-state.json'
if (-not (Test-Path $f)) { throw "No lockdown-state.json in $ClientPath. Nothing to undo." }
$s = Get-Content $f -Raw | ConvertFrom-Json
if ($env:USERNAME -eq $s.customerUser) { throw 'Run this from your admin account.' }

# autologon
$wl = 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon'
if ($s.autologon) {
  Set-ItemProperty $wl AutoAdminLogon '0'
  Remove-ItemProperty $wl -Name DefaultPassword -ErrorAction SilentlyContinue
  if ($s.autologon.DefaultUserName) { Set-ItemProperty $wl DefaultUserName $s.autologon.DefaultUserName } else { Remove-ItemProperty $wl -Name DefaultUserName -ErrorAction SilentlyContinue }
  Write-Host 'Auto sign-in removed.' -ForegroundColor Green
}
# staff mode: put the UAC behaviour back (the staff account itself is left alone; remove it yourself if you do not want it)
if ($s.lancacheDns) { Get-NetAdapter | Where-Object Status -eq 'Up' | ForEach-Object { Set-DnsClientServerAddress -InterfaceIndex $_.ifIndex -ResetServerAddresses }; Write-Host 'DNS reset to automatic.' -ForegroundColor Green }
if ($s.staffUser) {
  $sys = 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System'
  if ($null -ne $s.consentPrev) { Set-ItemProperty $sys -Name ConsentPromptBehaviorAdmin -Value $s.consentPrev } else { Set-ItemProperty $sys -Name ConsentPromptBehaviorAdmin -Value 5 }
  if ($null -ne $s.secureDesktopPrev) { Set-ItemProperty $sys -Name PromptOnSecureDesktop -Value $s.secureDesktopPrev } else { Set-ItemProperty $sys -Name PromptOnSecureDesktop -Value 1 }
  Write-Host "UAC prompts for administrators restored. The account $($s.staffUser) was kept." -ForegroundColor Green
}
# USB
if ($null -ne $s.usbstorStart) { Set-ItemProperty 'HKLM:\SYSTEM\CurrentControlSet\Services\USBSTOR' -Name Start -Value $s.usbstorStart; Write-Host 'USB storage restored.' -ForegroundColor Green }

$u = Get-LocalUser -Name $s.customerUser -ErrorAction SilentlyContinue
if ($RemoveUser -and $u) {
  $sid = $u.SID.Value
  Remove-LocalUser -Name $s.customerUser
  Get-CimInstance Win32_UserProfile | Where-Object { $_.SID -eq $sid } | Remove-CimInstance -ErrorAction SilentlyContinue
  Write-Host "Removed user $($s.customerUser) and its profile (restrictions went with it)." -ForegroundColor Green
} elseif ($u) {
  # keep the user but give them a normal desktop again
  $profile = (Get-CimInstance Win32_UserProfile | Where-Object { $_.SID -eq $u.SID.Value }).LocalPath
  if ($profile) {
    reg load HKU\CafeCustomerHive (Join-Path $profile 'NTUSER.DAT') | Out-Null
    try {
      foreach ($p in 'Software\Microsoft\Windows\CurrentVersion\Policies\System','Software\Microsoft\Windows\CurrentVersion\Policies\Explorer','Software\Policies\Microsoft\Windows\System','Software\Policies\Microsoft\Windows\Explorer') { reg delete "HKU\CafeCustomerHive\$p" /f 2>$null | Out-Null }
      reg delete 'HKU\CafeCustomerHive\Software\Microsoft\Windows NT\CurrentVersion\Winlogon' /v Shell /f 2>$null | Out-Null
    } finally { [gc]::Collect(); Start-Sleep -Milliseconds 500; reg unload HKU\CafeCustomerHive | Out-Null }
    Write-Host "Restrictions removed from $($s.customerUser)." -ForegroundColor Green
  }
}
Get-CimInstance Win32_Process -Filter "Name like 'AutoHotkey%'" -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -like '*keyblock.ahk*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
icacls $ClientPath /reset /T /C | Out-Null
Remove-Item (Join-Path $ClientPath 'launch.vbs') -ErrorAction SilentlyContinue
Remove-Item $f -ErrorAction SilentlyContinue
Write-Host 'Lockdown removed. Restart the PC.' -ForegroundColor Green
