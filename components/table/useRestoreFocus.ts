import { useEffect, useRef } from "react";

// A dialog opened from a plain button (not a Radix Trigger) has nothing for Radix to hand focus back to, so keyboard
// focus is lost when it closes. This remembers the control that was clicked or activated (outside any dialog) and
// returns focus there on close; if that control has gone, focus goes to the page's main area so a keyboard user is
// not dropped.
//
// It follows clicks, not focus: Safari does not focus a button when it is tapped, and an autofocused field inside the
// dialog has taken focus by the time Radix's own open event fires. Pressing Enter or Space on a button also clicks it.
export function useRestoreFocus() {
  const opener = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const onClick = (event: MouseEvent) => {
      const target = event.target;
      if (!(target instanceof Element) || target.closest('[role="dialog"], [role="alertdialog"]')) return;
      const control = target.closest<HTMLElement>("button, a[href], [role='button'], input, select, textarea");
      if (control) opener.current = control;
    };
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, []);

  return {
    // Spread onto <DialogContent>
    onCloseAutoFocus: (event: Event) => {
      event.preventDefault();
      const target = opener.current;
      if (target?.isConnected) {
        target.focus();
        return;
      }
      const main = document.querySelector<HTMLElement>("main");
      if (main) {
        if (!main.hasAttribute("tabindex")) main.setAttribute("tabindex", "-1");
        main.focus({ preventScroll: true });
      }
    },
  };
}
