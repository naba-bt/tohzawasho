// lib/types/order.ts

// Order item during active order (with full details)
export interface OrderItemDetail {
  menu_item_id: string;
  size_id: string;
  unit_price: number;
  quantity: number;
  subtotal: number;
  modifiers?: string[];
}

// Order item after payment (minimal data for revenue reporting)
export interface OrderItemMinimal {
  menu_item_id: string;
  quantity: number;
}

// Order structure
export interface Order {
  id: string;
  business_id: string;
  table_id: string;
  items: OrderItemDetail[] | OrderItemMinimal[];
  tax?: number;
  total: number;
  payment_status: "pending" | "completed";
  created_at: string;
  updated_at: string;
}

// DTOs for API requests
export interface CreateOrderDTO {
  table_id: string;
  items: Array<{
    menu_item_id: string;
    size_id: string;
    quantity: number;
    modifiers?: string[];
  }>;
  tax?: number;
}

export interface UpdateOrderDTO {
  items?: Array<{
    menu_item_id: string;
    size_id: string;
    quantity: number;
    modifiers?: string[];
  }>;
  tax?: number;
}

export interface CompletePaymentDTO {
  order_id: string;
}
