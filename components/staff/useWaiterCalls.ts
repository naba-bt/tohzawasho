"use client";

import { useMemo } from "react";
import type { AttentionItem } from "@/lib/staff/attention";
import { useStaffAlerts } from "./StaffAlerts";

/** The tables calling a waiter now, the longest wait first (the order the alert centre reads them in). */
export function useWaiterCalls(): AttentionItem[] {
  const { items } = useStaffAlerts();
  return useMemo(() => items.filter((item) => item.kind === "waiter_call"), [items]);
}
