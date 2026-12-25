// What a guest sees when the restaurant's subscription has ended (docs/plans/subscription-plans.md, 9.5): this and nothing
// else, no menu, no ordering and no call for a waiter. It does not say why, which is between the restaurant and us. Used by the
// table's menu (/t/<token>), the restaurant's menu (/menu/<id>), and a menu that was already open when it happened.
import { MENU_UNAVAILABLE_MESSAGE } from "@/lib/plans/messages";

export default function MenuUnavailable() {
  return (
    <main className="font-menu flex min-h-dvh flex-col items-center justify-center gap-3 bg-screen px-6 text-center">
      <h1 className="text-xl font-extrabold leading-tight tracking-[-0.02em] text-text">{MENU_UNAVAILABLE_MESSAGE}</h1>
      <p className="max-w-xs text-[0.9375rem] leading-relaxed text-stone-600">Please ask a member of staff for help.</p>
    </main>
  );
}
