#!/usr/bin/env bash
# Undoes install-customer-pc.sh. Run with sudo: sudo ./linux/uninstall-customer-pc.sh [--remove-user]
[ "$(id -u)" = 0 ] || { echo "Run with sudo."; exit 1; }
rm -f /etc/lightdm/lightdm.conf.d/50-cafe.conf /usr/share/xsessions/cafe.desktop /usr/local/bin/cafe-session /etc/X11/xorg.conf.d/50-cafe-kiosk.conf /etc/modprobe.d/cafe-usb-storage.conf
pkill -u cafeuser 2>/dev/null
[ "$1" = "--remove-user" ] && userdel -r cafeuser 2>/dev/null
echo "Removed. Restart the PC to get the normal login screen back."
