import type { User } from "@prisma/client";
import { parseStringArray } from "./json.js";

export type PublicUser = Omit<User, "passwordHash" | "allergens"> & { allergens: string[] };

/** Strip secrets and decode JSON columns before sending a user to a client. */
export function toPublicUser(user: User): PublicUser {
  const { passwordHash: _omit, allergens, ...rest } = user;
  return { ...rest, allergens: parseStringArray(allergens) };
}
