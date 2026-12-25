import type { Cart, Diet, GroupMergeResult, GroupSummary, GroupView, Order, OrderContext, SecurityInjection, User, CityOption } from "./types";

const TOKEN_KEY = "twiggy.token";

export const tokenStore = {
  get: () => localStorage.getItem(TOKEN_KEY),
  set: (t: string) => localStorage.setItem(TOKEN_KEY, t),
  clear: () => localStorage.removeItem(TOKEN_KEY),
};

/** Error from the API, with the server's code when it sent one. */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
    readonly issues?: { path: string; message: string }[],
    /** The server's `details` object, e.g. the conflicts of a group merge. */
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
  }
}

/** Fired when any request comes back 401 so the app can sign out. */
export const UNAUTHORIZED_EVENT = "twiggy:unauthorized";

export function authHeaders(): Record<string, string> {
  const token = tokenStore.get();
  return token ? { Authorization: `Bearer ${token}` } : {};
}

export async function toApiError(res: Response): Promise<ApiError> {
  let body: Record<string, unknown> = {};
  try {
    body = await res.json();
  } catch {
    // not JSON
  }
  // Auth routes send { error: message }; commerce routes send { error: CODE, message }.
  const message = String(body.message ?? body.error ?? res.statusText ?? "Request failed");
  const code = body.message ? String(body.error) : undefined;
  const issues = Array.isArray(body.issues) ? (body.issues as { path: string; message: string }[]) : undefined;
  const details = body.details && typeof body.details === "object" ? (body.details as Record<string, unknown>) : undefined;
  if (res.status === 401) window.dispatchEvent(new Event(UNAUTHORIZED_EVENT));
  return new ApiError(message, res.status, code, issues, details);
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method,
    headers: { ...authHeaders(), ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) throw await toApiError(res);
  return res.json() as Promise<T>;
}

export interface ProfileInput {
  address?: string;
  city?: string;
  diet?: Diet;
  allergens?: string[];
  defaultBudget?: number;
}

export const api = {
  signup: (input: { email: string; password: string; name: string } & ProfileInput) =>
    request<{ token: string; user: User }>("POST", "/api/auth/signup", input),
  login: (email: string, password: string) => request<{ token: string; user: User }>("POST", "/api/auth/login", { email, password }),
  me: () => request<{ user: User }>("GET", "/api/auth/me"),
  updateProfile: (input: ProfileInput) => request<{ user: User }>("PUT", "/api/auth/profile", input),
  deleteAccount: (password: string) => request<{ deleted: true }>("DELETE", "/api/auth/account", { password }),

  getCart: () => request<Cart>("GET", "/api/cart"),
  clearCart: () => request<{ cart: Cart }>("DELETE", "/api/cart"),
  listOrders: (limit = 10) => request<{ orders: Order[] }>("GET", `/api/orders?limit=${limit}`),
  cancelOrder: (id: string) => request<{ order: Order }>("POST", `/api/orders/${encodeURIComponent(id)}/cancel`),
  suggestions: () => request<OrderContext>("GET", "/api/suggestions"),
  otpStatus: () => request<{ verified: boolean; verifiedAt: string | null }>("GET", "/api/auth/otp/status"),
  otpRequest: () =>
    request<{ sent: boolean; channel: "email"; to: string; expiresAt: string; maxAttempts: number; devOtpHint?: string; note?: string }>(
      "POST",
      "/api/auth/otp/request",
      {},
    ),
  otpVerify: (code: string) => request<{ verified: boolean; verifiedAt: string }>("POST", "/api/auth/otp/verify", { code }),
  cities: () => request<{ cities: CityOption[] }>("GET", "/api/cities"),
  securityInjections: () => request<{ total: number; injections: SecurityInjection[] }>("GET", "/api/security/injections"),

  /** Voice fallback: the server transcribes a recorded clip. */
  transcribe: async (audio: Blob, signal?: AbortSignal): Promise<{ text: string }> => {
    const res = await fetch("/api/transcribe", {
      method: "POST",
      headers: { ...authHeaders(), "Content-Type": (audio.type || "audio/webm").split(";")[0] },
      body: audio,
      signal,
    });
    if (!res.ok) throw await toApiError(res);
    return res.json() as Promise<{ text: string }>;
  },

  createGroup: (restaurantId?: string) =>
    request<{ code: string; shareUrl: string; group: GroupSummary; reused: boolean }>("POST", "/api/group", restaurantId ? { restaurantId } : {}),
  /** Public: works without a token. */
  getGroup: (code: string) => request<GroupView>("GET", `/api/group/${encodeURIComponent(code)}`),
  addGroupItem: (code: string, input: { guestName: string; dishId: string; quantity: number }) =>
    request<GroupView>("POST", `/api/group/${encodeURIComponent(code)}/items`, input),
  mergeGroup: (code: string, opts: { skipConflicts?: boolean; replaceCart?: boolean } = {}) =>
    request<GroupMergeResult>("POST", `/api/group/${encodeURIComponent(code)}/merge`, opts),
};
