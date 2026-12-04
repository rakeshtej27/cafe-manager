#!/usr/bin/env bash
# Locks a Linux customer PC down to the cafe client. Debian / Ubuntu with LightDM + X11. Run with sudo.
#   sudo ./linux/install-customer-pc.sh --client-dir /opt/cafeclient [--block-usb] [--no-apt]
# What it does:
#   * creates the standard user "cafeuser" (no sudo rights) that signs in automatically at boot
#   * its session is only the cafe client on a bare Openbox window manager (no menus, no shortcuts, no panel)
#   * stops Ctrl+Alt+Backspace and switching to a text console (Ctrl+Alt+F1..F6)
#   * makes the client folder read-only for that user
#   * admin mode on the PC (lock screen > Staff sign-in) uses pkexec: a user in the 'sudo' group types their password in the prompt
#   * staff mode: creates the administrator account $STAFF (XFCE desktop) for 'Staff sign-in' on the lock screen; skip with --no-staff-desktop
#   * optional: blocks USB storage for everyone
# Undo with: sudo ./linux/uninstall-customer-pc.sh
# Not a security product: someone with physical access can still boot from a USB stick. Set a BIOS password.
set -e
[ "$(id -u)" = 0 ] || { echo "Run with sudo."; exit 1; }
DIR=/opt/cafeclient; USB=0; APT=1; STAFF=cafestaff; STAFFDESK=1
while [ $# -gt 0 ]; do case "$1" in --client-dir) DIR="$2"; shift;; --block-usb) USB=1;; --no-apt) APT=0;; --staff-user) STAFF="$2"; shift;; --lancache-dns) LCDNS="$2"; shift;; --no-staff-desktop) STAFFDESK=0;; *) echo "Unknown option $1"; exit 1;; esac; shift; done
[ -x "$DIR/Start-Client.sh" ] || { echo "Start-Client.sh not found in $DIR. Copy the cafe folder (with CafeClient.AppImage or node_modules) there first."; exit 1; }
[ -f "$DIR/CafeClient.AppImage" ] || [ -f "$DIR/client/config.json" ] || { echo "No config found. Run $DIR/Setup-Client.sh first."; exit 1; }
[ -f "$DIR/config.json" ] || [ -f "$DIR/client/config.json" ] || [ ! -f "$DIR/CafeClient.AppImage" ] || { echo "config.json missing next to CafeClient.AppImage. Run $DIR/Setup-Client.sh first."; exit 1; }
echo "This will turn this PC into a locked customer PC (user cafeuser, automatic sign-in)."
read -r -p "Type YES to continue: " a; [ "$a" = YES ] || exit 1

if [ "$APT" = 1 ] && command -v apt-get >/dev/null; then
  DEBIAN_FRONTEND=noninteractive apt-get install -y lightdm openbox x11-xserver-utils xdotool lxpolkit xterm pcmanfm >/dev/null
  [ "$STAFFDESK" = 1 ] && DEBIAN_FRONTEND=noninteractive apt-get install -y xfce4 xfce4-terminal sudo >/dev/null
fi
id cafeuser >/dev/null 2>&1 || useradd -m -s /bin/bash cafeuser
passwd -l cafeuser >/dev/null          # nobody types a password for it; the session starts automatically
gpasswd -d cafeuser sudo >/dev/null 2>&1 || true

# Staff mode: a normal administrator account with a full desktop (XFCE). The lock screen's "Staff sign-in" switches LightDM to its
# login screen; staff sign in as $STAFF. "Return to customer mode" on their desktop switches back and ends their session.
if [ "$STAFFDESK" = 1 ]; then
  if ! id "$STAFF" >/dev/null 2>&1; then
    echo "Choose a password for the staff account $STAFF."; useradd -m -s /bin/bash "$STAFF"; until passwd "$STAFF"; do :; done
  fi
  usermod -aG sudo "$STAFF"
  cat > /usr/local/bin/cafe-return <<EOF3
#!/bin/bash
# Return this PC to customer mode (ends the staff session).
touch /tmp/cafe-return.flag; chmod 666 /tmp/cafe-return.flag
dm-tool switch-to-user cafeuser cafe
( sleep 3; loginctl terminate-user "$STAFF" ) >/dev/null 2>&1 &
EOF3
  chmod 755 /usr/local/bin/cafe-return
  cat > /usr/share/applications/cafe-return.desktop <<'EOF3'
[Desktop Entry]
Type=Application
Name=Return to customer mode
Exec=/usr/local/bin/cafe-return
Icon=system-log-out
Categories=System;
EOF3
  mkdir -p /home/$STAFF/Desktop && cp /usr/share/applications/cafe-return.desktop /home/$STAFF/Desktop/ && chmod +x /home/$STAFF/Desktop/cafe-return.desktop && chown -R $STAFF:$STAFF /home/$STAFF/Desktop
fi

# read-only client folder
chown -R root:root "$DIR"; chmod -R go-w "$DIR"

# bare window manager: no root menu, no keyboard shortcuts
H=/home/cafeuser; mkdir -p $H/.config/openbox
cat > $H/.config/openbox/rc.xml <<'XML'
<?xml version="1.0" encoding="UTF-8"?>
<openbox_config xmlns="http://openbox.org/3.4/rc">
  <focus><focusNew>yes</focusNew><followMouse>no</followMouse></focus>
  <desktops><number>1</number></desktops>
  <keyboard/>
  <mouse><context name="Root"/></mouse>
</openbox_config>
XML
chown -R cafeuser:cafeuser $H/.config

# session script: screen never sleeps, restart the client if it ever exits
cat > /usr/local/bin/cafe-session <<EOF2
#!/bin/bash
xset s off -dpms s noblank 2>/dev/null
setxkbmap -option "terminate:" 2>/dev/null
openbox --sm-disable &
lxpolkit &            # password prompt for admin mode tools (pkexec)
export APPIMAGE_EXTRACT_AND_RUN=1
cd "$DIR"
while true; do ./Start-Client.sh; sleep 2; done
EOF2
chmod 755 /usr/local/bin/cafe-session
cat > /usr/share/xsessions/cafe.desktop <<'EOF2'
[Desktop Entry]
Name=Cafe client
Exec=/usr/local/bin/cafe-session
Type=Application
EOF2
mkdir -p /etc/lightdm/lightdm.conf.d
cat > /etc/lightdm/lightdm.conf.d/50-cafe.conf <<'EOF2'
[Seat:*]
autologin-user=cafeuser
autologin-user-timeout=0
autologin-session=cafe
user-session=cafe
allow-guest=false
greeter-hide-users=true
greeter-show-manual-login=true
EOF2
mkdir -p /etc/X11/xorg.conf.d
cat > /etc/X11/xorg.conf.d/50-cafe-kiosk.conf <<'EOF2'
Section "ServerFlags"
    Option "DontVTSwitch" "true"
    Option "DontZap" "true"
EndSection
EOF2
if [ "$USB" = 1 ]; then
  printf 'blacklist usb-storage\ninstall usb-storage /bin/false\n' > /etc/modprobe.d/cafe-usb-storage.conf
  rmmod usb_storage 2>/dev/null || true
fi
# make LightDM the display manager
if command -v dpkg-reconfigure >/dev/null && [ -f /etc/X11/default-display-manager ]; then echo /usr/sbin/lightdm > /etc/X11/default-display-manager; fi
echo
echo "Done. Restart the PC. It should start straight into the cafe lock screen."
echo "To get a normal desktop back: switch to another account from a text console is disabled, so use SSH, or boot the"
echo "recovery menu and run: sudo $(dirname "$0")/uninstall-customer-pc.sh"

# LanCache: send DNS to the shared game cache (systemd-resolved)
if [ -n "${LCDNS:-}" ]; then
  mkdir -p /etc/systemd/resolved.conf.d
  printf '[Resolve]\nDNS=%s\nDomains=~.\n' "$LCDNS" > /etc/systemd/resolved.conf.d/lancache.conf
  systemctl restart systemd-resolved 2>/dev/null || true
  echo "DNS set to the LanCache at $LCDNS"
fi
