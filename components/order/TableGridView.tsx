"use client";

import { useEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowLeftRight, MoreHorizontal, PackageOpen, Plus, Receipt, UserPlus, X } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { writeOffQuestion } from "@/components/requests/WriteOffDialog";
import toast from "react-hot-toast";
import SectionHeading, { SectionEmpty } from "./SectionHeading";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import OrderSummary from "./OrderSummary";
import TableStatusPills from "./TableStatusPills";
import SwitchTableDialog from "./SwitchTableDialog";
import { useCan } from "@/components/AuthProvider";
import { Order, OrderRole, TableWithOrder, isStationRole } from "@/lib/types/order";
import { cn } from "@/lib/utils";
import Link from "next/link";
import { statusCounts } from "@/lib/utils/table-status";
import { Elapsed } from "@/components/ui/elapsed";
import { billClock, billsOf, tableCards, type TableCard } from "@/lib/utils/table-bills";

interface TableGridViewProps {
  /** The tables to show (a filter may hide some). */
  tables: TableWithOrder[];
  /** Every table, for finding the open one and the empty ones an order can move to. Defaults to `tables`. */
  allTables?: TableWithOrder[];
  role: OrderRole;
  /** Group the tables by what needs doing (the page without a filter); a filtered page is one plain grid. */
  grouped?: boolean;
  /** The page shows the tables with something ready as its own Ready to serve list, so the grid leaves that group out. */
  serveList?: boolean;
  /** A single tab (not All): only its own group is shown, so To serve does not also list Preparing. */
  only?: Group;
  /** A column of requests sits beside the grid, so it has less room. */
  hasAside?: boolean;
  /** The card whose panel is open: a bill's id, or a table's id (its oldest bill). Owned by the page so the Ready to serve
   *  list can open a table too. */
  openTableId: string | null;
  onOpenTableChange: (key: string | null) => void;
  /** What had focus when the panel was opened (a card, a Ready to serve row, Find table), to give it back on close. */
  openerRef?: React.RefObject<HTMLElement | null>;
  /** `newBill`: seat the next group at a table that already has one (a bill of its own). */
  onAddOrder: (tableId: string, tableNumber: string, newBill?: boolean) => void;
  onEditOrder: (tableId: string, tableNumber: string, order: Order) => void;
  onTablePaid: () => void;
  onTableSwitched?: (orderId: string) => void;
  /** Takeaway is switched on: food can be packed to take away from a table's bill. */
  takeawayEnabled?: boolean;
}

export type Group = "serve" | "kitchen" | "pay" | "empty";

const GROUPS: Array<{ key: Group; title: string }> = [
  { key: "serve", title: "Ready to serve" },
  { key: "kitchen", title: "Preparing" },
  { key: "pay", title: "Ready to pay" },
  { key: "empty", title: "Empty tables" },
];

// On the All tab every section keeps its heading; one with nothing in it says so.
const EMPTY: Record<Group, string> = {
  serve: "Nothing is ready to serve",
  kitchen: "Nothing is being prepared",
  pay: "No table is waiting to pay",
  empty: "No empty tables: every table is taken",
};

// The groups a card is in. A bill with one dish ready and another not finished is in two: Ready to serve for the first
// and Preparing for the second, so the second never disappears because the first is done (kitchen and bar alike).
function groupsOf({ bill }: TableCard): Group[] {
  if (!bill) return ["empty"];
  const c = statusCounts(bill.items);
  const groups: Group[] = [];
  if (c.ready > 0) groups.push("serve");
  if (c.pending + c.preparing > 0) groups.push("kitchen");
  return groups.length > 0 ? groups : ["pay"];
}

// The tables as a grid of cards that never change size. A card shows what needs doing; tapping it opens the
// dishes of that bill in a panel, so nothing in the grid moves. Without a filter the cards are grouped by what they
// need (serve, kitchen, pay), so 25 tables read as three short lists and not one wall. A table holding two groups has a
// card per bill (plan next-party 3.4), each with the time its bill began so they can be told apart.
export default function TableGridView({
  tables,
  allTables = tables,
  role,
  grouped = false,
  serveList = false,
  only,
  hasAside = false,
  openTableId,
  onOpenTableChange,
  openerRef,
  onAddOrder,
  onEditOrder,
  onTablePaid,
  onTableSwitched,
  takeawayEnabled = false,
}: TableGridViewProps) {
  const canAddTable = useCan("table:manage"); // the owner and a restaurant admin, or a waiter the owner has allowed
  const canWriteOff = useCan("session:write-off"); // closing a bill that will not be paid: the same permission as in OrderSummary
  const [switchDialog, setSwitchDialog] = useState<{
    orderId: string;
    currentTableNumber: string;
    availableTables: Array<{ id: string; table_number: string; hasBill?: boolean }>;
  } | null>(null);

  const cards = tableCards(tables);
  const allCards = tableCards(allTables);
  // The open card: a bill by its id, or a table by its id (then its oldest bill).
  const open = openTableId
    ? (allCards.find((c) => c.key === openTableId && c.bill) ?? allCards.find((c) => c.table.id === openTableId && c.bill))
    : undefined;
  // The pop-up's write-off step: its header then reads "← Write off Table 4's bill?", Back at the top left where a
  // pop-up's way back is looked for. Another card (or a closed pop-up) starts on the bill again.
  const [writingOff, setWritingOff] = useState(false);
  // The "Pack for takeaway" dialog, opened from the ⋯ menu.
  const [packing, setPacking] = useState(false);
  const canEditOrder = useCan("order:edit");
  // Back from the write-off step puts the focus on the ⋯ menu it was opened from.
  const moreButton = useRef<HTMLButtonElement>(null);
  const wasWritingOff = useRef(false);
  useEffect(() => {
    if (wasWritingOff.current && !writingOff) moreButton.current?.focus();
    wasWritingOff.current = writingOff;
  }, [writingOff]);
  const [stepFor, setStepFor] = useState(open?.key);
  if (stepFor !== open?.key) {
    setStepFor(open?.key);
    setWritingOff(false);
  }
  // The last card opened, to find it when the pop-up closes.
  const lastOpen = useRef<string | null>(null);
  useEffect(() => {
    if (open) lastOpen.current = open.key;
  }, [open]);

  // A bill that was just closed (paid, written off, switched) has nothing left to show in its panel.
  useEffect(() => {
    if (openTableId && !open) onOpenTableChange(null);
  }, [openTableId, open, onOpenTableChange]);

  // A bill can move to any other table; one that already has a bill is listed after the empty ones and says so.
  const switchTargets = (table: TableWithOrder) =>
    allTables
      .filter((t) => t.id !== table.id)
      .map((t) => ({ id: t.id, table_number: t.table_number, hasBill: billsOf(t).length > 0 }))
      .sort((a, b) => Number(a.hasBill) - Number(b.hasBill));

  const askSwitch = ({ table, bill }: TableCard) => {
    const available = switchTargets(table);
    if (!bill) return;
    // Said out loud rather than a greyed-out button with a hover hint, which a touch screen never shows.
    if (available.length === 0) {
      toast("There is no other table to move to.");
      return;
    }
    setSwitchDialog({ orderId: bill.id, currentTableNumber: table.table_number, availableTables: available });
  };

  if (tables.length === 0) {
    return (
      <div className="text-center py-16 text-muted-foreground">
        <p className="text-sm font-medium text-foreground">No tables yet.</p>
        <p className="mt-1 text-sm">
          Orders appear here as tables order.{" "}
          {canAddTable && (
            <Link
              href="/owner-dashboard/tables"
              className="font-medium text-primary-ink underline underline-offset-2"
            >
              Add a table
            </Link>
          )}
        </p>
      </div>
    );
  }

  // An empty table as a card the size of the others: the whole card starts an order there (one big thing to tap). The
  // kitchen and bar cannot start one, so for them it is only the name.
  const emptyCard = ({ table }: TableCard) =>
    isStationRole(role) ? (
      <div
        key={table.id}
        className="flex min-h-[5.5rem] flex-col justify-between gap-3 rounded-xl border border-dashed border-border bg-background px-4 py-3"
      >
        <span className="min-w-0 truncate font-semibold" title={`Table ${table.table_number}`}>
          Table {table.table_number}
        </span>
        <span className="text-xs text-muted-foreground">Empty</span>
      </div>
    ) : (
      <button
        key={table.id}
        type="button"
        onClick={() => onAddOrder(table.id, table.table_number)}
        aria-label={`New order at table ${table.table_number}`}
        className="group flex min-h-[5.5rem] flex-col justify-between gap-3 rounded-xl border border-dashed border-border bg-background px-4 py-3 text-left transition-[border-color,background-color] hover:border-primary hover:bg-primary/[0.04] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <span className="flex w-full items-center justify-between gap-3">
          <span className="min-w-0 truncate font-semibold" title={`Table ${table.table_number}`}>
            Table {table.table_number}
          </span>
          <span className="shrink-0 text-xs text-muted-foreground">Empty</span>
        </span>
        <span className="inline-flex items-center gap-1.5 text-sm font-medium text-muted-foreground transition-colors group-hover:text-primary-ink">
          <Plus className="h-4 w-4" aria-hidden="true" />
          New order
        </span>
      </button>
    );

  // In the Preparing group a card shows only what is still being made: what is ready is in Ready to serve, and what is
  // served is done. Every other group shows the whole table.
  const PREPARING_ONLY = ["pending", "preparing"] as const;
  const orderCard = ({ key, table, bill }: TableCard, group?: Group) => {
    const order = bill!;
    const selected = open?.key === key;
    // Two groups at one table: each card says when its bill began.
    const shared = billsOf(table).length > 1;
    return (
      <button
        key={key}
        type="button"
        data-table-card={key}
        onClick={() => onOpenTableChange(key)}
        aria-haspopup="dialog"
        className={cn(
          // Every card is plain white: the chips say what each table needs, and Ready to serve lists the ready ones.
          "flex min-h-[5.5rem] flex-col justify-between gap-3 rounded-xl border border-border/60 bg-background px-4 py-3 text-left shadow-sm transition-[box-shadow,border-color] hover:border-primary/40 hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
          selected && "border-primary/50 ring-1 ring-primary/30",
        )}
      >
        <span className="flex w-full items-center justify-between gap-3">
          {/* A long table name is cut short rather than pushing the bill out of a narrow card; the full name is in the
              pop-up and the hover title. */}
          <span className="min-w-0 truncate font-semibold" title={`Table ${table.table_number}`}>
            Table {table.table_number}
            {order.host_name && <span className="font-normal text-muted-foreground"> · {order.host_name}</span>}
          </span>
          {!isStationRole(role) && (
            <span className="whitespace-nowrap text-sm font-medium tabular-nums text-muted-foreground">
              Nu. {order.total.toFixed(2)}
            </span>
          )}
        </span>
        {/* The chips on their own line, left; the timer always under them, bottom left, so it is in the same place on
            every card however many chips there are. */}
        <span className="flex w-full items-end justify-between gap-3">
          <TableStatusPills
            items={order.items}
            since={shared ? order.since : undefined}
            only={group === "kitchen" ? PREPARING_ONLY : undefined}
          />
          {/* The server and the browser read the clock a moment apart, so the minute can differ by one. */}
          <span suppressHydrationWarning className="ml-auto shrink-0 whitespace-nowrap text-xs tabular-nums text-muted-foreground">
            <Elapsed since={order.created_at} />
          </span>
        </span>
      </button>
    );
  };

  const card = (c: TableCard, group?: Group) => (c.bill ? orderCard(c, group) : emptyCard(c));
  const onlyEmpty = cards.every((c) => !c.bill);
  const gridClass = hasAside
    ? "grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-2 min-[1500px]:grid-cols-3 min-[1900px]:grid-cols-4"
    : "grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 min-[1900px]:grid-cols-5";

  return (
    <>
      {grouped ? (
        <div className="space-y-10">
          {GROUPS.map(({ key, title }) => {
            if (key === "serve" && serveList) return null;
            if (only && key !== only) return null;
            const members = cards.filter((c) => groupsOf(c).includes(key));
            if (members.length === 0 && only) return null;
            return (
              <section key={key} aria-label={title}>
                <SectionHeading title={title} count={members.length} />
                {members.length === 0 ? (
                  <SectionEmpty>{EMPTY[key]}</SectionEmpty>
                ) : key === "empty" && !onlyEmpty ? (
                  // Beside tables with work, empty tables are not work: a row of small buttons, not a card each. When
                  // they are all there is (the Empty tab, or no orders yet) they get the same cards as the other tabs.
                  <div className="flex flex-wrap gap-2">
                    {members.map(({ table: t }) =>
                      isStationRole(role) ? (
                        <span key={t.id} className="rounded-lg border border-dashed px-3 py-1.5 text-sm text-muted-foreground">
                          {t.table_number}
                        </span>
                      ) : (
                        <button
                          key={t.id}
                          type="button"
                          onClick={() => onAddOrder(t.id, t.table_number)}
                          aria-label={`Add order at table ${t.table_number}`}
                          className="inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-dashed px-3 text-sm text-muted-foreground transition-colors hover:border-primary hover:text-primary-ink md:min-h-9 coarse:min-h-11"
                        >
                          <Plus className="h-3.5 w-3.5" />
                          {t.table_number}
                        </button>
                      ),
                    )}
                  </div>
                ) : (
                  <div className={gridClass}>{members.map((c) => card(c, key))}</div>
                )}
              </section>
            );
          })}
        </div>
      ) : (
        <div className={gridClass}>{cards.map((c) => card(c))}</div>
      )}

      <Dialog open={!!open} onOpenChange={(next) => !next && onOpenTableChange(null)}>
        <DialogContent
          // Wide enough for each dish on one line (name, price, status). One column that may shrink (minmax 0): the
          // bill's own width must not push its pills, its buttons and the ⋯ past the pop-up's edge.
          className="max-w-md grid-cols-[minmax(0,1fr)] sm:max-w-2xl"
          // The close button sits in the heading row beside the ⋯, at the same size and height (below).
          hideClose
          // The pop-up has no trigger of its own (a card, a Ready to serve row or Find table opens it), so on close focus
          // goes back by hand to what opened it, else the table's card, instead of falling to the top of the page.
          onCloseAutoFocus={(event) => {
            const back =
              openerRef?.current?.isConnected
                ? openerRef.current
                : document.querySelector<HTMLElement>(`[data-table-card="${lastOpen.current}"]`);
            if (back) {
              event.preventDefault();
              back.focus();
            }
          }}
        >
          {open?.bill && (
            <>
              <DialogHeader className="text-left">
                {writingOff ? (
                <>
                  {/* Back sits above the question, top left, where a way back is looked for. */}
                  <button
                    type="button"
                    onClick={() => setWritingOff(false)}
                    className="-ml-2 -mt-2 mb-2 inline-flex h-9 w-fit items-center gap-1.5 rounded-md px-2 text-sm font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <ArrowLeft className="size-4" aria-hidden="true" />
                    Back to the bill
                  </button>
                  <DialogTitle className="pr-9">{writeOffQuestion(open.table.table_number)}</DialogTitle>
                  <DialogClose
                    aria-label="Close"
                    className="absolute right-3 top-3 inline-flex size-11 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring md:size-9 coarse:size-11"
                  >
                    <X className="size-5" aria-hidden="true" />
                  </DialogClose>
                </>
                ) : (
                // The table's name as the pop-up's heading, in the page's heading face. The less common actions (Switch
                // table, New group, Write off) are in the ⋯ menu beside the close button, so the bottom keeps only Edit and
                // Paid. Write off is last, set apart and in red.
                <div className="flex items-center justify-between gap-3">
                  <DialogTitle className="min-w-0 truncate font-heading text-2xl font-semibold tracking-tight">
                    Table {open.table.table_number}
                    {open.bill.host_name && (
                      <span className="font-sans text-lg font-normal text-muted-foreground"> · {open.bill.host_name}</span>
                    )}
                  </DialogTitle>
                  <span className="-my-1 -mr-2 flex shrink-0 items-center gap-1">
                  {!isStationRole(role) && (
                    <DropdownMenu modal={false}>
                      <DropdownMenuTrigger asChild>
                        <button
                          ref={moreButton}
                          type="button"
                          aria-label={`More for Table ${open.table.table_number}`}
                          className="inline-flex size-11 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring data-[state=open]:bg-muted data-[state=open]:text-foreground md:size-9 coarse:size-11"
                        >
                          <MoreHorizontal className="size-5" aria-hidden="true" />
                        </button>
                      </DropdownMenuTrigger>
                      {/* Drawn outside the pop-up, which turns off taps on everything outside itself: this menu takes
                          them back. (Not modal, so a dialog it opens, Switch table, cannot leave the page frozen.) */}
                      <DropdownMenuContent align="end" className="pointer-events-auto w-56 p-1.5">
                        <DropdownMenuItem className="min-h-11 gap-2.5 md:min-h-9 coarse:min-h-11" onSelect={() => askSwitch(open)}>
                          <ArrowLeftRight className="size-4 text-muted-foreground" aria-hidden="true" />
                          Switch table
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          className="min-h-11 gap-2.5 md:min-h-9 coarse:min-h-11"
                          onSelect={() => {
                            onOpenTableChange(null);
                            onAddOrder(open.table.id, open.table.table_number, true);
                          }}
                        >
                          <UserPlus className="size-4 text-muted-foreground" aria-hidden="true" />
                          New group (new bill)
                        </DropdownMenuItem>
                        {takeawayEnabled && canEditOrder && (
                          <DropdownMenuItem className="min-h-11 gap-2.5 md:min-h-9 coarse:min-h-11" onSelect={() => setPacking(true)}>
                            <PackageOpen className="size-4 text-muted-foreground" aria-hidden="true" />
                            Pack for takeaway
                          </DropdownMenuItem>
                        )}
                        {canWriteOff && (
                          <>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem
                              className="min-h-11 gap-2.5 text-red-700 focus:bg-red-50 focus:text-red-800 md:min-h-9 coarse:min-h-11"
                              onSelect={() => setWritingOff(true)}
                            >
                              <Receipt className="size-4" aria-hidden="true" />
                              Write off this bill
                            </DropdownMenuItem>
                          </>
                        )}
                      </DropdownMenuContent>
                    </DropdownMenu>
                  )}
                  <DialogClose
                    aria-label="Close"
                    className="inline-flex size-11 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring md:size-9 coarse:size-11"
                  >
                    <X className="size-5" aria-hidden="true" />
                  </DialogClose>
                  </span>
                </div>
                )}
                <DialogDescription>
                  {writingOff
                    ? (billClock(open.bill.since) ? `Bill open since ${billClock(open.bill.since)}` : "Nothing changes until you confirm")
                    : !isStationRole(role)
                    ? `Nu. ${open.bill.total.toFixed(2)} so far${billClock(open.bill.since) ? ` · open since ${billClock(open.bill.since)}` : ""}`
                    : "Dishes at this table"}
                </DialogDescription>
              </DialogHeader>
              <OrderSummary
                order={open.bill}
                role={role}
                tableNumber={open.table.table_number}
                onEdit={() => {
                  onOpenTableChange(null);
                  onEditOrder(open.table.id, open.table.table_number, open.bill!);
                }}
                onPaid={onTablePaid}
                writingOff={writingOff}
                onWritingOffChange={setWritingOff}
                takeawayEnabled={takeawayEnabled}
                packing={packing}
                onPackingChange={setPacking}
              />
            </>
          )}
        </DialogContent>
      </Dialog>

      {switchDialog && (
        <SwitchTableDialog
          open={!!switchDialog}
          orderId={switchDialog.orderId}
          currentTableNumber={switchDialog.currentTableNumber}
          availableTables={switchDialog.availableTables}
          onOpenChange={(next) => {
            if (!next) setSwitchDialog(null);
          }}
          onSwitched={onTableSwitched}
        />
      )}
    </>
  );
}
