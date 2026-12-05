"use client";

// The last resort: the root layout itself failed (the session provider, the fonts, the toaster), so there is no layout
// above this file and it replaces the whole document. It therefore brings its own <html> and <body>, and its styles are
// inline: it must still look right when the app's stylesheet and fonts are what failed. It also cannot export metadata
// (a client file), hence the <title>. The same words and the same reference as components/errors/ErrorScreen.tsx.
import { isStaleActionError, UPDATE_READY_BODY, UPDATE_READY_TITLE } from "@/lib/client/stale-build";

export default function GlobalError({ error, retry }: { error: unknown; retry: () => void }) {
  const old = isStaleActionError(error);
  const digest = (error as { digest?: unknown } | null)?.digest;
  const reference = typeof digest === "string" && digest ? digest : null;

  return (
    <html lang="en">
      <body
        style={{
          margin: 0,
          minHeight: "100dvh",
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "center",
          gap: 12,
          padding: "48px 24px",
          textAlign: "center",
          background: "#FBFEF9",
          color: "#040403",
          fontFamily: "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif",
        }}
      >
        <title>{old ? UPDATE_READY_TITLE : "Something went wrong"}</title>
        <div role="alert" style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 12 }}>
          <h1 style={{ margin: 0, fontSize: 24, lineHeight: 1.25 }}>{old ? UPDATE_READY_TITLE : "Something went wrong"}</h1>
          <p style={{ margin: 0, maxWidth: 380, fontSize: 16, lineHeight: 1.6, color: "#57534e" }}>
            {old ? UPDATE_READY_BODY : "The app could not be loaded. Try again in a moment."}
          </p>
          <button
            type="button"
            onClick={old ? () => window.location.reload() : retry}
            style={{
              marginTop: 12,
              height: 48,
              padding: "0 32px",
              border: 0,
              borderRadius: 999,
              background: "#A26635",
              color: "#fff",
              fontSize: 16,
              fontWeight: 700,
              cursor: "pointer",
            }}
          >
            {old ? "Reload" : "Try again"}
          </button>
          {reference && !old && <p style={{ margin: "8px 0 0", fontSize: 12, color: "#78716c" }}>Reference: {reference}</p>}
        </div>
      </body>
    </html>
  );
}
