import { z } from "zod";

export const DIETS = ["veg", "jain", "eggetarian", "nonveg"] as const;
export const SPICE_LEVELS = ["none", "mild", "medium", "spicy"] as const;
export const ORDER_STATUSES = [
  "PLACED",
  "ACCEPTED",
  "PREPARING",
  "OUT_FOR_DELIVERY",
  "DELIVERED",
  "CANCELLED",
] as const;

export type Diet = (typeof DIETS)[number];
export type SpiceLevel = (typeof SPICE_LEVELS)[number];
export type OrderStatus = (typeof ORDER_STATUSES)[number];

const lower = (v: unknown) => (typeof v === "string" ? v.trim().toLowerCase() : v);

/** Accepts "Veg", " JAIN " etc. and normalises to the canonical lower-case value. */
export const DietSchema = z.preprocess(lower, z.enum(DIETS));
export const SpiceLevelSchema = z.preprocess(lower, z.enum(SPICE_LEVELS));
export const OrderStatusSchema = z.enum(ORDER_STATUSES);

/**
 * Allergen list: trimmed, lower-cased, de-duplicated, empty entries dropped.
 * Normalising here means guardrail comparisons later can be exact matches.
 */
export const AllergensSchema = z
  .array(z.string().max(64))
  .max(50)
  .transform((list) => [...new Set(list.map((a) => a.trim().toLowerCase()).filter(Boolean))]);

/** Budget in whole INR. */
export const BudgetSchema = z.coerce.number().finite().nonnegative().max(1_000_000).transform(Math.round);

export const CitySchema = z.string().trim().min(1).max(100);
