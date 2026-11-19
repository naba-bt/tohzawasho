"use client";

export default function PrintButton() {
  return (
    <button
      onClick={() => window.print()}
      className="h-12 rounded-lg bg-primary px-6 text-sm font-semibold text-primary-foreground"
    >
      Print this page
    </button>
  );
}
