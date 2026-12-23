import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { editDistance, restaurantNameBonus } from "./commerce.js";

const tokens = (q: string) => q.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((t) => t.length >= 2);

describe("restaurantNameBonus", () => {
  it("finds a misheard name with its number", () => {
    assert.equal(restaurantNameBonus(tokens("Order 2 idli sambar from Chart Tabar 34"), "Chaat Darbar 34"), 10);
  });
  it("finds a misheard name without its number when two words are close", () => {
    assert.equal(restaurantNameBonus(tokens("chart tabar"), "Chaat Darbar 34"), 5);
  });
  it("does not favour another restaurant that shares one word", () => {
    assert.equal(restaurantNameBonus(tokens("Chart Tabar 34"), "Dosa Darbar 58"), 0);
  });
  it("ignores a quantity that equals a restaurant's number", () => {
    assert.equal(restaurantNameBonus(tokens("10 paneer biryanis"), "Tiffin Hub 10"), 0);
  });
  it("does not treat one dish or taste word as a name", () => {
    assert.equal(restaurantNameBonus(tokens("something spicy under 300"), "Spice House 64"), 0);
    assert.equal(restaurantNameBonus(tokens("paneer biryani"), "Biryani Hub 70"), 0);
  });
  it("still credits an exact name", () => {
    assert.equal(restaurantNameBonus(tokens("Tiffin Express 76"), "Tiffin Express 76"), 10);
  });
});

describe("editDistance", () => {
  it("counts edits", () => {
    assert.equal(editDistance("chart", "chaat"), 1);
    assert.equal(editDistance("tabar", "darbar"), 2);
    assert.equal(editDistance("same", "same"), 0);
  });
});
