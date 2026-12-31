import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  firstPartyGoogleApiTool,
  firstPartyGoogleApiTools,
  GMAIL_API_TOOLS,
  GOOGLE_CALENDAR_API_TOOLS,
  isFirstPartyGoogleApiConnector,
} from "./firstParty.js";

describe("first-party Google API tools", () => {
  it("recognizes only the REST catalog keys", () => {
    assert.equal(isFirstPartyGoogleApiConnector("gmail_api"), true);
    assert.equal(isFirstPartyGoogleApiConnector("google_calendar_api"), true);
    assert.equal(isFirstPartyGoogleApiConnector("gmail"), false);
    assert.equal(isFirstPartyGoogleApiConnector("google_calendar"), false);
  });

  it("uses tool names distinct from the Workspace MCP servers", () => {
    for (const tool of GMAIL_API_TOOLS) {
      assert.match(tool.name, /^gmail_api_/);
    }
    for (const tool of GOOGLE_CALENDAR_API_TOOLS) {
      assert.match(tool.name, /^calendar_api_/);
    }
  });

  it("marks archive as non-destructive and idempotent", () => {
    const archive = firstPartyGoogleApiTool(
      "gmail_api",
      "gmail_api_archive_threads",
    );
    assert.ok(archive);
    assert.equal(archive.annotations.readOnlyHint, false);
    assert.equal(archive.annotations.destructiveHint, false);
    assert.equal(archive.annotations.idempotentHint, true);
  });

  it("does not include send or trash tools", () => {
    const names = (firstPartyGoogleApiTools("gmail_api") ?? []).map(
      (tool) => tool.name,
    );
    assert.equal(names.some((name) => /send|trash|delete/i.test(name)), false);
  });
});
