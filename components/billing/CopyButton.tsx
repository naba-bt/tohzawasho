"use client";
import { useState } from "react";
import { Check, Copy } from "lucide-react";
import toast from "react-hot-toast";
import { Button } from "@/components/ui/shadcn-button";

/** Copies a number that has to be typed into a bank app. */
export function CopyButton({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast.error("Could not copy it. Please type it instead.");
    }
  };
  return (
    <Button type="button" variant="ghost" size="icon" onClick={copy} aria-label={copied ? "Copied" : `Copy ${label}`} className="size-9 text-muted-foreground coarse:size-11">
      {copied ? <Check aria-hidden className="text-status-ready-ink" /> : <Copy aria-hidden />}
    </Button>
  );
}
