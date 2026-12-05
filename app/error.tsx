"use client";

// A page crashed and no closer error file handles it (the landing and sign-in pages, the bill, the menu preview):
// see components/errors/ErrorScreen.tsx. Errors in the root layout itself end in app/global-error.tsx.
import ErrorScreen from "@/components/errors/ErrorScreen";

export default function RootError({ error, retry }: { error: Error & { digest?: string }; retry: () => void }) {
  return <ErrorScreen error={error} retry={retry} />;
}
