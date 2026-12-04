# Cafe Manager: quick setup guide (v1.9.0)

Full details are in INSTALL.md. This is the short path.

## 1. What you downloaded
| File | What it is |
|---|---|
| `cafe-manager.zip` | The whole project: server, manager console, scripts for Windows, Linux and Proxmox |
| `CafeClient.exe.part0-2` + `Join-CafeClient.bat` | Windows customer-PC program (put together by the .bat) |
| `CafeClient.AppImage.part0-3` + `join-cafeclient-appimage.sh` | Linux customer-PC program |
| `CafeManager.apk` (from GitHub Actions) | Android app for the console; see MOBILE.md |

## 2. Server (one PC, Windows or Linux)
1. Install **Node.js 22 LTS**. Unzip `cafe-manager.zip`. In that folder run `npm install`.
2. Optional HTTPS: `npm run cert -- SERVER-IP cafe-server`.
3. Start: Windows `Start-Server-App.bat` (or `npm run server`); Linux `./Start-Server.sh` (or `sudo ./linux/install-server-service.sh` to run at boot).
4. Copy the **enrollment key** it prints. Open `https://SERVER-IP:3000`, sign in `admin` / `admin`, change the passwords (Setup > Operators).
5. Allow TCP port 3000 in the firewall.
6. Setup > Permissions: choose what staff may do, and save the **Windows staff account** name and password (used by staff sign-in on PCs).
Proxmox: `./proxmox/create-lxc.sh --help`.

## 3. Windows customer PC
1. Join the exe: put the three `.part` files and `Join-CafeClient.bat` in one folder, double-click the .bat.
2. Copy to `C:\CafeClient`: `CafeClient.exe`, `Start-Client.bat`, `Start-Client-Test.bat`, `Setup-Client.bat`, the `windows` folder, and (HTTPS) `certs\server.crt` renamed to `ca.pem`.
3. Run `Setup-Client.bat`: server address, PC name, enrollment key.
4. Test with `Start-Client-Test.bat`. Then lock it down (PowerShell as administrator):
   `Set-ExecutionPolicy -Scope Process Bypass`
   `.\windows\install-customer-pc.ps1 -ClientPath C:\CafeClient -AutoLogon -BlockUsb -KeyBlock`
   When it asks for the staff account password, use the one saved in Setup > Permissions. Re-run it on already-installed PCs to get the Game Bar and staff-account changes.

## 4. Linux customer PC
1. Join: `sh join-cafeclient-appimage.sh`. Copy `CafeClient.AppImage`, `Start-Client.sh`, `Setup-Client.sh`, `Start-Client-Test.sh` and the `linux` folder to `/opt/cafeclient`.
2. `./Setup-Client.sh`, test with `./Start-Client-Test.sh`, then `sudo ./linux/install-customer-pc.sh --client-dir /opt/cafeclient`.
3. Install `xdotool` (remote control) and `unzip` (zip files); use an X11 session.

## 5. LanCache and shared files (optional)
Setup > LanCache: choose the cache size, save, download the three files, run `sudo sh install-lancache.sh` on a Linux machine with Docker, then set the PCs' DNS to the cache IP. Setup > Apps > Files and games shares files and whole game folders from the server's disk or from a PC. See LANCACHE.md.

## 6. Phone
See MOBILE.md: install from the browser now (Android and iPhone), or build the Android APK on GitHub.

## 7. Updating
Unzip the new project over the old folder (keep `cafe.db`, `certs`, `client/config.json`, `client/ca.pem`), `npm install`, restart the server, replace the exe/AppImage on the PCs, re-run the Windows installer once.
