/** Shapes returned by the server (see apps/server/src/core/commerce.ts). */

export const DIETS = ["veg", "jain", "eggetarian", "nonveg"] as const;
export type Diet = (typeof DIETS)[number];

export const ORDER_FLOW = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"] as const;
export type OrderStatus = (typeof ORDER_FLOW)[number] | "CANCELLED";

export const COMMON_ALLERGENS = ["peanut", "dairy", "gluten", "nuts", "shellfish", "soy", "egg"];

export interface User {
  id: string;
  email: string;
  name: string;
  address: string;
  city: string;
  lat: number | null;
  lng: number | null;
  diet: Diet;
  allergens: string[];
  defaultBudget: number;
  createdAt: string;
}

export interface CartItem {
  dishId: string;
  name: string;
  price: number;
  quantity: number;
  lineTotal: number;
  diet: Diet;
  allergens: string[];
}

export interface Cart {
  restaurant: { id: string; name: string; isOpen: boolean } | null;
  items: CartItem[];
  itemCount: number;
  subtotal: number;
  deliveryFee: number;
  total: number;
  highValueThreshold: number;
  aboveHighValueThreshold: boolean;
  warnings: { code: string; message: string }[];
}

export interface OrderItem {
  dishId: string;
  name: string;
  price: number;
  quantity: number;
  lineTotal: number;
}

export interface Order {
  id: string;
  status: OrderStatus;
  restaurant: { id: string; name: string };
  items: OrderItem[];
  totalAmount: number;
  etaMinutes: number;
  remainingMinutes: number;
  estimatedDeliveryAt: string;
  cancellable: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface OrderStatusEvent {
  orderId: string;
  status: OrderStatus;
  previousStatus: OrderStatus | null;
  etaMinutes: number;
  remainingMinutes: number;
  updatedAt: string;
  order?: Order;
}

export interface ToolError {
  error: string;
  message: string;
  details?: Record<string, unknown>;
}

export const isTerminal = (s: OrderStatus) => s === "DELIVERED" || s === "CANCELLED";
export const formatInr = (n: number) => `₹${Math.round(n).toLocaleString("en-IN")}`;
