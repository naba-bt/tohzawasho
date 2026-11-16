// lib/types/employee.ts

export type StaffRole = "waiter" | "kitchen" | "bar";

export interface Waiter {
  id: string;
  username: string; // login username
  role: StaffRole;
  status: "pending" | "approved" | "rejected";
  employer_business_id: string;
  first_login: boolean;
  created_at: string;
  updated_at: string;
}

export interface CreateWaiterDTO {
  username: string; // globally unique login name
  password: string;
  role: StaffRole;
}

export interface UpdateWaiterDTO {
  username?: string;
}

export interface WaiterResponse {
  success: boolean;
  waiter?: Waiter;
  waiters?: Waiter[];
  error?: string;
}
