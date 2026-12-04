"use client";

import * as React from "react";
import { useEffect, useRef } from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import { cn } from "@/lib/utils";

/** A phone or tablet: a screen you touch, where focusing a text field opens the on-screen keyboard. */
export function isTouchScreen() {
  return window.matchMedia("(max-width: 639px), (pointer: coarse)").matches;
}

// On a phone the on-screen keyboard covers the bottom of the page, and a sheet fixed to the bottom edge would
// slide under it. This lifts the sheet to sit just above the keyboard and shrinks it to the space left, so the
// form scrolls inside it and the field being typed in stays in view.
function KeyboardInset() {
  const marker = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const vv = window.visualViewport;
    const phone = window.matchMedia("(max-width: 639px)");
    if (!vv) return;
    let lastKeyboard = 0;
    const update = () => {
      const el = marker.current?.closest<HTMLElement>('[role="dialog"]');
      if (!el) return;
      const keyboard = phone.matches
        ? Math.max(0, window.innerHeight - vv.height - vv.offsetTop)
        : 0;
      if (keyboard > 80) {
        el.style.bottom = `${keyboard}px`;
        el.style.maxHeight = `${Math.round(vv.height - 12)}px`;
        // Bring the focused field into view only when the keyboard has really opened or changed height, not on
        // every scroll event (iOS fires them all through a momentum scroll).
        const field = document.activeElement;
        if (
          Math.abs(keyboard - lastKeyboard) > 30 &&
          field instanceof HTMLElement &&
          el.contains(field) &&
          field !== el
        ) {
          field.scrollIntoView({ block: "center" });
        }
      } else {
        el.style.bottom = "";
        el.style.maxHeight = "";
      }
      lastKeyboard = keyboard;
    };
    update();
    vv.addEventListener("resize", update);
    vv.addEventListener("scroll", update);
    return () => {
      vv.removeEventListener("resize", update);
      vv.removeEventListener("scroll", update);
    };
  }, []);
  return <span ref={marker} hidden />;
}

// A modal that is a centred dialog on a computer and a panel that slides up from the bottom on a phone.
// It is the same Radix dialog as the rest of the app (focus is trapped, Escape and a tap outside close it),
// with its own layout so the two shapes do not fight over the shared Dialog's centring classes.
export function ResponsiveModal({
  open,
  onOpenChange,
  title,
  description,
  children,
  footer,
  className,
  locked = false,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  children: React.ReactNode;
  footer?: React.ReactNode;
  /** Width on larger screens, for example "sm:max-w-md". */
  className?: string;
  /** True while something is saving: the sheet cannot be dragged shut. */
  locked?: boolean;
}) {
  const contentRef = useRef<HTMLDivElement>(null);
  const openRef = useRef(open);
  const closeTimer = useRef<number | undefined>(undefined);
  useEffect(() => {
    openRef.current = open;
  }, [open]);
  // A drag-close still waiting to finish when the modal goes away must not fire afterwards.
  useEffect(() => () => window.clearTimeout(closeTimer.current), []);

  // While something is saving the modal cannot be closed any way at all: Escape, a tap outside, the X and
  // a drag are all ignored here, so a caller cannot forget to guard one of them.
  const requestOpenChange = (next: boolean) => {
    if (locked && !next) return;
    onOpenChange(next);
  };
  const drag = useRef<{
    startY: number;
    startT: number;
    dy: number;
    lastY: number;
    lastT: number;
  } | null>(null);

  // On a phone the top of the sheet (the grab bar and the title) can be dragged down to close it. A short
  // drag springs back; a long or quick one slides the sheet off the screen.
  const isPhone = () => window.matchMedia("(max-width: 639px)").matches;
  const onGrabStart = (e: React.PointerEvent<HTMLDivElement>) => {
    if (locked || !isPhone() || e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = {
      startY: e.clientY,
      startT: e.timeStamp,
      dy: 0,
      lastY: e.clientY,
      lastT: e.timeStamp,
    };
    if (contentRef.current) contentRef.current.style.transition = "none";
  };
  const onGrabMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || !contentRef.current) return;
    d.dy = Math.max(0, e.clientY - d.startY);
    d.lastY = e.clientY;
    d.lastT = e.timeStamp;
    contentRef.current.style.transform = `translateY(${d.dy}px)`;
  };
  const onGrabEnd = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    const el = contentRef.current;
    drag.current = null;
    if (!d || !el) return;
    const speed = (e.clientY - d.startY) / Math.max(1, e.timeStamp - d.startT); // px per ms over the whole drag
    const reduced = window.matchMedia(
      "(prefers-reduced-motion: reduce)",
    ).matches;
    if (d.dy > 120 || (d.dy > 40 && speed > 0.5)) {
      el.style.transition = reduced ? "none" : "transform 200ms ease-out";
      el.style.transform = "translateY(100%)";
      closeTimer.current = window.setTimeout(
        () => {
          el.style.animation = "none"; // already off screen: skip the normal slide-out
          requestOpenChange(false);
          // The owner of the modal may refuse to close it (a "discard this?" question, say). Then it is still
          // open a moment later, and the sheet must come back instead of staying off the screen.
          window.requestAnimationFrame(() =>
            window.requestAnimationFrame(() => {
              if (!openRef.current || !el.isConnected) return;
              el.style.animation = "";
              el.style.transition = reduced ? "none" : "transform 200ms ease-out";
              el.style.transform = "";
            }),
          );
        },
        reduced ? 0 : 190,
      );
    } else {
      el.style.transition = reduced ? "none" : "transform 200ms ease-out";
      el.style.transform = "";
    }
  };

  return (
    <DialogPrimitive.Root open={open} onOpenChange={requestOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/50 data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0" />
        <DialogPrimitive.Content
          ref={contentRef}
          // On a computer the field marked data-autofocus is ready to type in. On a touch screen nothing is
          // focused, so the keyboard stays down and the whole form can be seen; a tap on a field opens it.
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            const el = contentRef.current;
            if (!el) return;
            const field = isTouchScreen()
              ? null
              : el.querySelector<HTMLElement>("[data-autofocus]");
            (field ?? el).focus({ preventScroll: true });
          }}
          className={cn(
            "fixed z-50 flex flex-col bg-background shadow-xl outline-none",
            // Phone: a panel on the bottom edge, as tall as its content up to most of the screen.
            "inset-x-0 bottom-0 max-h-[92dvh] rounded-t-2xl border-t",
            // Computer: centred, with a width of its own.
            "sm:inset-x-auto sm:bottom-auto sm:left-1/2 sm:top-1/2 sm:max-h-[90vh] sm:w-full sm:max-w-xl sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-xl sm:border",
            "data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=open]:duration-300 data-[state=closed]:duration-200",
            "max-sm:data-[state=open]:slide-in-from-bottom max-sm:data-[state=closed]:slide-out-to-bottom",
            "sm:data-[state=open]:fade-in-0 sm:data-[state=closed]:fade-out-0 sm:data-[state=open]:zoom-in-95 sm:data-[state=closed]:zoom-out-95",
            className,
          )}
        >
          <KeyboardInset />
          {/* The grab area: the bar and the title. Dragging it down closes the sheet on a phone. */}
          <div
            onPointerDown={onGrabStart}
            onPointerMove={onGrabMove}
            onPointerUp={onGrabEnd}
            onPointerCancel={onGrabEnd}
            className="shrink-0 max-sm:touch-none"
          >
            <div
              aria-hidden="true"
              className="flex justify-center pb-1 pt-2.5 sm:hidden"
            >
              <div className="h-1 w-10 rounded-full bg-muted-foreground/30" />
            </div>
            <div className="px-5 pb-3 pr-14 pt-2 sm:px-6 sm:pt-6">
              <DialogPrimitive.Title className="text-base font-semibold leading-snug tracking-tight">
                {title}
              </DialogPrimitive.Title>
              {description ? (
                <DialogPrimitive.Description className="mt-1 text-sm text-muted-foreground">
                  {description}
                </DialogPrimitive.Description>
              ) : (
                <DialogPrimitive.Description className="sr-only">
                  {title}
                </DialogPrimitive.Description>
              )}
            </div>
          </div>
          <DialogPrimitive.Close className="absolute right-2 top-2 flex h-11 w-11 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:right-3 sm:top-3">
            <X className="h-4 w-4" aria-hidden="true" />
            <span className="sr-only">Close</span>
          </DialogPrimitive.Close>
          <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-5 pt-1 sm:px-6">
            {children}
          </div>
          {footer && (
            <div className="flex shrink-0 items-center justify-end gap-2 border-t max-sm:grid max-sm:grid-cols-2 bg-background px-5 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:px-6 sm:py-4">
              {footer}
            </div>
          )}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
