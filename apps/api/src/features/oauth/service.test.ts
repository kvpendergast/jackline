import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildOAuthAuthorizeUrl,
  getConnectorPreset,
} from "@jackline/shared";
import { connectAuthorizeQuery } from "./connectAuthorize.js";

describe("oauth Connect authorize URL", () => {
  it("does not send include_granted_scopes on the Google auth URL", () => {
    const preset = getConnectorPreset("gmail");
    assert.ok(preset?.oauthAuthorizeUrl);
    const query = connectAuthorizeQuery({
      authorizeUrl: preset.oauthAuthorizeUrl,
      catalogExtraParams: {
        ...(preset.oauthAuthorizeExtraParams ?? {}),
        include_granted_scopes: "true",
      },
      oauthScopes: preset.oauthScopes,
    });
    const url = new URL(
      buildOAuthAuthorizeUrl({
        authorizeUrl: preset.oauthAuthorizeUrl,
        clientId: "example-client.apps.googleusercontent.com",
        redirectUri: "https://jackline.example.com/oauth/callback",
        state: "state-example",
        codeChallenge: "challenge-example",
        scopes: query.scopes,
        extraParams: query.extraParams,
      }),
    );
    assert.equal(url.searchParams.get("include_granted_scopes"), null);
    assert.equal(url.searchParams.get("access_type"), "offline");
    assert.equal(url.searchParams.get("prompt"), "select_account consent");
    assert.match(
      url.searchParams.get("scope") ?? "",
      /https:\/\/www\.googleapis\.com\/auth\/gmail\.readonly/,
    );
    assert.match(url.searchParams.get("scope") ?? "", /\bopenid\b/);
    assert.match(url.searchParams.get("scope") ?? "", /\bemail\b/);
  });
});
