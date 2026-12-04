// lib/types/order.ts

// Item status in the preparation workflow
export type ItemStatus = "pending" | "preparing" | "ready" | "served";

// Snapshotted order item — all display data captured at order time
export interface OrderItemDetail {
  line_id?: string; // stable line identifier for status updates
  menu_item_id: string;
  size_id: string;
  item_name: string; // snapshot
  size_name: string; // snapshot
  unit_price: number; // snapshot
  quantity: number;
  subtotal: number;
  status: ItemStatus; // tracks preparation state
  kind_at_order?: "food" | "drink"; // the dish's category kind when the line was placed; missing = unknown (older lines)
  preparing_started_at?: string; // timestamp when status changed to "preparing"
  ready_at?: string; // timestamp when status changed to "ready"
  served_at?: string; // timestamp when status changed to "served"
  note?: string; // per-line note (at most 200 characters), shown as plain text
}

// Order structure
export interface Order {
  id: string;
  business_id: string;
  table_id: string;
  items: OrderItemDetail[];
  special_note?: string;
  subtotal: number;
  gst_rate: number;
  service_charge_rate: number;
  total: number;
  payment_status: "pending" | "completed" | "written_off";
  created_at: string;
  updated_at: string;
  /** When this bill's first dish was placed (plan next-party 3.1: the "since" time every staff screen shows beside the table). Null until it has a dish. Added on reads and on live updates; not a column. */
  since?: string | null;
}

// Table with its active (pending) order if any
export interface TableWithOrder {
  id: string;
  business_id: string;
  table_number: string;
  is_active: boolean;
  qr_code_url?: string;
  created_at: string;
  updated_at: string;
  /** The oldest unpaid bill at the table (kept for the screens of this build; PR 4 shows every bill). */
  active_order?: Order | null;
  /** Every unpaid bill at the table, oldest first (plan next-party 6.1). One today; two once PR 5 seats a next group. */
  active_orders?: Order[];
}

// DTOs for API requests
export interface CreateOrderDTO {
  table_id: string;
  items: Array<{
    menu_item_id: string;
    size_id: string;
    quantity: number;
    note?: string; // optional per-line note, at most 200 characters
  }>;
  special_note?: string;
  // A bill for a group of its own at a table that already has one (plan next-party 3.4, D30: "A new group: new bill").
  // Without it, a table that has a bill refuses and the order is edited instead.
  new_bill?: boolean;
  // One key per place-order press (8 to 64 letters, digits, - or _). A retry with the same key and the
  // same order returns the first result instead of creating a second order.
  client_request_id?: string;
  // GST and service charge are not part of the request: the server reads them from the
  // restaurant's settings.
}

export interface UpdateOrderDTO {
  items?: Array<{
    menu_item_id: string;
    size_id: string;
    quantity: number;
  }>;
  special_note?: string;
}

// Menu item search result (for the order search bar)
export interface MenuSearchResult {
  id: string;
  name: string;
  description?: string;
  image_url?: string;
  is_vegetarian: boolean | null;
  has_multiple_sizes: boolean;
  category_name: string;
  sizes: Array<{
    id: string;
    size_name: string;
    price: number;
  }>;
}

// Role scope for the order page — derived from UserProfile.role
export type OrderRole = "restaurant-owner" | "restaurant-admin" | "waiter" | "kitchen" | "bar";

// The roles that run the restaurant from the order page: the owner and a restaurant admin see prices and totals,
// take payment, write off a bill and edit the menu. The server decides the same thing with the permission map.
export function isManagerRole(role: string | null | undefined): role is "restaurant-owner" | "restaurant-admin" {
  return role === "restaurant-owner" || role === "restaurant-admin";
}

// Kitchen and bar staff see the preparation view: no adding orders, no payment, no bills. Until the
// stations arrive (plan phase 4) a bar user sees the same orders as the kitchen and cannot change them.
export function isStationRole(role: string | null | undefined): role is "kitchen" | "bar" {
  return role === "kitchen" || role === "bar";
}

// DTO for updating item status
export interface UpdateItemStatusDTO {
  order_id: string;
  line_id?: string;
  menu_item_id: string;
  size_id: string;
  status: ItemStatus;
}

// Supported payment banks (alphabetical) — Cash is always first
export const BANK_OPTIONS = [
  "Cash",
  "BDBL ePay",
  "BNB MyPay",
  "BNB mPay",
  "DK Bank",
  "DrukPay",
  "eTeeru",
  "goBOB",
  "mBOB",
  "tPay",
] as const;

export type BankName = (typeof BANK_OPTIONS)[number];

export type PaymentMode = "pay_all" | "split_bill";
export type SplitStrategy = "none" | "equal" | "by_item" | "percentage";

export interface ParticipantSelectedItem {
  selection_id: string;
  menu_item_id: string;
  size_id: string;
  item_name: string;
  size_name: string;
  unit_price: number;
  quantity: number;
  subtotal: number;
}

export interface RecordPaymentParticipantDTO {
  participant_id: string;
  person_index: number;
  phone_number: string;
  bank_name: BankName;
  journal_number?: string; // not required for Cash payments
  amount: number;
  percentage?: number;
  selected_items?: ParticipantSelectedItem[];
}

// DTO for recording a payment
export interface RecordPaymentDTO {
  order_id: string;
  payment_mode: PaymentMode;
  split_strategy: SplitStrategy;
  participants: RecordPaymentParticipantDTO[];
}

export interface PaymentParticipant {
  participant_id: string;
  person_index: number;
  phone_number: string;
  journal_number?: string | null;
  bank_name: BankName;
  amount: number;
  percentage?: number | null;
  selected_items?: ParticipantSelectedItem[];
}

// Payment record returned from DB
export interface Payment {
  id: string;
  order_id: string;
  business_id: string;
  payment_mode: PaymentMode;
  split_strategy: SplitStrategy;
  total_amount: number;
  participant_count: number;
  // Legacy summary fields retained for backwards compatibility / quick scans
  phone_number?: string | null;
  journal_number?: string | null;
  bank_name?: BankName | null;
  created_at: string;
  participants_json?: PaymentParticipant[];
  participants?: PaymentParticipant[];
  // joined from orders via getPaymentHistory
  order?: { total: number };
}

/** Portions on a bill by where they were when it was written off (orders.write_off_dishes). */
export interface WriteOffDishes {
  waiting: number;
  preparing: number;
  ready: number;
  served: number;
}

/** A bill written off as a loss, as the Transactions page lists it (never revenue). */
export interface WriteOffRecord {
  /** The bill (orders.id). */
  id: string;
  written_off_at: string;
  /** When the bill was started, to tell two bills of one table apart ("Table 1 · since 3:30 pm"). */
  bill_started_at: string;
  table_number: string | null;
  /** What was not received: the bill's total when it was written off. */
  amount: number;
  /** owner: the owner wrote it off; new_party: written off to seat a new group on a first order; empty: a reset recorded by an older version. */
  reason: "owner" | "new_party" | "empty";
  note: string | null;
  dishes: WriteOffDishes | null;
  /** "Owner", a staff username, or null when nobody is recorded. */
  written_off_by: string | null;
}

/** One row of the Transactions page: a payment, or a write-off. */
export type TransactionEntry =
  | { kind: "payment"; payment: Payment }
  | { kind: "written_off"; writeOff: WriteOffRecord };

export interface ReceiptLineItem {
  line_id?: string;
  item_name: string;
  size_name: string;
  quantity: number;
  unit_price: number;
  subtotal: number;
}

// One payer line on the receipt (no phone numbers — the bill is handed to customers)
export interface ReceiptPaymentLine {
  person_index: number;
  bank_name: BankName;
  journal_number: string | null;
  amount: number;
}

export interface ReceiptData {
  payment_id: string;
  order_id: string;
  paid_at: string;
  table_number: string;
  payment_mode: PaymentMode;
  split_strategy: SplitStrategy;
  paid_by: ReceiptPaymentLine[];
  restaurant: {
    business_name: string;
    location: string;
    phone_number?: string | null;
  };
  items: ReceiptLineItem[];
  subtotal: number;
  gst_rate: number;
  gst_amount: number;
  service_charge_rate: number;
  service_charge_amount: number;
  adjustment: number;
  total: number;
}

// Analytics types
export interface RevenueAnalytics {
  total_revenue: number;
  total_orders: number;
  average_order_value: number;
  total_tax_collected: number;
  total_service_charge_collected: number;
  revenue_breakdown: {
    subtotal: number;
    gst: number;
    service_charge: number;
  };
  daily_revenue?: Array<{
    date: string;
    revenue: number;
    orders: number;
  }>;
  current_period_revenue?: number;
  current_period_orders?: number;
  current_period_gst?: number;
  current_period_service_charge?: number;
}

export interface MenuItemAnalytics {
  menu_item_id: string;
  item_name: string;
  total_quantity_sold: number;
  total_revenue: number;
  order_count: number;
  average_price: number;
}

/**
 * Since when the dish lists can tell food from drinks. A line records its kind when it is placed, so sales from
 * before that was recorded appear under All only. `since` is the day the first kind was recorded (null: none yet);
 * `covers_period` is true when the period starts on or after it, so Food and Drinks hold every sale of the period.
 */
export interface KindRecord {
  since: string | null;
  covers_period: boolean;
}

/** The dish lists of the dashboard: All (best_sellers), Food and Drinks come together, so switching needs no request. */
export interface DashboardMenuItems {
  best_sellers: MenuItemAnalytics[];
  worst_sellers: MenuItemAnalytics[];
  best_sellers_food: MenuItemAnalytics[];
  best_sellers_drink: MenuItemAnalytics[];
  kind_record: KindRecord;
}

export interface PeakHoursAnalytics {
  hour: number; // 0-23
  order_count: number; // orders placed in that hour: real orders, no practice or empty ones
}

export interface ItemCombinationAnalytics {
  key: string; // the dish ids, sorted and joined: the same combination always has the same key
  items: Array<{ id: string; name: string }>; // 2 or 3 different dishes
  combination_count: number; // Orders that held every dish of the combination (once per order)
  percentage: number; // Percentage of all paid orders in the period that held the combination
}

export interface AnalyticsTimeRange {
  start_date?: string;
  end_date?: string;
  period?: "daily" | "weekly" | "monthly" | "yearly" | "custom";
  include_current?: boolean;
}
