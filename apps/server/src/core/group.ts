/**
 * Group orders: a host shares a short link, friends add dishes without logging
 * in, and the host merges them into their own cart. This is a wrapper around
 * the normal cart, not a new checkout:
 *
 * - guests can only pick available dishes from the group's restaurant that
 *   fit the host's diet and allergens (the order is placed under the host's
 *   profile, so anything else would be refused at merge anyway);
 * - merging goes through addToCart for every dish, so the host's guardrails
 *   (RESTAURANT_CLOSED, DIET_CONFLICT, ALLERGEN_CONFLICT, QUANTITY_LIMIT,
 *   CART_RESTAURANT_MISMATCH) apply exactly as in chat or MCP;
 * - after merging, the usual preview_order -> place_order flow (with its
 *   confirmation and high-value checks) takes over. Nothing here places orders.
 */
import { randomInt } from "node:crypto";
import type { Dish, GroupOrder, GroupOrderItem, Restaurant } from "@prisma/client";
import { z } from "zod";
import { parseStringArray } from "../lib/json.js";
import { prisma } from "../lib/prisma.js";
import { CommerceError, DELIVERY_FEE_INR, MAX_QUANTITY_PER_ITEM, addToCart, viewCart, type CommerceErrorCode, type CommerceUser } from "./commerce.js";
import { checkDishGuardrails, cleanUntrustedText, findAllergenConflicts, isDietCompatible } from "./guardrails.js";

export const GROUP_TTL_MS = 2 * 60 * 60 * 1000;
export const GROUP_CODE_LENGTH = 6;
/** Guest rows per group, so a public link cannot be used to fill the database. */
export const MAX_GROUP_ITEMS = 100;
/** No 0/O, 1/I/L: codes are read aloud and typed. */
const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

export function newGroupCode(): string {
  let code = "";
  for (let i = 0; i < GROUP_CODE_LENGTH; i++) code += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
  return code;
}

/** Codes are case-insensitive in links. */
export const GroupCode = z
  .string()
  .trim()
  .toUpperCase()
  .regex(new RegExp(`^[${CODE_ALPHABET}]{${GROUP_CODE_LENGTH}}$`), "Not a group code");

function parse<T extends z.ZodType>(schema: T, args: unknown): z.infer<T> {
  const r = schema.safeParse(args ?? {});
  if (!r.success) {
    throw new CommerceError("VALIDATION_ERROR", "Invalid arguments", 400, {
      issues: r.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
    });
  }
  return r.data;
}

type GroupWithAll = GroupOrder & {
  restaurant: Restaurant & { dishes: Dish[] };
  items: (GroupOrderItem & { dish: Dish })[];
  host: { name: string; diet: string; allergens: string };
};

async function loadGroup(rawCode: unknown): Promise<GroupWithAll> {
  const code = GroupCode.safeParse(rawCode);
  if (!code.success) throw new CommerceError("GROUP_NOT_FOUND", "No group order with that code.", 404);
  const group = await prisma.groupOrder.findUnique({
    where: { code: code.data },
    include: {
      restaurant: { include: { dishes: true } },
      items: { include: { dish: true }, orderBy: { createdAt: "asc" } },
      host: { select: { name: true, diet: true, allergens: true } },
    },
  });
  if (!group) throw new CommerceError("GROUP_NOT_FOUND", "No group order with that code.", 404);
  return group;
}

const isExpired = (g: GroupOrder, now = new Date()) => g.expiresAt.getTime() <= now.getTime();

function assertOpen(group: GroupOrder) {
  if (group.status !== "OPEN") throw new CommerceError("GROUP_CLOSED", "The host has already merged this group order.", 409);
  if (isExpired(group)) throw new CommerceError("GROUP_EXPIRED", "This group link has expired. Ask the host for a new one.", 410);
}

const hostRules = (g: GroupWithAll) => ({ diet: g.host.diet, allergens: parseStringArray(g.host.allergens) });

/** Why a dish cannot be added to this group (null = it can). Says nothing about the host's allergen list itself. */
function groupBlock(g: GroupWithAll, dish: Dish): { code: CommerceErrorCode; message: string } | null {
  const name = cleanUntrustedText(dish.name, 120);
  if (dish.restaurantId !== g.restaurantId) return { code: "DISH_NOT_FOUND", message: `"${name}" is not on this restaurant's menu.` };
  if (!g.restaurant.isOpen) {
    return { code: "RESTAURANT_CLOSED", message: `${cleanUntrustedText(g.restaurant.name, 120)} is closed right now.` };
  }
  if (!dish.isAvailable) return { code: "DISH_UNAVAILABLE", message: `"${name}" is currently unavailable.` };
  const rules = hostRules(g);
  if (!isDietCompatible(rules.diet, dish.diet)) {
    return { code: "DIET_CONFLICT", message: `"${name}" is ${dish.diet}; this group order is ${rules.diet}.` };
  }
  if (findAllergenConflicts(rules.allergens, parseStringArray(dish.allergens)).length > 0) {
    return { code: "ALLERGEN_CONFLICT", message: `"${name}" contains an ingredient this group avoids.` };
  }
  return null;
}

// ---------------------------------------------------------------------------
// Views
// ---------------------------------------------------------------------------

function groupSummary(g: GroupOrder) {
  return { code: g.code, status: g.status, expiresAt: g.expiresAt.toISOString(), createdAt: g.createdAt.toISOString() };
}

/** Public view for guests: no host id, email or allergen list. */
export function publicGroupView(g: GroupWithAll, now = new Date()) {
  const r = g.restaurant;
  const byGuest = new Map<string, { guestName: string; items: { id: string; dishId: string; name: string; price: number; quantity: number; lineTotal: number }[]; subtotal: number }>();
  for (const item of g.items) {
    const guest = byGuest.get(item.guestName) ?? { guestName: item.guestName, items: [], subtotal: 0 };
    const lineTotal = item.dish.price * item.quantity;
    guest.items.push({ id: item.id, dishId: item.dishId, name: cleanUntrustedText(item.dish.name, 120), price: item.dish.price, quantity: item.quantity, lineTotal });
    guest.subtotal += lineTotal;
    byGuest.set(item.guestName, guest);
  }
  const subtotal = g.items.reduce((s, i) => s + i.dish.price * i.quantity, 0);
  const deliveryFee = g.items.length > 0 ? DELIVERY_FEE_INR : 0;

  return {
    ...groupSummary(g),
    expired: isExpired(g, now),
    hostFirstName: cleanUntrustedText(g.host.name, 60).split(" ")[0] || "Your host",
    groupDiet: g.host.diet,
    restaurant: {
      id: r.id,
      name: cleanUntrustedText(r.name, 120),
      cuisine: cleanUntrustedText(r.cuisine, 120),
      description: cleanUntrustedText(r.description, 300, { wholeSentences: true }),
      city: r.city,
      rating: r.rating,
      isOpen: r.isOpen,
      opensAt: r.opensAt,
      closesAt: r.closesAt,
    },
    dishes: r.dishes
      .filter((d) => d.isAvailable)
      .sort((a, b) => a.price - b.price)
      .map((d) => {
        const block = groupBlock(g, d);
        return {
          id: d.id,
          name: cleanUntrustedText(d.name, 120),
          description: cleanUntrustedText(d.description, 300, { wholeSentences: true }),
          price: d.price,
          diet: d.diet,
          spiceLevel: d.spiceLevel,
          allergens: parseStringArray(d.allergens),
          orderable: block === null,
          blockedReason: block?.message ?? null,
        };
      }),
    guests: [...byGuest.values()],
    itemCount: g.items.reduce((s, i) => s + i.quantity, 0),
    subtotal,
    deliveryFee,
    total: subtotal + deliveryFee,
  };
}

export type PublicGroupView = ReturnType<typeof publicGroupView>;

// ---------------------------------------------------------------------------
// Operations
// ---------------------------------------------------------------------------

export const CreateGroupArgs = z.object({ restaurantId: z.string().trim().min(1).optional() });

/**
 * Open a group for the host's cart restaurant (or `restaurantId` when the cart
 * is empty). An open, unexpired group for the same restaurant is reused.
 */
export async function createGroup(host: CommerceUser, rawArgs: unknown, now = new Date()) {
  const args = parse(CreateGroupArgs, rawArgs);
  const cart = await viewCart(host);
  const restaurantId = cart.restaurant?.id ?? args.restaurantId;
  if (!restaurantId) {
    throw new CommerceError("CART_EMPTY", "Add something to your cart first, or pass restaurantId to start a group order.", 422);
  }
  if (cart.restaurant && args.restaurantId && args.restaurantId !== cart.restaurant.id) {
    throw new CommerceError(
      "CART_RESTAURANT_MISMATCH",
      `Your cart is from ${cart.restaurant.name}. A group order uses the same restaurant as your cart.`,
      409,
      { cartRestaurantId: cart.restaurant.id, requestedRestaurantId: args.restaurantId },
    );
  }
  const restaurant = await prisma.restaurant.findUnique({ where: { id: restaurantId } });
  if (!restaurant) throw new CommerceError("RESTAURANT_NOT_FOUND", `No restaurant with id ${restaurantId}.`, 404);

  const existing = await prisma.groupOrder.findFirst({
    where: { hostUserId: host.id, restaurantId, status: "OPEN", expiresAt: { gt: now } },
    orderBy: { createdAt: "desc" },
  });
  if (existing) return { group: groupSummary(existing), reused: true };

  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const group = await prisma.groupOrder.create({
        data: { code: newGroupCode(), hostUserId: host.id, restaurantId, expiresAt: new Date(now.getTime() + GROUP_TTL_MS) },
      });
      return { group: groupSummary(group), reused: false };
    } catch (err) {
      if ((err as { code?: string }).code !== "P2002") throw err; // code collision: try another
    }
  }
  throw new Error("Could not allocate a unique group code");
}

export async function getGroup(code: unknown) {
  const group = await loadGroup(code);
  if (isExpired(group) && group.status === "OPEN") {
    throw new CommerceError("GROUP_EXPIRED", "This group link has expired. Ask the host for a new one.", 410);
  }
  return publicGroupView(group);
}

export const AddGroupItemArgs = z.object({
  guestName: z
    .string()
    .trim()
    .min(1, "Enter your name")
    .max(40)
    .transform((v) => cleanUntrustedText(v, 40))
    .refine((v) => v.length > 0, "Enter your name"),
  dishId: z.string().trim().min(1),
  // No .max() here: addGroupItem checks the per-dish total and answers
  // QUANTITY_LIMIT with the limit, rather than a bare validation error.
  quantity: z.coerce.number().int().min(1).default(1),
});

export async function addGroupItem(code: unknown, rawArgs: unknown) {
  const args = parse(AddGroupItemArgs, rawArgs);
  const group = await loadGroup(code);
  assertOpen(group);

  const dish = group.restaurant.dishes.find((d) => d.id === args.dishId);
  if (!dish) throw new CommerceError("DISH_NOT_FOUND", "That dish is not on this restaurant's menu.", 404);
  const block = groupBlock(group, dish);
  if (block) throw new CommerceError(block.code, block.message, 422);

  if (group.items.length >= MAX_GROUP_ITEMS) throw new CommerceError("GROUP_FULL", "This group order is full.", 422);
  // Merging sums each dish into one cart line, which holds at most MAX_QUANTITY_PER_ITEM.
  const dishTotal = group.items.filter((i) => i.dishId === dish.id).reduce((s, i) => s + i.quantity, 0);
  if (dishTotal + args.quantity > MAX_QUANTITY_PER_ITEM) {
    throw new CommerceError("QUANTITY_LIMIT", `The group can order at most ${MAX_QUANTITY_PER_ITEM} of one dish.`, 422, {
      max: MAX_QUANTITY_PER_ITEM,
      alreadyInGroup: dishTotal,
    });
  }

  const mine = group.items.find((i) => i.dishId === dish.id && i.guestName === args.guestName);
  if (mine) await prisma.groupOrderItem.update({ where: { id: mine.id }, data: { quantity: mine.quantity + args.quantity } });
  else await prisma.groupOrderItem.create({ data: { groupOrderId: group.id, guestName: args.guestName, dishId: dish.id, quantity: args.quantity } });

  return getGroup(group.code);
}

export const MergeGroupArgs = z.object({
  /** Merge the dishes that pass the host's guardrails and report the rest, instead of refusing. */
  skipConflicts: z.boolean().optional(),
  /** Empty a cart from another restaurant first (as add_to_cart's replaceCart). */
  replaceCart: z.boolean().optional(),
});

interface MergeLine {
  dishId: string;
  name: string;
  quantity: number;
  guests: string[];
}

/**
 * Copy the guests' dishes into the host's cart through addToCart. Every dish
 * is checked first, so by default either all of them go in or none does.
 */
export async function mergeGroup(host: CommerceUser, code: unknown, rawArgs: unknown) {
  const args = parse(MergeGroupArgs, rawArgs);
  const group = await loadGroup(code);
  if (group.hostUserId !== host.id) throw new CommerceError("GROUP_FORBIDDEN", "Only the host can merge this group order.", 403);
  assertOpen(group);
  if (group.items.length === 0) throw new CommerceError("GROUP_EMPTY", "Nobody has added anything to this group yet.", 422);

  // One cart line per dish.
  const lines = new Map<string, MergeLine & { dish: Dish }>();
  for (const item of group.items) {
    const line = lines.get(item.dishId) ?? { dishId: item.dishId, name: cleanUntrustedText(item.dish.name, 120), quantity: 0, guests: [], dish: item.dish };
    line.quantity += item.quantity;
    if (!line.guests.includes(item.guestName)) line.guests.push(item.guestName);
    lines.set(item.dishId, line);
  }

  // Pre-check with the same rules addToCart applies, so a conflict does not leave a half-merged cart.
  const cartRows = await prisma.cartItem.findMany({ where: { userId: host.id } });
  const otherRestaurant = cartRows.some((r) => r.restaurantId !== group.restaurantId);
  if (otherRestaurant && !args.replaceCart) {
    throw new CommerceError(
      "CART_RESTAURANT_MISMATCH",
      `Your cart has items from another restaurant. Merge with replaceCart: true to empty it and use ${cleanUntrustedText(group.restaurant.name, 120)}.`,
      409,
      { requestedRestaurantId: group.restaurantId },
    );
  }
  const inCart = (dishId: string) => (otherRestaurant ? 0 : (cartRows.find((r) => r.dishId === dishId)?.quantity ?? 0));

  const conflicts: (MergeLine & { violations: { code: CommerceErrorCode; message: string }[] })[] = [];
  const ok: MergeLine[] = [];
  for (const { dish, ...line } of lines.values()) {
    const violations: { code: CommerceErrorCode; message: string }[] = checkDishGuardrails(host, group.restaurant, {
      ...dish,
      allergens: parseStringArray(dish.allergens),
    });
    if (inCart(dish.id) + line.quantity > MAX_QUANTITY_PER_ITEM) {
      violations.push({ code: "QUANTITY_LIMIT", message: `At most ${MAX_QUANTITY_PER_ITEM} of "${line.name}" per order.` });
    }
    if (violations.length > 0) conflicts.push({ ...line, violations });
    else ok.push(line);
  }
  const skipped = conflicts.map(({ violations, ...line }) => ({ ...line, code: violations[0].code, message: violations.map((v) => v.message).join(" ") }));

  if (conflicts.length > 0 && !args.skipConflicts) {
    const first = conflicts[0].violations[0];
    throw new CommerceError(first.code, `Some group items can't go in your cart: ${skipped.map((s) => s.message).join(" ")}`, 422, {
      conflicts: skipped,
      hint: "Merge again with skipConflicts: true to add the rest.",
    });
  }
  if (ok.length === 0) throw new CommerceError("GROUP_EMPTY", "None of the group's items can be added to your cart.", 422, { conflicts: skipped });

  // Claim the group first so two merges cannot both copy the items.
  const claimed = await prisma.groupOrder.updateMany({ where: { id: group.id, status: "OPEN" }, data: { status: "MERGED" } });
  if (claimed.count === 0) throw new CommerceError("GROUP_CLOSED", "The host has already merged this group order.", 409);

  const merged: MergeLine[] = [];
  try {
    for (const [i, line] of ok.entries()) {
      await addToCart(host, { dishId: line.dishId, delta: line.quantity, ...(i === 0 && args.replaceCart ? { replaceCart: true } : {}) });
      merged.push(line);
    }
  } catch (err) {
    // Something changed since the pre-check (e.g. the restaurant just closed): undo what went in and reopen.
    for (const line of merged) await addToCart(host, { dishId: line.dishId, delta: -line.quantity }).catch(() => {});
    await prisma.groupOrder.update({ where: { id: group.id }, data: { status: "OPEN" } });
    throw err;
  }

  return {
    group: groupSummary({ ...group, status: "MERGED" }),
    merged,
    skipped,
    cart: await viewCart(host),
    next: "Review the cart, then preview and confirm the order as usual.",
  };
}
