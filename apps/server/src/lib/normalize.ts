/**
 * Lenient normalisers for messy dataset values. Pure: no DB, no env.
 * Used by the seed script and by the guardrails.
 */
import type { Diet, SpiceLevel } from "./domain.js";

/**
 * Map free-form diet labels ("Veg", "non-veg", "Contains Egg", "JAIN") to a
 * canonical Diet, or null when the label is not recognisable.
 */
export function normalizeDiet(value: unknown): Diet | null {
  if (typeof value === "boolean") return value ? "veg" : "nonveg";
  if (typeof value !== "string") return null;
  const v = value.toLowerCase().replace(/[^a-z]/g, "");
  if (!v) return null;
  // Order matters: "nonveg" contains "veg", "eggetarian" is not "veg".
  if (v.startsWith("non") || /meat|chicken|mutton|fish|seafood|prawn|beef|pork/.test(v)) return "nonveg";
  if (v.includes("jain")) return "jain";
  if (v.includes("egg")) return "eggetarian";
  if (v.includes("veg") || v === "v") return "veg";
  return null;
}

/**
 * Map spice labels, numbers and chilli emojis to a canonical SpiceLevel.
 * Numbers use the dataset's 0-5 scale: 0 none, 1-2 mild, 3 medium, 4-5 spicy.
 */
export function normalizeSpiceLevel(value: unknown): SpiceLevel | null {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value === "boolean") return value ? "spicy" : "none";
  if (typeof value === "number" || (typeof value === "string" && /^\s*\d+(\.\d+)?\s*$/.test(value))) {
    const n = Number(value);
    if (!Number.isFinite(n)) return null;
    if (n <= 0) return "none";
    if (n < 3) return "mild";
    if (n < 4) return "medium";
    return "spicy";
  }
  if (typeof value !== "string") return null;
  const chillies = [...value.matchAll(/🌶/gu)].length;
  if (chillies > 0) return chillies === 1 ? "mild" : chillies === 2 ? "medium" : "spicy";
  const v = value.trim().toLowerCase();
  if (/^(none|no|nil|zero|not spicy|non[- ]?spicy|plain)$/.test(v) || v.startsWith("not ")) return "none";
  if (/mild|low|light|less/.test(v)) return "mild";
  if (/medium|med|moderate|regular|normal/.test(v)) return "medium";
  if (/spicy|hot|high|very|extra|fiery/.test(v)) return "spicy";
  return null;
}

const NO_ALLERGENS = new Set(["", "none", "nil", "na", "n/a", "no", "-", "null", "nothing"]);

/**
 * Allergens as a lower-case, trimmed, de-duplicated string array. Accepts an
 * array or a delimited string ("Peanuts, Dairy | gluten").
 */
export function normalizeAllergens(value: unknown): string[] {
  let parts: unknown[];
  if (Array.isArray(value)) parts = value;
  else if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed.startsWith("[")) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (Array.isArray(parsed)) return normalizeAllergens(parsed);
      } catch {
        // fall through to delimiter split
      }
    }
    parts = trimmed.split(/\s*(?:[,;|/]|\band\b|&)\s*/i);
  } else return [];

  const out = new Set<string>();
  for (const p of parts) {
    if (typeof p !== "string") continue;
    const a = p.trim().toLowerCase().replace(/\s+/g, " ");
    if (!NO_ALLERGENS.has(a)) out.add(a);
  }
  return [...out];
}
