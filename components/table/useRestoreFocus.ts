import { useEffect, useRef } from "react";

// A dialog opened from a plain button (not a Radix Trigger) has nothing for Radix to hand focus back to, so keyboard
// focus is lost when it closes. This keeps track of the last element focused outside any dialog (the button that
// opened it) and returns focus there on close; if that element has gone, focus goes to the page's main area so a
// keyboard user is not dropped.
//
// It listens for focus instead of reading it when the dialog opens, because by then an autofocused field inside the
// dialog has already taken focus.
export function useRestoreFocus() {
  const opener = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const onFocusIn = (event: FocusEvent) => {
      const target = event.target;
      if (target instanceof HTMLElement && !target.closest('[role="dialog"], [role="alertdialog"]')) {
        opener.current = target;
      }
    };
    document.addEventListener("focusin", onFocusIn);
    return () => document.removeEventListener("focusin", onFocusIn);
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
