/**
 * Seed restaurants and dishes from the dataset in ./data (repo root).
 *
 *   npm run db:seed                     # upsert (idempotent, keeps orders/carts)
 *   npm run db:seed -- --reset          # wipe catalog, carts and orders, then insert
 *   npm run db:seed -- --dir ./other    # or DATA_DIR=./other
 *
 * Accepts .json, .jsonl/.ndjson and .csv files in any of these shapes:
 *   - restaurants with nested dishes (`dishes`, `menu`, `items`, `menu_items`)
 *   - separate restaurant and dish records, dishes pointing at their
 *     restaurant by id (`restaurant_id`, `restaurantId`, ...) or by name
 *   - a top-level object holding arrays (e.g. {"restaurants": [...], "dishes": [...]})
 * Field names are matched case- and punctuation-insensitively, with common
 * aliases. Files that look like intents/eval prompts are ignored.
 *
 * Idempotent: ids come from the dataset when present, otherwise from a hash
 * of the record, so re-running updates rows in place. Rows that no longer
 * appear in the dataset are removed (restaurants that have orders are kept
 * and marked closed).
 */
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import "./load-env.js";
import { CITY_COORDS } from "../lib/cities.js";
import type { Diet, SpiceLevel } from "../lib/domain.js";
import { stringifyStringArray } from "../lib/json.js";
import { normalizeAllergens, normalizeDiet, normalizeSpiceLevel } from "../lib/normalize.js";
import { prisma } from "../lib/prisma.js";

type Rec = Record<string, unknown>;

// ---------------------------------------------------------------------------
// File loading
// ---------------------------------------------------------------------------

const here = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_DATA_DIR = path.resolve(here, "../../../../data");

function parseCli() {
  const argv = process.argv.slice(2);
  const dirIdx = argv.indexOf("--dir");
  const dir = dirIdx >= 0 ? argv[dirIdx + 1] : process.env.DATA_DIR;
  return { dataDir: path.resolve(dir ?? DEFAULT_DATA_DIR), reset: argv.includes("--reset") };
}

function listFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) return listFiles(full);
    return /\.(json|jsonl|ndjson|csv)$/i.test(e.name) ? [full] : [];
  });
}

/** Minimal RFC 4180 CSV parser (quoted fields, escaped quotes, CRLF). */
function parseCsv(text: string): Rec[] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  const src = text.replace(/^\uFEFF/, "");
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"' && src[i + 1] === '"') {
        field += '"';
        i++;
      } else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") {
      row.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && src[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else field += c;
  }
  if (field !== "" || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  const nonEmpty = rows.filter((r) => r.some((f) => f.trim() !== ""));
  const [header, ...body] = nonEmpty;
  if (!header) return [];
  return body.map((r) => Object.fromEntries(header.map((h, i) => [h.trim(), r[i] ?? ""])));
}

function isPlainObject(v: unknown): v is Rec {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Pull every array of records out of a parsed JSON value, tagged with its key. */
function collectRecordArrays(value: unknown, key = ""): { key: string; records: Rec[] }[] {
  if (Array.isArray(value)) {
    const records = value.filter(isPlainObject);
    return records.length ? [{ key, records }] : [];
  }
  if (isPlainObject(value)) {
    const nested = Object.entries(value).flatMap(([k, v]) =>
      Array.isArray(v) || isPlainObject(v) ? collectRecordArrays(v, k) : [],
    );
    // A single top-level object that is itself a record.
    return nested.length ? nested : [{ key, records: [value] }];
  }
  return [];
}

function loadFile(file: string): { key: string; records: Rec[] }[] {
  const text = readFileSync(file, "utf8");
  const base = path.basename(file).replace(/\.[^.]+$/, "");
  if (/\.csv$/i.test(file)) return [{ key: base, records: parseCsv(text) }];
  if (/\.(jsonl|ndjson)$/i.test(file)) {
    const records = text
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
      .map((l) => JSON.parse(l) as unknown)
      .filter(isPlainObject);
    return [{ key: base, records }];
  }
  const parsed: unknown = JSON.parse(text.replace(/^\uFEFF/, ""));
  return collectRecordArrays(parsed, base).map((g) => ({ ...g, key: g.key || base }));
}

// ---------------------------------------------------------------------------
// Field access
// ---------------------------------------------------------------------------

const normKey = (k: string) => k.toLowerCase().replace(/[^a-z0-9]/g, "");

/** Flatten one level of nested objects (e.g. location.lat) and index keys loosely. */
function indexRecord(rec: Rec): Map<string, unknown> {
  const m = new Map<string, unknown>();
  for (const [k, v] of Object.entries(rec)) m.set(normKey(k), v);
  for (const [k, v] of Object.entries(rec)) {
    if (!isPlainObject(v)) continue;
    for (const [ck, cv] of Object.entries(v)) {
      m.set(normKey(k + ck), cv);
      if (!m.has(normKey(ck))) m.set(normKey(ck), cv);
    }
  }
  return m;
}

function pick(m: Map<string, unknown>, ...keys: string[]): unknown {
  for (const k of keys) {
    const v = m.get(normKey(k));
    if (v !== undefined && v !== null && v !== "") return v;
  }
  return undefined;
}

function str(v: unknown): string | undefined {
  if (v === undefined || v === null) return undefined;
  if (Array.isArray(v)) return v.map(String).join(", ");
  const s = String(v).trim();
  return s || undefined;
}

function num(v: unknown): number | undefined {
  if (typeof v === "number") return Number.isFinite(v) ? v : undefined;
  if (typeof v !== "string") return undefined;
  const m = /-?\d+(?:\.\d+)?/.exec(v.replace(/,/g, ""));
  return m ? Number(m[0]) : undefined;
}

function bool(v: unknown): boolean | undefined {
  if (typeof v === "boolean") return v;
  if (typeof v === "number") return v !== 0;
  if (typeof v !== "string") return undefined;
  const s = v.trim().toLowerCase();
  if (["true", "yes", "y", "1", "open", "available", "in stock"].includes(s)) return true;
  if (["false", "no", "n", "0", "closed", "unavailable", "out of stock", "sold out"].includes(s)) return false;
  return undefined;
}

/** "9", "9:30", "21:00", "9 AM", "9:30pm", "noon", "midnight" -> "HH:MM". */
function parseTime(v: unknown): string | undefined {
  const s = str(v)?.toLowerCase();
  if (!s) return undefined;
  if (s === "noon") return "12:00";
  if (s === "midnight") return "00:00";
  const m = /^(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm|a\.m\.|p\.m\.)?$/.exec(s.trim());
  if (!m) return undefined;
  let h = Number(m[1]);
  const min = Number(m[2] ?? 0);
  const ap = m[3]?.replace(/\./g, "");
  if (ap === "pm" && h < 12) h += 12;
  if (ap === "am" && h === 12) h = 0;
  if (h === 24) h = 0;
  if (h > 23 || min > 59) return undefined;
  return `${String(h).padStart(2, "0")}:${String(min).padStart(2, "0")}`;
}

/** "10:00-23:00", "10 AM – 11 PM", "24x7" -> [opensAt, closesAt]. */
function parseHours(v: unknown): [string, string] | undefined {
  const s = str(v)?.toLowerCase();
  if (!s) return undefined;
  if (/24\s*[x/*]\s*7|24\s*hours|always/.test(s)) return ["00:00", "23:59"];
  const parts = s.split(/\s*(?:-|–|—|to)\s*/);
  if (parts.length !== 2) return undefined;
  const a = parseTime(parts[0]);
  const b = parseTime(parts[1]);
  return a && b ? [a, b] : undefined;
}

const hash = (s: string) => createHash("sha1").update(s).digest("hex").slice(0, 12);

// ---------------------------------------------------------------------------
// Record classification
// ---------------------------------------------------------------------------

const NESTED_DISH_KEYS = ["dishes", "menu", "items", "menuitems", "menulist", "fooditems"];
const RESTAURANT_REF_KEYS = ["restaurantid", "restaurant_id", "restid", "rid", "storeid", "outletid", "vendorid"];
const RESTAURANT_NAME_REF_KEYS = ["restaurantname", "restaurant", "storename", "outletname", "vendorname"];

function nestedDishes(m: Map<string, unknown>): Rec[] | undefined {
  for (const k of NESTED_DISH_KEYS) {
    const v = m.get(k);
    if (Array.isArray(v) && v.some(isPlainObject)) return v.filter(isPlainObject);
    if (isPlainObject(v)) {
      // Menu grouped by category: {"Starters": [...], "Mains": [...]}
      const flat = Object.values(v).flatMap((g) => (Array.isArray(g) ? g.filter(isPlainObject) : []));
      if (flat.length) return flat;
    }
  }
  return undefined;
}

type Kind = "restaurant" | "dish" | "skip";

function classify(m: Map<string, unknown>, groupKey: string): Kind {
  if (/intent|eval|prompt|scenario|test/i.test(groupKey)) return "skip";
  if (nestedDishes(m)) return "restaurant";
  const hasPrice = pick(m, "price", "priceinr", "cost", "mrp", "amount", "rate") !== undefined;
  const hasRestRef = [...RESTAURANT_REF_KEYS, ...RESTAURANT_NAME_REF_KEYS].some((k) => m.has(normKey(k)));
  if (hasPrice && hasRestRef) return "dish";
  const looksLikeRestaurant =
    pick(m, "cuisine", "cuisines", "cuisinetype") !== undefined ||
    pick(m, "lat", "latitude") !== undefined ||
    pick(m, "opensat", "opentime", "hours", "openhours", "openinghours", "timings") !== undefined;
  if (looksLikeRestaurant && pick(m, "name", "restaurantname", "title") !== undefined) return "restaurant";
  if (hasPrice) return "dish";
  const g = groupKey.toLowerCase();
  if (/restaurant|outlet|store/.test(g)) return "restaurant";
  if (/dish|menu|item/.test(g)) return "dish";
  return "skip";
}

// ---------------------------------------------------------------------------
// Normalisation into rows
// ---------------------------------------------------------------------------

interface RestaurantRow {
  id: string;
  name: string;
  description: string;
  cuisine: string;
  city: string;
  lat: number;
  lng: number;
  rating: number;
  priceBand: number;
  isOpen: boolean;
  opensAt: string;
  closesAt: string;
}

interface DishRow {
  id: string;
  restaurantId: string;
  name: string;
  description: string;
  price: number;
  diet: Diet;
  spiceLevel: SpiceLevel;
  allergens: string;
  prepTimeMin: number;
  rating: number;
  isAvailable: boolean;
}

interface PendingDish {
  m: Map<string, unknown>;
  sourceId?: string;
  /** Set for nested dishes. */
  restaurantId?: string;
  restaurantRef?: string;
  restaurantNameRef?: string;
  cityRef?: string;
}

const warnings: string[] = [];
const warn = (msg: string) => {
  warnings.push(msg);
};

function toRestaurant(m: Map<string, unknown>, seenIds: Set<string>): RestaurantRow | null {
  const name = str(pick(m, "name", "restaurantname", "title"));
  const city = str(pick(m, "city", "locationcity", "town"));
  if (!name || !city) {
    warn(`skipped restaurant without name/city: ${JSON.stringify(Object.fromEntries(m)).slice(0, 120)}`);
    return null;
  }

  let lat = num(pick(m, "lat", "latitude", "locationlat"));
  let lng = num(pick(m, "lng", "lon", "long", "longitude", "locationlng", "locationlon"));
  if (lat === undefined || lng === undefined) {
    const coords = pick(m, "coordinates", "coords", "latlng", "geo");
    if (Array.isArray(coords) && coords.length === 2) [lat, lng] = coords.map(Number);
  }
  if (lat === undefined || lng === undefined || !Number.isFinite(lat) || !Number.isFinite(lng)) {
    const centre = CITY_COORDS[city.toLowerCase()];
    if (!centre) {
      warn(`skipped restaurant "${name}" (${city}): no coordinates and unknown city`);
      return null;
    }
    // Deterministic jitter (~±2 km) around the city centre.
    const h = parseInt(hash(`${name}|${city}`).slice(0, 8), 16);
    lat = centre.lat + (((h & 0xffff) / 0xffff) - 0.5) * 0.036;
    lng = centre.lng + ((((h >>> 16) & 0xffff) / 0xffff) - 0.5) * 0.036;
    warn(`restaurant "${name}" has no coordinates: placed near the ${city} centre`);
  }

  const closedFlag = bool(pick(m, "isclosed", "closed", "temporarilyclosed"));
  const openFlag = bool(pick(m, "isopen", "open", "opennow", "status", "accepting", "acceptingorders"));
  const isOpen = openFlag ?? (closedFlag === undefined ? true : !closedFlag);

  const hours = parseHours(pick(m, "hours", "openhours", "openinghours", "timings", "timing", "businesshours"));
  const opensAt = parseTime(pick(m, "opensat", "opentime", "openingtime", "opens", "openfrom")) ?? hours?.[0] ?? "00:00";
  const closesAt = parseTime(pick(m, "closesat", "closetime", "closingtime", "closes", "opentill")) ?? hours?.[1] ?? "23:59";

  const rating = num(pick(m, "rating", "avgrating", "stars", "averagerating"));
  const sourceId = str(pick(m, "id", "restaurantid", "restid", "rid", "_id", "code", "uuid"));
  let id = sourceId ?? `r_${hash(`${name.toLowerCase()}|${city.toLowerCase()}`)}`;
  if (seenIds.has(id)) {
    warn(`duplicate restaurant id "${id}": suffixing`);
    let n = 2;
    while (seenIds.has(`${id}-${n}`)) n++;
    id = `${id}-${n}`;
  }
  seenIds.add(id);

  return {
    id,
    name,
    description: str(pick(m, "description", "about", "desc", "tagline", "summary")) ?? "",
    cuisine: str(pick(m, "cuisine", "cuisines", "cuisinetype", "category", "categories")) ?? "Other",
    city,
    lat,
    lng,
    rating: rating === undefined ? 0 : Math.max(0, Math.min(5, rating)),
    priceBand: Math.max(0, Math.min(4, Math.round(num(pick(m, "priceband", "pricelevel", "pricerange", "costband")) ?? 0))),
    isOpen,
    opensAt,
    closesAt,
  };
}

/** Diet from explicit labels, then boolean flags, then tags; unknown -> nonveg (fail safe). */
function dishDiet(m: Map<string, unknown>, name: string): Diet {
  const label = pick(m, "diet", "diettype", "dietary", "dietarytype", "vegnonveg", "foodtype", "type", "vegtype", "classification");
  const fromLabel = normalizeDiet(typeof label === "boolean" ? undefined : label);
  const jainFlag = bool(pick(m, "isjain", "jain", "jainfriendly"));
  // e.g. {"veg_type": "veg", "jain_friendly": true}: a vegetarian dish that is also Jain.
  if (fromLabel === "veg" && jainFlag === true) return "jain";
  if (fromLabel) return fromLabel;

  if (jainFlag === true) return "jain";
  if (bool(pick(m, "isnonveg", "nonveg", "isnonvegetarian")) === true) return "nonveg";
  if (bool(pick(m, "containsegg", "hasegg", "egg", "iseggetarian", "eggetarian")) === true) return "eggetarian";
  const vegFlag = bool(pick(m, "isveg", "veg", "vegetarian", "isvegetarian"));
  if (vegFlag !== undefined) return vegFlag ? "veg" : "nonveg";

  const tags = pick(m, "tags", "labels", "dietarytags");
  const tagList = Array.isArray(tags) ? tags.map(String) : typeof tags === "string" ? tags.split(/[,;|]/) : [];
  const fromTags = tagList.map(normalizeDiet).filter((d): d is Diet => d !== null);
  if (fromTags.length) {
    // Most permissive tag wins (a dish tagged both "veg" and "egg" contains egg).
    const rank: Diet[] = ["jain", "veg", "eggetarian", "nonveg"];
    return fromTags.sort((a, b) => rank.indexOf(b) - rank.indexOf(a))[0];
  }

  warn(`dish "${name}" has no recognisable diet: treated as nonveg`);
  return "nonveg";
}

function toDish(p: PendingDish, restaurantId: string, seenIds: Set<string>, idPrefixNeeded: boolean): DishRow | null {
  const { m } = p;
  const name = str(pick(m, "name", "dishname", "itemname", "title", "dish", "item"));
  const price = num(pick(m, "price", "priceinr", "cost", "mrp", "amount", "rate"));
  if (!name || price === undefined || price < 0) {
    warn(`skipped dish without name/price in restaurant ${restaurantId}: ${name ?? "(no name)"}`);
    return null;
  }

  const spice = normalizeSpiceLevel(pick(m, "spicelevel", "spice", "spiciness", "heat", "spicy", "spicyness"));
  const prep = num(pick(m, "preptimemin", "preptime", "preparationtime", "preptimeminutes", "prepminutes", "cooktime", "cookingtime"));
  const outOfStock = bool(pick(m, "outofstock", "soldout"));
  const available = bool(pick(m, "isavailable", "available", "instock", "availability"));

  let id: string;
  if (p.sourceId) id = idPrefixNeeded ? `${restaurantId}:${p.sourceId}` : p.sourceId;
  else id = `${restaurantId}:d_${hash(name.toLowerCase())}`;
  if (seenIds.has(id)) {
    let n = 2;
    while (seenIds.has(`${id}-${n}`)) n++;
    id = `${id}-${n}`;
  }
  seenIds.add(id);

  return {
    id,
    restaurantId,
    name,
    description: str(pick(m, "description", "desc", "about", "details")) ?? "",
    price: Math.round(price),
    diet: dishDiet(m, name),
    spiceLevel: spice ?? "none",
    allergens: stringifyStringArray(normalizeAllergens(pick(m, "allergens", "allergen", "allergeninfo", "allergeninformation", "contains"))),
    prepTimeMin: prep !== undefined && prep > 0 ? Math.round(prep) : 20,
    rating: Math.max(0, Math.min(5, num(pick(m, "rating", "avgrating", "stars")) ?? 0)),
    isAvailable: available ?? (outOfStock === undefined ? true : !outOfStock),
  };
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

function buildCatalog(dataDir: string) {
  const files = listFiles(dataDir);
  if (files.length === 0) throw new Error(`No .json/.jsonl/.csv files found in ${dataDir}`);

  const restaurants: RestaurantRow[] = [];
  const pending: PendingDish[] = [];
  const restaurantIds = new Set<string>();
  /** source id (as given in the dataset) -> our restaurant id */
  const bySourceId = new Map<string, string>();
  const byName = new Map<string, string[]>();
  const byNameCity = new Map<string, string>();

  for (const file of files) {
    let groups: { key: string; records: Rec[] }[];
    try {
      groups = loadFile(file);
    } catch (err) {
      warn(`could not parse ${path.relative(dataDir, file)}: ${(err as Error).message}`);
      continue;
    }
    let used = 0;
    for (const { key, records } of groups) {
      for (const rec of records) {
        const m = indexRecord(rec);
        const kind = classify(m, key);
        if (kind === "skip") continue;
        used++;
        if (kind === "restaurant") {
          const row = toRestaurant(m, restaurantIds);
          if (!row) continue;
          restaurants.push(row);
          const src = str(pick(m, "id", "restaurantid", "restid", "rid", "_id", "code", "uuid"));
          if (src) bySourceId.set(src, row.id);
          const nameKey = row.name.toLowerCase();
          byName.set(nameKey, [...(byName.get(nameKey) ?? []), row.id]);
          byNameCity.set(`${nameKey}|${row.city.toLowerCase()}`, row.id);
          for (const d of nestedDishes(m) ?? []) {
            const dm = indexRecord(d);
            pending.push({ m: dm, sourceId: str(pick(dm, "id", "dishid", "itemid", "_id", "sku", "code")), restaurantId: row.id });
          }
        } else {
          pending.push({
            m,
            sourceId: str(pick(m, "id", "dishid", "itemid", "_id", "sku", "code")),
            restaurantRef: str(pick(m, ...RESTAURANT_REF_KEYS)),
            restaurantNameRef: str(pick(m, ...RESTAURANT_NAME_REF_KEYS)),
            cityRef: str(pick(m, "city")),
          });
        }
      }
    }
    console.log(`  read ${path.relative(dataDir, file)}: ${used} catalog record(s)`);
  }

  // Resolve each dish's restaurant.
  const resolved: { p: PendingDish; restaurantId: string }[] = [];
  for (const p of pending) {
    let rid = p.restaurantId;
    if (!rid && p.restaurantRef) rid = bySourceId.get(p.restaurantRef) ?? (restaurantIds.has(p.restaurantRef) ? p.restaurantRef : undefined);
    if (!rid && p.restaurantNameRef) {
      const nameKey = p.restaurantNameRef.toLowerCase();
      rid = bySourceId.get(p.restaurantNameRef) ?? (p.cityRef ? byNameCity.get(`${nameKey}|${p.cityRef.toLowerCase()}`) : undefined);
      if (!rid) {
        const candidates = byName.get(nameKey) ?? [];
        if (candidates.length === 1) rid = candidates[0];
        else if (candidates.length > 1) warn(`dish restaurant name "${p.restaurantNameRef}" is ambiguous: skipped`);
      }
    }
    if (!rid) {
      warn(`skipped dish "${str(pick(p.m, "name", "dishname", "itemname")) ?? "?"}": restaurant not found (${p.restaurantRef ?? p.restaurantNameRef ?? "no reference"})`);
      continue;
    }
    resolved.push({ p, restaurantId: rid });
  }

  // Dish ids from the dataset are kept verbatim unless they collide across
  // restaurants (e.g. per-restaurant numbering 1, 2, 3); then prefix them all.
  const counts = new Map<string, number>();
  for (const { p } of resolved) if (p.sourceId) counts.set(p.sourceId, (counts.get(p.sourceId) ?? 0) + 1);
  const prefixNeeded = [...counts.values()].some((n) => n > 1);
  if (prefixNeeded) warn("dish ids repeat across restaurants: prefixed with the restaurant id");

  // One spelling per city ("bengaluru" and "Bengaluru" -> first one seen).
  const citySpelling = new Map<string, string>();
  for (const r of restaurants) {
    const key = r.city.toLowerCase();
    r.city = citySpelling.get(key) ?? (citySpelling.set(key, r.city), r.city);
  }

  const dishIds = new Set<string>();
  const dishes = resolved
    .map(({ p, restaurantId }) => toDish(p, restaurantId, dishIds, prefixNeeded))
    .filter((d): d is DishRow => d !== null);

  return { files, restaurants, dishes };
}

async function inBatches<T>(items: T[], size: number, fn: (batch: T[]) => Promise<unknown>) {
  for (let i = 0; i < items.length; i += size) await fn(items.slice(i, i + size));
}

async function main() {
  const { dataDir, reset } = parseCli();
  try {
    if (!statSync(dataDir).isDirectory()) throw new Error();
  } catch {
    throw new Error(`Data directory not found: ${dataDir} (put the dataset in ./data or pass --dir / DATA_DIR)`);
  }

  console.log(`Seeding from ${dataDir}${reset ? " (reset)" : ""}`);
  const { restaurants, dishes } = buildCatalog(dataDir);
  if (restaurants.length === 0) throw new Error("No restaurants found in the dataset");

  if (reset) {
    await prisma.$transaction([
      prisma.cartItem.deleteMany(),
      prisma.orderConfirmation.deleteMany(),
      prisma.order.deleteMany(),
      prisma.dish.deleteMany(),
      prisma.restaurant.deleteMany(),
    ]);
    await inBatches(restaurants, 500, (b) => prisma.restaurant.createMany({ data: b }));
    await inBatches(dishes, 500, (b) => prisma.dish.createMany({ data: b }));
  } else {
    await inBatches(restaurants, 200, (b) =>
      prisma.$transaction(b.map((r) => prisma.restaurant.upsert({ where: { id: r.id }, create: r, update: r }))),
    );
    await inBatches(dishes, 200, (b) =>
      prisma.$transaction(b.map((d) => prisma.dish.upsert({ where: { id: d.id }, create: d, update: d }))),
    );

    // Remove rows that are no longer in the dataset.
    const keepDishes = dishes.map((d) => d.id);
    const keepRestaurants = restaurants.map((r) => r.id);
    const staleDishes = await prisma.dish.deleteMany({ where: { id: { notIn: keepDishes } } });
    const stale = await prisma.restaurant.findMany({
      where: { id: { notIn: keepRestaurants } },
      select: { id: true, _count: { select: { orders: true } } },
    });
    const deletable = stale.filter((r) => r._count.orders === 0).map((r) => r.id);
    const kept = stale.filter((r) => r._count.orders > 0).map((r) => r.id);
    await prisma.restaurant.deleteMany({ where: { id: { in: deletable } } });
    if (kept.length) await prisma.restaurant.updateMany({ where: { id: { in: kept } }, data: { isOpen: false } });
    if (staleDishes.count || stale.length) {
      console.log(`  removed ${staleDishes.count} stale dish(es), ${deletable.length} stale restaurant(s); ${kept.length} kept (have orders) and marked closed`);
    }
  }

  const diets = dishes.reduce<Record<string, number>>((acc, d) => ({ ...acc, [d.diet]: (acc[d.diet] ?? 0) + 1 }), {});
  const cities = new Set(restaurants.map((r) => r.city));
  console.log(
    `Seeded ${restaurants.length} restaurants (${restaurants.filter((r) => !r.isOpen).length} closed) in ${cities.size} cit${cities.size === 1 ? "y" : "ies"}, ` +
      `${dishes.length} dishes (${Object.entries(diets).map(([k, v]) => `${k}: ${v}`).join(", ")}).`,
  );
  if (warnings.length) {
    console.warn(`${warnings.length} warning(s):`);
    for (const w of warnings.slice(0, 25)) console.warn(`  - ${w}`);
    if (warnings.length > 25) console.warn(`  … and ${warnings.length - 25} more`);
  }
}

main()
  .catch((err) => {
    console.error(`Seed failed: ${(err as Error).message}`);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
