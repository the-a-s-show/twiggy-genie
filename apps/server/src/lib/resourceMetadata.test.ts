import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { PROTECTED_RESOURCE_PATH, protectedResourceMetadata, wwwAuthenticate } from "./resourceMetadata.js";

describe("RFC 9728 metadata", () => {
  it("describes /mcp as a bearer-header resource and points at the eval token route", () => {
    const m = protectedResourceMetadata("https://genie.example/");
    assert.equal(m.resource, "https://genie.example/mcp");
    assert.deepEqual(m.bearer_methods_supported, ["header"]);
    assert.match(m.documentation, /POST https:\/\/genie\.example\/api\/eval\/token/);
  });
  it("points WWW-Authenticate at the metadata document", () => {
    assert.equal(
      wwwAuthenticate("http://localhost:3001"),
      `Bearer realm="twiggy-genie", resource_metadata="http://localhost:3001${PROTECTED_RESOURCE_PATH}"`,
    );
  });
});
