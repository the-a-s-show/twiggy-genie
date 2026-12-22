/** Helpers for the JSON-encoded String columns (portable across SQLite/Postgres). */

export function parseStringArray(value: string | null | undefined): string[] {
  if (!value) return [];
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

export function stringifyStringArray(list: string[]): string {
  return JSON.stringify(list);
}
