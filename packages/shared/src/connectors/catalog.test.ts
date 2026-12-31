import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { getConnectorPreset } from "./catalog.js";

const GOOGLE_KEYS = [
  "gmail",
  "gmail_api",
  "google_drive",
  "google_drive_api",
  "google_calendar",
  "google_calendar_api",
  "gcp_compute_engine",
  "gcp_cloud_logging",
  "gcp_resource_manager",
] as const;

describe("Google connector presets", () => {
  it("does not ask Google to include previously granted scopes", () => {
    for (const key of GOOGLE_KEYS) {
      const preset = getConnectorPreset(key);
      assert.ok(preset, key);
      assert.equal(
        preset?.oauthAuthorizeExtraParams?.["include_granted_scopes"],
        undefined,
        key,
      );
    }
  });

  it("requests only each service's own scopes", () => {
    assert.equal(
      getConnectorPreset("gcp_cloud_logging")?.oauthScopes,
      "https://www.googleapis.com/auth/logging.read",
    );
    assert.equal(
      getConnectorPreset("gcp_resource_manager")?.oauthScopes,
      "https://www.googleapis.com/auth/cloud-platform.read-only",
    );
    assert.equal(
      getConnectorPreset("gcp_compute_engine")?.oauthScopes,
      "https://www.googleapis.com/auth/compute.readonly",
    );
  });

  it("catalogs Gmail API and Calendar API as separate REST servers", () => {
    const gmailMcp = getConnectorPreset("gmail");
    const gmailApi = getConnectorPreset("gmail_api");
    const calendarMcp = getConnectorPreset("google_calendar");
    const calendarApi = getConnectorPreset("google_calendar_api");
    assert.equal(gmailMcp?.kind, "mcp");
    assert.equal(gmailApi?.kind, "api");
    assert.equal(gmailApi?.baseUrl, "https://gmail.googleapis.com");
    assert.equal(
      gmailApi?.oauthScopes,
      "https://www.googleapis.com/auth/gmail.modify",
    );
    assert.equal(gmailApi?.oauthAuthorizeUrl, gmailMcp?.oauthAuthorizeUrl);
    assert.equal(gmailApi?.oauthTokenUrl, gmailMcp?.oauthTokenUrl);
    assert.equal(calendarMcp?.kind, "mcp");
    assert.equal(calendarApi?.kind, "api");
    assert.equal(
      calendarApi?.baseUrl,
      "https://www.googleapis.com/calendar/v3",
    );
    assert.equal(
      calendarApi?.oauthScopes,
      "https://www.googleapis.com/auth/calendar.calendarlist.readonly https://www.googleapis.com/auth/calendar.events",
    );
    assert.notEqual(gmailApi?.key, gmailMcp?.key);
    assert.notEqual(calendarApi?.key, calendarMcp?.key);
  });

  it("catalogs Drive API as a separate REST server", () => {
    const driveMcp = getConnectorPreset("google_drive");
    const driveApi = getConnectorPreset("google_drive_api");
    assert.equal(driveMcp?.kind, "mcp");
    assert.equal(driveApi?.kind, "api");
    assert.equal(driveApi?.baseUrl, "https://www.googleapis.com/drive/v3");
    assert.equal(
      driveApi?.oauthScopes,
      "https://www.googleapis.com/auth/drive",
    );
    assert.equal(driveApi?.oauthAuthorizeUrl, driveMcp?.oauthAuthorizeUrl);
    assert.equal(driveApi?.oauthTokenUrl, driveMcp?.oauthTokenUrl);
    assert.notEqual(driveApi?.key, driveMcp?.key);
    assert.equal(
      driveMcp?.oauthScopes,
      "https://www.googleapis.com/auth/drive.readonly https://www.googleapis.com/auth/drive.file",
    );
  });
});
