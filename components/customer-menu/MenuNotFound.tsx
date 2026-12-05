// What a guest sees when the menu they opened does not exist: a retired, replaced or mistyped QR code, or a table that
// was removed. Used by the table's menu (/t/<token>) and the restaurant's menu (/menu/<id>). Said for someone sitting
// at a table: what happened, and who can help. No link to the website (nothing there for a guest) and nothing technical.
// Only a restaurant or table that does not exist gets here: a failed lookup is an error page (MenuError), never this.

export default function MenuNotFound() {
  return (
    <main className="font-menu flex min-h-dvh flex-col items-center justify-center gap-3 bg-screen px-6 text-center">
      <h1 className="text-xl font-extrabold leading-tight tracking-[-0.02em] text-text">This QR code isn&apos;t active</h1>
      <p className="max-w-xs text-[0.9375rem] leading-relaxed text-stone-600">
        This menu could not be found. Please ask a member of staff for help.
      </p>
    </main>
  );
}
