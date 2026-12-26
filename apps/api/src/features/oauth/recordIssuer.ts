import {
  discoverAuthorizationServerIssuerFromAuthorizeUrl,
  discoverMcpOAuthMetadata,
  type DiscoverFetch,
} from "@jackline/shared";

export type RecordedAuthorizationIssuer = {
  expectedIssuer: string | null;
  issParameterSupported: boolean;
};

/**
 * Resolve the issuer to bind to pending Connect state (MCP Authorization
 * Response Validation). Prefer MCP PRM/AS discovery; fall back to AS metadata
 * from the authorize URL. User-supplied URLs must use the SSRF-guarded fetch.
 *
 * Failure to discover metadata is not fatal: catalog providers often omit
 * RFC 8414 documents. In that case `iss` is still compared when present, and
 * a missing `iss` is allowed because advertisement is unknown.
 */
export async function recordExpectedIssuer(input: {
  kind: string;
  baseUrl: string;
  authorizeUrl: string;
  fetch: DiscoverFetch;
}): Promise<RecordedAuthorizationIssuer> {
  if (input.kind === "mcp") {
    try {
      const discovered = await discoverMcpOAuthMetadata(input.baseUrl, {
        fetch: input.fetch,
      });
      if (discovered.isOk() && discovered.value.issuer) {
        return {
          expectedIssuer: discovered.value.issuer,
          issParameterSupported:
            discovered.value.authorizationResponseIssParameterSupported === true,
        };
      }
    } catch {
      // Discovery is best-effort at Connect start; callback still validates
      // a present `iss` against whatever we recorded (or rejects if none).
    }
  }

  try {
    const fromAuthorize = await discoverAuthorizationServerIssuerFromAuthorizeUrl(
      input.authorizeUrl,
      { fetch: input.fetch },
    );
    if (fromAuthorize.isOk()) {
      return {
        expectedIssuer: fromAuthorize.value.issuer,
        issParameterSupported:
          fromAuthorize.value.authorizationResponseIssParameterSupported,
      };
    }
  } catch {
    // Same best-effort policy as MCP discovery.
  }

  return { expectedIssuer: null, issParameterSupported: false };
}
