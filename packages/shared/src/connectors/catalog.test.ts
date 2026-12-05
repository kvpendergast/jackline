import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { getConnectorPreset } from "./catalog.js";

const GOOGLE_KEYS = [
  "gmail",
  "google_drive",
  "google_calendar",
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
});
