// lib/types/order.ts

// Item status in the preparation workflow
export type ItemStatus = "pending" | "preparing" | "served";

// Snapshotted order item — all display data captured at order time
export interface OrderItemDetail {
  menu_item_id: string;
  size_id: string;
  item_name: string; // snapshot
  size_name: string; // snapshot
  unit_price: number; // snapshot
  quantity: number;
  subtotal: number;
  status: ItemStatus; // tracks preparation state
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
  payment_status: "pending" | "completed";
  paid_at?: string;
  created_at: string;
  updated_at: string;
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
  active_order?: Order | null;
}

// DTOs for API requests
export interface CreateOrderDTO {
  table_id: string;
  items: Array<{
    menu_item_id: string;
    size_id: string;
    quantity: number;
  }>;
  special_note?: string;
  gst_rate?: number;
  service_charge_rate?: number;
}

export interface UpdateOrderDTO {
  items?: Array<{
    menu_item_id: string;
    size_id: string;
    quantity: number;
  }>;
  special_note?: string;
  gst_rate?: number;
  service_charge_rate?: number;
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
export type OrderRole = "restaurant-owner" | "waiter" | "kitchen";

// DTO for updating item status
export interface UpdateItemStatusDTO {
  order_id: string;
  menu_item_id: string;
  size_id: string;
  status: ItemStatus;
}
