// lib/types/table-management.ts - UPDATED WITH TEMPLATE SUPPORT

export interface RestaurantTable {
  id: string;
  business_id: string;
  table_number: string;
  is_active: boolean;
  qr_code_url?: string;
  public_token: string;
  archived_at?: string | null;
  legacy_redirect?: boolean;
  created_at: string;
  updated_at: string;
}

export interface CreateTableDTO {
  table_number: string;
  is_active?: boolean;
}

export interface UpdateTableDTO {
  table_number?: string;
  is_active?: boolean;
  qr_code_url?: string;
}

export interface TableResponse {
  success: boolean;
  table?: RestaurantTable;
  tables?: RestaurantTable[];
  error?: string;
}

export interface QRCodeGenerationResult {
  success: boolean;
  qrCodeDataUrl?: string;
  menuUrl?: string;
  error?: string;
}

// NEW: Template-enabled QR generation result
export interface QRCodeTemplateResult {
  success: boolean;
  qrCodeDataUrl?: string;
  templateDataUrl?: string;
  menuUrl?: string;
  restaurantName?: string;
  error?: string;
}

export interface PublicMenuData {
  restaurant: {
    id: string;
    business_name: string;
    business_type: string;
    location: string;
    description?: string;
    logo_url?: string;
    cover_photo_url?: string;
  };
  table: {
    id: string;
    table_number: string;
  };
  menu: {
    categories: Array<{
      id: string;
      name: string;
      description?: string;
      items: Array<{
        id: string;
        name: string;
        description?: string;
        image_url?: string;
        is_available: boolean;
        is_vegetarian: boolean | null;
        sizes: Array<{
          id: string;
          size_name: string;
          price: number;
        }>;
      }>;
    }>;
  };
}
