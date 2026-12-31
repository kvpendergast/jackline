import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { PublicOAuthApp } from "@jackline/shared";
import { pickSavedGoogleOauthAppId } from "./googleOauthApp.js";

function app(
  partial: Partial<PublicOAuthApp> & Pick<PublicOAuthApp, "id" | "name">,
): PublicOAuthApp {
  return {
    clientId: "client",
    authorizeUrl: null,
    tokenUrl: null,
    registrationUrl: null,
    hasClientSecret: true,
    linkedServerCount: 0,
    tenantId: "00000000-0000-4000-8000-000000000001",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...partial,
  };
}

describe("pickSavedGoogleOauthAppId", () => {
  it("picks the Google app with the most linked servers", () => {
    const picked = pickSavedGoogleOauthAppId([
      app({
        id: "00000000-0000-4000-8000-000000000010",
        name: "Linear",
        authorizeUrl: "https://linear.app/oauth/authorize",
        linkedServerCount: 9,
      }),
      app({
        id: "00000000-0000-4000-8000-000000000011",
        name: "Google Workspace",
        authorizeUrl: "https://accounts.google.com/o/oauth2/v2/auth",
        tokenUrl: "https://oauth2.googleapis.com/token",
        linkedServerCount: 2,
      }),
    ]);
    assert.equal(picked, "00000000-0000-4000-8000-000000000011");
  });

  it("returns empty when no Google app is saved", () => {
    assert.equal(pickSavedGoogleOauthAppId([]), "");
  });
});
