# Asks for the server address, this PC's name and the enrollment key, and writes config.json.
$root = Split-Path -Parent $PSScriptRoot
$dir = if (Test-Path (Join-Path $root 'CafeClient.exe')) { $root } else { Join-Path $root 'client' }
$file = Join-Path $dir 'config.json'
$cfg = [ordered]@{ server = 'https://192.168.1.10:3000'; hostName = $env:COMPUTERNAME; enrollKey = ''; caFile = 'ca.pem' }
if (Test-Path $file) { try { ((Get-Content $file -Raw).TrimStart([char]0xFEFF) | ConvertFrom-Json).PSObject.Properties | ForEach-Object { $cfg[$_.Name] = $_.Value } } catch {} }
Write-Host "`nCafe client setup. Press Enter to keep the value in [brackets].`n" -ForegroundColor Cyan
$s = Read-Host "Server address, e.g. https://192.168.1.10:3000 (several separated by commas: primary first, then standby) [$($cfg.server)]"
if ($s) { $cfg.server = ($s -replace '\s', '').TrimEnd('/') }
foreach ($u in ($cfg.server -split ',')) { if ($u -notmatch '^https?://') { Write-Host "Every address must start with http:// or https:// ($u)" -ForegroundColor Red; exit 1 } }
$n = Read-Host "Name of this PC, unique, e.g. PC-01 [$($cfg.hostName)]"
if ($n) { $cfg.hostName = $n.Trim() }
$k = Read-Host "Enrollment key from the server (only needed the first time) [$($cfg.enrollKey)]"
if ($k) { $cfg.enrollKey = $k.Trim() }
[IO.File]::WriteAllText($file, ($cfg | ConvertTo-Json), (New-Object Text.UTF8Encoding $false))   # no byte-order mark
Write-Host "`nSaved $file" -ForegroundColor Green
if ($cfg.server -like 'https*' -and -not (Test-Path (Join-Path $dir 'ca.pem'))) {
  Write-Host "Next: copy certs\server.crt from the server into $dir and rename it ca.pem (HTTPS needs it)." -ForegroundColor Yellow
}
Write-Host "`nChecking that this PC can reach the server (across VLANs the firewall must allow it):"
foreach ($u in ($cfg.server -split ',')) {
  $uri = [Uri]$u
  $ok = $false; try { $ok = (Test-NetConnection -ComputerName $uri.Host -Port $uri.Port -WarningAction SilentlyContinue).TcpTestSucceeded } catch {}
  if ($ok) { Write-Host "  OK       $u" -ForegroundColor Green } else { Write-Host "  BLOCKED  $u  (no TCP connection to $($uri.Host) port $($uri.Port): check the firewall between VLANs, the address, and that the server runs)" -ForegroundColor Yellow }
}
Write-Host "Then double-click Start-Client-Test.bat to try it in a window."
