import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { AddGroupItemArgs } from "./group.js";

describe("AddGroupItemArgs", () => {
  it("lets a large quantity through so addGroupItem can answer QUANTITY_LIMIT", () => {
    const r = AddGroupItemArgs.safeParse({ guestName: "Ravi", dishId: "R070-D18", quantity: 50 });
    assert.equal(r.success, true);
  });
  it("still rejects zero, negative and fractional quantities", () => {
    for (const quantity of [0, -1, 1.5, "abc"]) {
      assert.equal(AddGroupItemArgs.safeParse({ guestName: "Ravi", dishId: "R070-D18", quantity }).success, false, String(quantity));
    }
  });
  it("defaults quantity to 1", () => {
    assert.equal(AddGroupItemArgs.parse({ guestName: "Ravi", dishId: "R070-D18" }).quantity, 1);
  });
});
