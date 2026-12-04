#Requires AutoHotkey v2.0
#SingleInstance Force
; Cafe key blocker. Started by launch.vbs for the customer account only (never for admins).
; Blocks: Windows key (and all Win+ shortcuts), Ctrl+Esc, Alt+Esc, Ctrl+Shift+Esc.
; Optional: pass /blockalttab to also block Alt+Tab. Customers have no taskbar, so Alt+Tab is
; usually how they switch between a game and the cafe desktop. Block it only if you do not want that.
; Ctrl+Alt+Del cannot be blocked by any program. The installer hides its Task Manager / Lock / Sign-out
; buttons with Windows policy instead.
*LWin::return
*RWin::return
^Esc::return
!Esc::return
^+Esc::return
#g::return
if (A_Args.Length && A_Args[1] = "/blockalttab") {
    !Tab::return
    +!Tab::return
}

; Staff mode: the client writes this flag while a staff member uses the full desktop; stand down until it is removed.
SetTimer(() => Suspend(FileExist(A_Temp "\cafe-staff.flag") ? 1 : 0), 500)
