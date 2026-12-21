import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { TOOL_DECLARATIONS, isExplicitConfirmation, toContents } from "./agent.js";

describe("isExplicitConfirmation", () => {
  it("accepts explicit confirmations", () => {
    for (const m of ["yes", "Yes, confirm", "confirm", "Yes, I confirm the total of ₹2,190.", "go ahead", "ok place it", "haan", "Sure, place the order"]) {
      assert.equal(isExplicitConfirmation(m), true, m);
    }
  });
  it("rejects questions, edits and hedges", () => {
    for (const m of ["order food", "what's in my cart?", "no", "yes but wait", "make it two", "yes, change it to paneer instead", "not yet", "cancel that order", "Remove the raita and place the order"]) {
      assert.equal(isExplicitConfirmation(m), m === "Remove the raita and place the order", m);
    }
  });
});

describe("TOOL_DECLARATIONS", () => {
  it("declares exactly the 8 MCP tools with Gemini-safe schemas", () => {
    assert.deepEqual(TOOL_DECLARATIONS.map((t) => t.name), [
      "search_restaurants", "get_menu", "add_to_cart", "view_cart", "preview_order", "place_order", "track_order", "cancel_order",
    ]);
    const text = JSON.stringify(TOOL_DECLARATIONS);
    assert.doesNotMatch(text, /\$schema|exclusiveM/);
    const place = TOOL_DECLARATIONS.find((t) => t.name === "place_order")!.parametersJsonSchema;
    assert.deepEqual(place.required, ["confirmationId"]);
    assert.equal(place.additionalProperties, false);
  });
});

describe("toContents", () => {
  it("maps assistant to model and appends the new message", () => {
    const c = toContents([{ role: "user", content: "a" }, { role: "assistant", content: "b" }], "c");
    assert.deepEqual(c.map((x) => [x.role, x.parts?.[0]?.text]), [["user", "a"], ["model", "b"], ["user", "c"]]);
  });
});
