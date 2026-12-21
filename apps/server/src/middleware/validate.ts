import type { Response } from "express";
import type { z } from "zod";

/** Parse `data` with `schema`; on failure send a 400 and return null. */
export function parseOr400<T extends z.ZodType>(schema: T, data: unknown, res: Response): z.infer<T> | null {
  const result = schema.safeParse(data);
  if (!result.success) {
    res.status(400).json({
      error: "Validation failed",
      issues: result.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
    });
    return null;
  }
  return result.data;
}
