// app/owner-dashboard/dashboard/dashboard-client.tsx
"use client";

import { AlertTriangle } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { DEFAULT_COMBINATION_SIZE, type CombinationSize } from "@/lib/analytics/combinations";
import { BestSellersCard, LowPerformersCard } from "@/components/dashboard/dish-lists";
import { describeLoaded, periodName } from "@/components/dashboard/format";
import { BusiestHoursCard, CombinationsCard } from "@/components/dashboard/insight-cards";
import { DayControls } from "@/components/dashboard/close-day";
import { KpiCards } from "@/components/dashboard/kpi-cards";
import { DashboardMotion, MotionCard, fadeUp, stagger } from "@/components/dashboard/motion";
import { PageHeader } from "@/components/owner-nav/page-header";
import { CustomRangePanel, PeriodControl } from "@/components/dashboard/period-control";
import {
  RevenueChart,
  revenueChartTitle,
  visiblePoints,
} from "@/components/dashboard/revenue-chart";
import type { DateRange, LoadedAnalytics, TimePeriod } from "@/components/dashboard/types";
import { PageShell } from "@/components/owner-nav/page-shell";
import { CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { motion } from "framer-motion";
import { Button } from "@/components/ui/shadcn-button";
import type { DashboardAnalytics } from "@/lib/analytics/dashboard-data";
import { getDayCard } from "@/lib/actions/day/actions";
import type { DayCard } from "@/lib/actions/day/actions";
import { useOrderRealtime } from "@/lib/hooks/useOrderRealtime";
import { cn } from "@/lib/utils";

// After a payment the order row changes a moment before the server finishes
// invalidating the analytics cache, so wait briefly before refetching.
const REALTIME_REFRESH_DELAY_MS = 800;

type Selection = { period: TimePeriod; range: DateRange | null };

const selectionKey = (s: Selection) =>
  s.period === "custom" && s.range ? `custom:${s.range.start}:${s.range.end}` : s.period;

function fromServer(data: DashboardAnalytics): LoadedAnalytics {
  return {
    period: "daily",
    range: null,
    revenue: data.revenue,
    menuItems: data.menuItems,
    peakHours: data.peakHours,
    combinations: data.combinations,
    combinationSize: data.combinationSize,
  };
}

export default function DashboardClient({
  businessId,
  initialData,
  initialDay,
}: {
  businessId: string | null;
  /** Today's numbers, rendered on the server. Null makes the page fetch them. */
  initialData: DashboardAnalytics | null;
  /** The business day (open day, last close, who may close), rendered on the server. Null reads it in the browser. */
  initialDay: DayCard | null;
}) {
  const [dayCard, setDayCard] = useState<DayCard | null>(initialDay);
  const refreshDay = useCallback(async () => {
    const result = await getDayCard();
    if (result.success && result.card) setDayCard(result.card);
  }, []);

  // What the owner has chosen. The data on screen is `loaded`, which carries its own period.
  const [period, setPeriod] = useState<TimePeriod>("daily");
  const [appliedRange, setAppliedRange] = useState<DateRange | null>(null);
  const [customOpen, setCustomOpen] = useState(false);

  const [loaded, setLoaded] = useState<LoadedAnalytics | null>(
    initialData ? fromServer(initialData) : null,
  );
  const [loading, setLoading] = useState(initialData === null);
  const [error, setError] = useState<string | null>(null);
  // How many dishes a combination holds (2 or 3). It rides on every request, so a period change or a live
  // refresh never brings back the other size.
  const [combinationSize, setCombinationSize] = useState<CombinationSize>(DEFAULT_COMBINATION_SIZE);
  const sizeRef = useRef<CombinationSize>(DEFAULT_COMBINATION_SIZE);
  // Which size `loaded.combinations` holds.
  const loadedSizeRef = useRef<CombinationSize>(initialData?.combinationSize ?? DEFAULT_COMBINATION_SIZE);

  // The current choice, readable from timers and listeners that outlive a render.
  const selectionRef = useRef<Selection | null>({ period: "daily", range: null });
  // Which selection `loaded` holds. Lets the effect below skip a fetch it does not need.
  const loadedKeyRef = useRef<string | null>(initialData ? "daily" : null);
  // Only the newest request may update the page; older responses are dropped.
  const requestSeqRef = useRef(0);

  const fetchAnalytics = useCallback(async (silent: boolean) => {
    const selection = selectionRef.current;
    if (!selection) return;
    const key = selectionKey(selection);
    const size = sizeRef.current;
    const seq = ++requestSeqRef.current;

    if (!silent) {
      setLoading(true);
      setError(null);
    }

    try {
      const requestBody =
        selection.period === "custom" && selection.range
          ? { start_date: selection.range.start, end_date: selection.range.end }
          : { period: selection.period, include_current: true };
      const timeRange = encodeURIComponent(JSON.stringify(requestBody));
      const response = await fetch(`/api/analytics/dashboard?timeRange=${timeRange}&limit=5&size=${size}`);
      const dashboard = await response.json();
      if (seq !== requestSeqRef.current) return;
      if (!response.ok || !dashboard.success) {
        throw new Error(dashboard?.error ?? "Request failed");
      }

      // Data and the period it was loaded for are stored together.
      setLoaded({
        period: selection.period,
        range: selection.range,
        revenue: dashboard.revenue,
        menuItems: {
          best_sellers: dashboard.menuItems?.best_sellers || [],
          worst_sellers: dashboard.menuItems?.worst_sellers || [],
          best_sellers_food: dashboard.menuItems?.best_sellers_food || [],
          best_sellers_drink: dashboard.menuItems?.best_sellers_drink || [],
          kind_record: dashboard.menuItems?.kind_record ?? { since: null, covers_period: false },
        },
        peakHours: dashboard.peakHours || [],
        combinations: dashboard.combinations || [],
        combinationSize: size,
      });
      loadedKeyRef.current = key;
      loadedSizeRef.current = size;
      setLoading(false);
      setError(null);
      // A payment moves the open day too, so the card's day figures reload with the analytics.
      void refreshDay();
    } catch (err) {
      if (seq !== requestSeqRef.current) return;
      console.error("Error fetching analytics:", err);
      setLoading(false);
      // A quiet live refresh keeps the numbers on screen. Only say something when the screen holds
      // a different period from the one chosen.
      if (!silent || loadedKeyRef.current !== key || loadedSizeRef.current !== size) {
        setError("We could not load these numbers. Check your connection and try again.");
      }
    }
  }, [refreshDay]);

  // The numbers are fetched when the owner changes the choice (in the handlers below), and once on load
  // when the server did not supply today's numbers.
  useEffect(() => {
    if (loadedKeyRef.current === null) void fetchAnalytics(false);
  }, [fetchAnalytics]);
  useEffect(() => {
    if (initialDay === null) void refreshDay();
  }, [initialDay, refreshDay]);

  // Applies a new choice. Custom without both dates has nothing to fetch yet: the previous numbers stay on
  // screen and the panel asks for the dates.
  const select = (nextPeriod: TimePeriod, nextRange: DateRange | null) => {
    setPeriod(nextPeriod);
    setAppliedRange(nextRange);
    const selection: Selection | null =
      nextPeriod === "custom" ? (nextRange ? { period: nextPeriod, range: nextRange } : null) : { period: nextPeriod, range: null };
    selectionRef.current = selection;
    if (selection && (loadedKeyRef.current !== selectionKey(selection) || loadedSizeRef.current !== sizeRef.current)) {
      void fetchAnalytics(false);
      return;
    }
    // Nothing to fetch (the screen already holds this choice, or dates are missing): ignore any slower
    // request from the previous choice.
    requestSeqRef.current++;
    setLoading(false);
    setError(null);
  };

  // Switching between pairs and triples. Only the combinations card changes, so the page stays as it is (a quiet
  // refresh) while the card says it is loading; the newest request wins, so quick taps never show a stale list.
  const chooseSize = (next: CombinationSize) => {
    // Custom dates not chosen yet: there is nothing to load the new size for, so keep the one on screen.
    if (next === sizeRef.current || !selectionRef.current) return;
    sizeRef.current = next;
    setCombinationSize(next);
    void fetchAnalytics(true);
  };

  // Live updates. They refresh through fetchAnalytics, which always reads the choice made right now, so a
  // payment while the week view is open reloads the week, not today.
  const refreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scheduleRefresh = useCallback(
    (delayMs: number) => {
      if (refreshTimerRef.current) return; // a refresh is already queued
      refreshTimerRef.current = setTimeout(() => {
        refreshTimerRef.current = null;
        void fetchAnalytics(true);
      }, delayMs);
    },
    [fetchAnalytics],
  );

  useEffect(
    () => () => {
      if (refreshTimerRef.current) clearTimeout(refreshTimerRef.current);
    },
    [],
  );

  // Live updates via Supabase Realtime on the orders table, the same channel
  // the order page uses. It works on Vercel, where a payment and the SSE stream
  // below are handled by different serverless instances and never meet.
  useOrderRealtime({
    businessId,
    // A new order changes peak hours; a completed payment changes revenue.
    onInsert: () => scheduleRefresh(REALTIME_REFRESH_DELAY_MS),
    onUpdate: (order) => {
      if (order.payment_status === "completed") {
        scheduleRefresh(REALTIME_REFRESH_DELAY_MS);
      }
    },
    // The live connection came back: a payment may have been missed.
    onResync: () => scheduleRefresh(REALTIME_REFRESH_DELAY_MS),
  });

  // Live updates via SSE. The client list lives in server memory, so this only
  // reaches the dashboard when both requests hit the same process (for example
  // `next start` or a single server), not across Vercel instances.
  useEffect(() => {
    const evtSource = new EventSource("/api/analytics/dashboard/stream");
    evtSource.onmessage = (event) => {
      try {
        const data = JSON.parse(event.data);
        if (data?.type === "analytics-updated") {
          scheduleRefresh(100);
        }
      } catch {
        // Ignore malformed events
      }
    };

    evtSource.onerror = () => {
      // Let the browser retry automatically (EventSource does built-in backoff)
    };

    return () => {
      evtSource.close();
    };
  }, [scheduleRefresh]);

  const choosePeriod = (next: TimePeriod) => {
    select(next, appliedRange);
    setCustomOpen(next === "custom");
  };

  // Names shown to the owner. The loaded name comes from the data; the requested name is only used for
  // the "Loading ..." status.
  const requestedName = periodName(period, appliedRange);
  const needsDates = period === "custom" && !appliedRange;

  const points = loaded?.revenue.daily_revenue ?? [];
  const chartBars = loaded ? visiblePoints(points, loaded.period) : [];
  const hasRevenue = chartBars.some((p) => p.revenue > 0);
  const isToday = loaded?.period === "daily";

  return (
    <DashboardMotion>
    <PageShell animate={false}>
      <PageHeader title="Dashboard" description="Sales, orders and your best dishes, for today or any period you choose." />

      <motion.div variants={stagger} initial="hidden" animate="show" className="space-y-3">
        <motion.div variants={fadeUp}>
          <PeriodControl value={period} onChange={choosePeriod} />
        </motion.div>

        {period === "custom" && customOpen && (
          <CustomRangePanel
            initial={appliedRange}
            onApply={(range) => {
              select("custom", range);
              setCustomOpen(false);
            }}
            onCancel={() => setCustomOpen(false)}
          />
        )}

        <motion.div variants={fadeUp} className="flex min-h-6 flex-wrap items-center gap-x-4 gap-y-1 text-sm">
          {loaded && (
            <p className="text-muted-foreground">
              Showing <span className="font-medium text-foreground">{describeLoaded(loaded)}</span>
            </p>
          )}
          {period === "custom" && appliedRange && !customOpen && (
            <button
              type="button"
              onClick={() => setCustomOpen(true)}
              className="min-h-8 rounded-sm font-medium text-primary-ink underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              Change dates
            </button>
          )}
          <p role="status" aria-live="polite" className="text-muted-foreground">
            {loading ? `Loading ${requestedName.toLowerCase()}...` : ""}
          </p>
          {needsDates && (
            <p className="font-medium text-foreground">Choose a start and end date</p>
          )}
        </motion.div>
      </motion.div>

      {error && (
        <div
          role="alert"
          className="flex flex-col gap-3 rounded-lg border border-destructive/40 bg-destructive/5 p-4 sm:flex-row sm:items-center sm:justify-between"
        >
          <p className="flex items-start gap-2 text-sm">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-destructive" aria-hidden="true" />
            {error}
          </p>
          <Button variant="outline" onClick={() => void fetchAnalytics(false)}>
            Retry
          </Button>
        </div>
      )}

      {loaded ? (
        // The cards come in one after another when the numbers first arrive: the four key numbers, then the
        // chart and the lists. Choosing another period keeps them in place; the numbers and bars move instead.
        <motion.div
          variants={stagger}
          initial="hidden"
          animate="show"
          aria-busy={loading}
          className={cn("space-y-6 transition-opacity duration-150", loading && "opacity-50")}
        >
          <KpiCards
            data={loaded}
            periodLabel={periodName(loaded.period, loaded.range)}
            openDay={dayCard?.enabled && loaded.period === "daily" ? dayCard.openDay : null}
          />
          {dayCard && (
            <DayControls
              card={dayCard}
              onChanged={() => {
                void refreshDay();
                void fetchAnalytics(true);
              }}
            />
          )}

          {/* From 1280px the revenue chart takes two thirds of the first row with Best sellers beside it, and the
              other three cards share the row below. Narrower, it is the same one-then-two-columns layout as before. */}
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
            {/* From 1280px the cards in a row stretch to the tallest one, and the chart grows to fill its card up to the cap set in RevenueChart (max-h-72), so a long Best sellers list beside it does not make the chart taller than that. */}
            <MotionCard className="rounded-2xl md:col-span-2 xl:col-span-2 xl:flex xl:flex-col">
              <CardHeader className="pb-0">
                <CardTitle className="text-base sm:text-lg">{revenueChartTitle(loaded.period)}</CardTitle>
              </CardHeader>
              <CardContent className="xl:flex xl:flex-1 xl:flex-col">
                {hasRevenue ? (
                  <RevenueChart points={points} period={loaded.period} />
                ) : (
                  <p className="py-6 text-sm text-muted-foreground">
                    {isToday
                      ? "No payments yet today. Revenue appears here as tables pay."
                      : "No payments in this period."}
                  </p>
                )}
              </CardContent>
            </MotionCard>

            <BestSellersCard menuItems={loaded.menuItems} isToday={isToday} />
            <BusiestHoursCard hours={loaded.peakHours} isToday={isToday} />
            <LowPerformersCard dishes={loaded.menuItems.worst_sellers} isToday={isToday} />
            <CombinationsCard
              combinations={loaded.combinations}
              size={combinationSize}
              loadedSize={loaded.combinationSize}
              onSizeChange={chooseSize}
            />
          </div>
        </motion.div>
      ) : (
        !error && <p className="text-sm text-muted-foreground">Loading dashboard...</p>
      )}
    </PageShell>
    </DashboardMotion>
  );
}
