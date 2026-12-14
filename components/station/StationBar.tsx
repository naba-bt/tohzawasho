"use client";

// The kitchen's and the bar's only chrome: one slim bar instead of the side menu, which held a single page for them.
// The restaurant and station on the left; the alerts bell and a round profile button on the right. The profile button
// opens a small panel with who is signed in and Log out: on a tap (a tablet has no hover), and on hover with a mouse.

import { useRef, useState, type ReactNode } from "react";
import { LogOut, UtensilsCrossed } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import toast from "react-hot-toast";
import { useAuth } from "@/components/AuthProvider";
import { Button } from "@/components/ui/shadcn-button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";

export default function StationBar({
  businessName,
  logoUrl,
  role,
  username,
  children,
}: {
  businessName: string;
  logoUrl?: string;
  role: "kitchen" | "bar";
  username?: string;
  /** The alerts bell. */
  children: ReactNode;
}) {
  const { signOut } = useAuth();
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  // a mouse leaving the button for the panel must not close it on the way: closing waits a moment
  const closing = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hover = (on: boolean) => (e: React.PointerEvent) => {
    if (e.pointerType !== "mouse") return;
    if (closing.current) clearTimeout(closing.current);
    if (on) setOpen(true);
    else closing.current = setTimeout(() => setOpen(false), 200);
  };
  const initial = (username ?? role).charAt(0).toUpperCase();

  const logOut = async () => {
    setAsking(false);
    setBusy(true);
    try {
      await signOut();
      toast.success("Logged out successfully");
    } catch {
      toast.error("Logged out with issues, but you have been signed out.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <header className="flex h-14 shrink-0 items-center gap-3 border-b bg-white px-3 sm:px-4">
        <div className="flex size-9 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-primary/10">
          {logoUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={logoUrl} alt="" className="size-full object-cover" />
          ) : (
            <UtensilsCrossed className="size-5 text-primary-ink" aria-hidden />
          )}
        </div>
        <p className="min-w-0 truncate font-heading text-base font-semibold text-gray-900">{businessName}</p>
        <span className="shrink-0 text-base font-semibold capitalize text-copper-900">{role}</span>
        <div className="ml-auto flex shrink-0 items-center gap-1">
          {children}
          <Popover open={open} onOpenChange={setOpen}>
            <PopoverTrigger asChild>
              <button
                disabled={busy}
                aria-label="Profile"
                onPointerEnter={hover(true)}
                onPointerLeave={hover(false)}
                className="ml-1 flex size-11 items-center justify-center rounded-full disabled:opacity-50"
              >
                <span className="flex size-9 items-center justify-center rounded-full bg-copper-100 text-base font-semibold text-copper-900">
                  {initial}
                </span>
              </button>
            </PopoverTrigger>
            <PopoverContent
              align="end"
              sideOffset={6}
              onPointerEnter={hover(true)}
              onPointerLeave={hover(false)}
              className="w-60 rounded-xl p-0"
            >
              <div className="flex items-center gap-3 px-4 py-3">
                <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-copper-100 text-base font-semibold text-copper-900">
                  {initial}
                </span>
                <div className="min-w-0">
                  <p className="truncate text-[0.9375rem] font-semibold text-gray-900">{username ? `@${username}` : "Signed in"}</p>
                  <p className="text-sm capitalize text-gray-500">{role}</p>
                </div>
              </div>
              <div className="border-t p-1.5">
                <button
                  onClick={() => {
                    setOpen(false);
                    setAsking(true);
                  }}
                  className="flex h-11 w-full items-center gap-2.5 rounded-lg px-3 text-[0.9375rem] font-medium text-gray-700 hover:bg-gray-100 active:bg-gray-200"
                >
                  <LogOut className="size-4" aria-hidden />
                  Log out
                </button>
              </div>
            </PopoverContent>
          </Popover>
        </div>
      </header>

      <Dialog open={asking} onOpenChange={setAsking}>
        <DialogContent className="max-w-sm rounded-xl p-6" hideClose>
          <DialogHeader className="mb-1">
            <DialogTitle className="text-base font-semibold">Log out?</DialogTitle>
            <DialogDescription className="text-sm text-muted-foreground">You will be signed out of your account.</DialogDescription>
          </DialogHeader>
          <div className="mt-4 flex gap-3">
            <Button variant="outline" className="flex-1" onClick={() => setAsking(false)}>
              Cancel
            </Button>
            <Button variant="destructive" className="flex-1 border-0 bg-red-600 text-white hover:bg-red-700" onClick={logOut}>
              Log out
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
