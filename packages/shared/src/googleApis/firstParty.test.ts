import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  firstPartyGoogleApiTool,
  firstPartyGoogleApiTools,
  GMAIL_API_TOOLS,
  GOOGLE_CALENDAR_API_TOOLS,
  GOOGLE_DRIVE_API_TOOLS,
  isFirstPartyGoogleApiConnector,
} from "./firstParty.js";

describe("first-party Google API tools", () => {
  it("recognizes only the REST catalog keys", () => {
    assert.equal(isFirstPartyGoogleApiConnector("gmail_api"), true);
    assert.equal(isFirstPartyGoogleApiConnector("google_calendar_api"), true);
    assert.equal(isFirstPartyGoogleApiConnector("google_drive_api"), true);
    assert.equal(isFirstPartyGoogleApiConnector("gmail"), false);
    assert.equal(isFirstPartyGoogleApiConnector("google_calendar"), false);
    assert.equal(isFirstPartyGoogleApiConnector("google_drive"), false);
  });

  it("uses tool names distinct from the Workspace MCP servers", () => {
    for (const tool of GMAIL_API_TOOLS) {
      assert.match(tool.name, /^gmail_api_/);
    }
    for (const tool of GOOGLE_CALENDAR_API_TOOLS) {
      assert.match(tool.name, /^calendar_api_/);
    }
    for (const tool of GOOGLE_DRIVE_API_TOOLS) {
      assert.match(tool.name, /^drive_api_/);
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

  it("does not include Drive delete, trash, or sharing tools", () => {
    const names = (firstPartyGoogleApiTools("google_drive_api") ?? []).map(
      (tool) => tool.name,
    );
    assert.equal(
      names.some((name) => /delete|trash|share|permission|owner/i.test(name)),
      false,
    );
    const read = firstPartyGoogleApiTool("google_drive_api", "drive_api_read_file");
    assert.ok(read);
    assert.equal(read.annotations.readOnlyHint, true);
    const create = firstPartyGoogleApiTool(
      "google_drive_api",
      "drive_api_create_file",
    );
    assert.ok(create);
    assert.equal(create.annotations.destructiveHint, false);
    assert.equal(create.annotations.idempotentHint, false);
  });
});
