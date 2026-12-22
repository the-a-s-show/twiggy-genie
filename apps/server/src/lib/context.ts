/**
 * Order context: the meal period from the current time in India, plus the
 * current weather from Open-Meteo when coordinates are known. Used for the
 * chat's opening suggestion (GET /api/suggestions) and as a hint in the system
 * prompt. Weather is best effort: a 2 s timeout, a 15-minute cache per city,
 * and on any failure the context is time-of-day only. It never blocks chat.
 */
import { CITY_COORDS } from "./cities.js";

export type MealPeriod = "breakfast" | "lunch" | "evening snacks" | "dinner" | "late night";

export interface OrderContext {
  mealPeriod: MealPeriod;
  /** Banner text, e.g. "Rainy evening in Bengaluru? Try hot pakoras or masala chai". */
  label: string;
  /** e.g. "light rain, 24°C"; null when the weather is unknown. */
  weatherSummary: string | null;
  /** A prompt the chat can send when the banner is clicked. */
  suggestedPrompt: string;
}

/** Hour (0–23) in Asia/Kolkata. */
export function istHour(now: Date = new Date()): number {
  const h = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", hour: "2-digit", hourCycle: "h23" }).format(now);
  return Number(h) % 24;
}

export function mealPeriodFor(hour: number): MealPeriod {
  if (hour >= 6 && hour <= 11) return "breakfast";
  if (hour >= 12 && hour <= 15) return "lunch";
  if (hour >= 16 && hour <= 19) return "evening snacks";
  if (hour >= 20 && hour <= 23) return "dinner";
  return "late night";
}

// ---------------------------------------------------------------------------
// Weather
// ---------------------------------------------------------------------------

export type WeatherKind = "rain" | "storm" | "hot" | "cold" | "clear" | "cloudy" | "fog";

export interface Weather {
  kind: WeatherKind;
  tempC: number;
  summary: string;
}

/** WMO weather code (Open-Meteo `weather_code`) and temperature to a coarse kind. */
export function describeWeather(code: number, tempC: number): Weather {
  const t = Math.round(tempC);
  const words: [number[], string, WeatherKind][] = [
    [[95, 96, 99], "thunderstorm", "storm"],
    [[51, 53, 55, 56, 57], "drizzle", "rain"],
    [[61, 63, 65, 66, 67, 80, 81, 82], "rain", "rain"],
    [[71, 73, 75, 77, 85, 86], "snow", "cold"],
    [[45, 48], "fog", "fog"],
    [[2, 3], "cloudy", "cloudy"],
    [[0, 1], "clear", "clear"],
  ];
  const hit = words.find(([codes]) => codes.includes(code));
  let kind: WeatherKind = hit?.[2] ?? "cloudy";
  const word = hit?.[1] ?? "cloudy";
  if (kind !== "rain" && kind !== "storm") {
    if (t >= 33) kind = "hot";
    else if (t <= 16) kind = "cold";
  }
  return { kind, tempC: t, summary: `${word}, ${t}°C` };
}

const WEATHER_TTL_MS = 15 * 60_000;
const WEATHER_TIMEOUT_MS = 2_000;
const weatherCache = new Map<string, { at: number; weather: Weather | null }>();

/** Test hook: forget cached weather. */
export function clearWeatherCache() {
  weatherCache.clear();
}

async function fetchWeather(
  cityKey: string,
  lat: number,
  lng: number,
  fetchImpl: typeof fetch,
  nowMs: number,
): Promise<Weather | null> {
  const cached = weatherCache.get(cityKey);
  if (cached && nowMs - cached.at < WEATHER_TTL_MS) return cached.weather;

  let weather: Weather | null = null;
  try {
    const url =
      `https://api.open-meteo.com/v1/forecast?latitude=${lat.toFixed(4)}&longitude=${lng.toFixed(4)}` +
      `&current=temperature_2m,weather_code`;
    const res = await fetchImpl(url, { signal: AbortSignal.timeout(WEATHER_TIMEOUT_MS) });
    if (res.ok) {
      const body = (await res.json()) as { current?: { temperature_2m?: number; weather_code?: number } };
      const t = body.current?.temperature_2m;
      const c = body.current?.weather_code;
      if (typeof t === "number" && typeof c === "number") weather = describeWeather(c, t);
    }
  } catch {
    // Offline, slow or blocked: time-of-day only.
  }
  // Failures are cached too, so a dead network costs one timeout per 15 minutes.
  weatherCache.set(cityKey, { at: nowMs, weather });
  return weather;
}

// ---------------------------------------------------------------------------
// Suggestions
// ---------------------------------------------------------------------------

const PERIOD_WORD: Record<MealPeriod, string> = {
  breakfast: "morning",
  lunch: "afternoon",
  "evening snacks": "evening",
  dinner: "night",
  "late night": "late night",
};

/** What usually fits each meal period, and the prompt to send for it. */
const PERIOD_IDEA: Record<MealPeriod, { idea: string; prompt: string }> = {
  breakfast: { idea: "dosa, idli or a filter coffee", prompt: "Suggest a South Indian breakfast, like dosa or idli with filter coffee" },
  lunch: { idea: "a biryani, a thali or a quick meal", prompt: "Suggest a filling lunch: biryani, a thali or a quick meal" },
  "evening snacks": { idea: "chai with street food or snacks", prompt: "Suggest evening snacks and chai, something like street food" },
  dinner: { idea: "a hearty dinner, with dessert after", prompt: "Suggest a hearty dinner, and a dessert to go with it" },
  "late night": { idea: "a late-night bite or a dessert", prompt: "What's good for a late-night bite or a dessert right now?" },
};

/** Weather wins over the meal period when it changes what people crave. */
const WEATHER_IDEA: Partial<Record<WeatherKind, { adjective: string; idea: string; prompt: string }>> = {
  rain: { adjective: "Rainy", idea: "hot pakoras or masala chai", prompt: "It's raining. Suggest hot pakoras, bhajji or masala chai" },
  storm: { adjective: "Stormy", idea: "hot pakoras or masala chai", prompt: "It's stormy outside. Suggest something hot and comforting like pakoras or chai" },
  hot: { adjective: "Hot", idea: "something cool, like lassi, ice cream or a light meal", prompt: "It's hot today. Suggest something cool or light: lassi, ice cream or a salad" },
  cold: { adjective: "Chilly", idea: "soup, hot chai or something warm", prompt: "It's chilly. Suggest something warm: soup, hot chai or a comforting meal" },
};

export function buildOrderContext(city: string, hour: number, weather: Weather | null): OrderContext {
  const mealPeriod = mealPeriodFor(hour);
  const place = city.trim() || "your city";
  const period = PERIOD_IDEA[mealPeriod];
  const w = weather ? WEATHER_IDEA[weather.kind] : undefined;

  const label = w
    ? `${w.adjective} ${PERIOD_WORD[mealPeriod]} in ${place}? Try ${w.idea}`
    : `${mealPeriod[0].toUpperCase()}${mealPeriod.slice(1)} time in ${place}? Try ${period.idea}`;
  return {
    mealPeriod,
    label,
    weatherSummary: weather?.summary ?? null,
    suggestedPrompt: w?.prompt ?? period.prompt,
  };
}

/**
 * The context for a user. Without coordinates of their own, the city centre
 * is used when the city is known; otherwise the weather is skipped.
 */
export async function getOrderContext(
  city: string,
  lat: number | null,
  lng: number | null,
  opts: { now?: Date; fetchImpl?: typeof fetch } = {},
): Promise<OrderContext> {
  const now = opts.now ?? new Date();
  const cityKey = city.trim().toLowerCase();
  const coords = lat != null && lng != null ? { lat, lng } : CITY_COORDS[cityKey];
  const weather = coords && cityKey ? await fetchWeather(cityKey, coords.lat, coords.lng, opts.fetchImpl ?? fetch, now.getTime()) : null;
  return buildOrderContext(city, istHour(now), weather);
}
