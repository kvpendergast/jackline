export { loadConfig, getConfig, publicApiBaseUrl, publicMcpUrl, internalMcpUrl, webTrustedOrigins } from "./env/load.js";
export { formatEnvParseError } from "./env/formatEnvError.js";
export { buildPostgresUrl, resolvePostgresUrl, type PostgresUrlParts } from "./env/postgresUrl.js";
export { EnvSchema, type Env } from "./env/schema.js";
export {
  ErrorCode,
  JacklineError,
  UnauthorizedError,
  EmailNotVerifiedError,
  EmailNotConfiguredError,
  ForbiddenError,
  NotFoundError,
  BadRequestError,
  RateLimitedError,
  TenantLimitReachedError,
  NotImplementedError,
  EncryptionError,
  SetupError,
} from "./errors/index.js";
export { isSingleTenancy, isMultiTenancy, assertCanCreateTenant } from "./tenancy/index.js";
export {
  PLATFORM_GOOGLE_PROVIDER_ID,
  CREDENTIAL_PROVIDER_ID,
  emailDomain,
  normalizeAllowedDomain,
  normalizeAllowedDomains,
  tenantOidcProviderId,
  isTenantOidcProvider,
} from "./auth/emailDomain.js";
export * from "./types/index.js";
export {
  UpstreamOAuthSecretSchema,
  type UpstreamOAuthSecret,
  type ResolvedUpstreamBearer,
  parseUpstreamOAuthSecret,
  resolveOAuthAccessToken,
  resolveStoredOAuthAccessToken,
  type OAuthSecretLock,
  OAUTH_REFRESH_SKEW_MS,
  OAuthTokenEndpointError,
  OAuthRefreshTransientError,
  classifyOAuthRefreshFailure,
  type OAuthRefreshFailureClass,
  encodeOAuthSecretValue,
  upstreamSecretKind,
  OAUTH_CLIENT_SECRET_KIND,
  OAUTH_CALLBACK_PATH,
  oauthCallbackUrl,
  createPkcePair,
  createOAuthState,
  buildOAuthAuthorizeUrl,
  exchangeAuthorizationCode,
  registerDynamicOAuthClient,
  discoverMcpOAuthMetadata,
  discoverAuthorizationServerIssuerFromAuthorizeUrl,
  type PkcePair,
  type DiscoveredMcpOAuth,
  type DiscoverFetch,
  type AuthorizationServerIssuerRecord,
  parseResourceMetadataFromWwwAuthenticate,
  parseScopeFromWwwAuthenticate,
  wellKnownWithPathInsertion,
  authorizationServerMetadataUrls,
} from "./upstream/oauth.js";
export {
  validateAuthorizationResponseIss,
  type AuthorizationResponseIssInput,
} from "./upstream/oauthIss.js";
export {
  resolveServerOAuthClient,
  applyOAuthClientOverride,
  oauthAppSecretAad,
  OAUTH_APP_SECRET_AAD_KIND,
  type OAuthClientOverride,
  type OAuthAppClientRef,
  type ServerOAuthClientFields,
  type ResolvedServerOAuthClient,
} from "./upstream/oauthApps.js";
export {
  formatMcpToolName,
  sanitizeMcpNameSegment,
} from "./mcp/toolName.js";
export {
  DEFAULT_TOOL_INPUT_SCHEMA,
  advertisedInputSchema,
  asJsonSchemaObject,
  pickToolAnnotations,
  pickToolIcons,
  pickToolTitle,
  toListedMcpTool,
  type AdvertisedMcpTool,
  type McpToolAnnotations,
  type McpToolIcon,
} from "./mcp/advertisedTool.js";
export {
  MCP_PROTOCOL_2026_07_28,
  MCP_SUPPORTED_PROTOCOL_VERSIONS,
  MCP_ERROR_HEADER_MISMATCH,
  MCP_ERROR_UNSUPPORTED_PROTOCOL_VERSION,
  MCP_ERROR_URL_ELICITATION_REQUIRED,
  MCP_ERROR_MISSING_CLIENT_CAPABILITY,
  isRecord,
  type JsonRpcRequest,
} from "./mcp/mcpProtocol.js";
export { handleDualEraMcpHttp } from "./mcp/dualEraServer.js";
export {
  connectMcpHttpClient,
  McpHttpAuthError,
  McpMissingCapabilityError,
  type McpHttpSession,
  type McpListedTool,
  type McpCallToolResult,
} from "./mcp/modernClient.js";
export {
  advertisedCapabilityPaths,
  implementedUpstreamClientCapabilities,
  missingCapabilityMessage,
  UPSTREAM_CLIENT_CAPABILITY_HANDLERS,
} from "./mcp/clientCapabilities.js";
export {
  classifyDownstreamMcpProtocol,
  modernRequestHeaders,
  modernRequestMeta,
  clientSupportsFormElicitation,
  clientSupportsUrlElicitation,
  isModernProtocolVersion,
  readModernMeta,
  requestProtocolVersionHint,
  type DownstreamMcpProtocol,
  type McpProtocolEra,
} from "./mcp/mcpHttp.js";
export { readJsonBody } from "./mcp/jsonRpcHttp.js";
export {
  MCP_RESULT_TYPE_COMPLETE,
  MCP_RESULT_TYPE_INPUT_REQUIRED,
  elicitationChoices,
  firstFormElicitation,
  isInputRequiredResult,
  readInputRequests,
  type McpInputRequest,
  type McpInputRequiredResult,
} from "./mcp/inputRequired.js";

export { escapeHtml } from "./html/escapeHtml.js";
export {
  UPSTREAM_ACCOUNT_ARG,
  GOOGLE_USERINFO_URL,
  normalizeAccountEmail,
  isGoogleAuthorizeUrl,
  googleAuthorizeExtraParams,
  scopesWithOpenIdEmail,
  decodeJwtPayload,
  identityFromIdToken,
  identityFromUserInfo,
  chooseAccountLabel,
  decideOAuthAccountWrite,
  resolveUpstreamAccount,
  formatAccountList,
  stripAccountArg,
  accountChoiceDescription,
  injectAccountJsonSchema,
  appendAccountDescription,
  listAccountsToolName,
  annotateToolResultWithAccount,
  type UpstreamAccountRef,
  type OAuthAccountMode,
  type OAuthAccountIdentity,
  type OAuthAccountDecision,
  type AccountResolution,
} from "./upstream/accounts.js";
export {
  CONNECTOR_PRESETS,
  CONNECTOR_CATEGORIES,
  getConnectorPreset,
  connectorLogoKey,
  connectorUsesPublicOAuthClient,
  connectorOAuthRegistrationUrl,
  ConnectorPresetSchema,
  ConnectorCategorySchema,
  type ConnectorPreset,
  type ConnectorCategory,
} from "./connectors/catalog.js";
export {
  GMAIL_API_CONNECTOR_KEY,
  GOOGLE_CALENDAR_API_CONNECTOR_KEY,
  GOOGLE_DRIVE_API_CONNECTOR_KEY,
  FIRST_PARTY_GOOGLE_API_CONNECTOR_KEYS,
  GMAIL_API_TOOLS,
  GOOGLE_CALENDAR_API_TOOLS,
  GOOGLE_DRIVE_API_TOOLS,
  isFirstPartyGoogleApiConnector,
  firstPartyGoogleApiTools,
  firstPartyGoogleApiTool,
  type FirstPartyGoogleApiConnectorKey,
  type FirstPartyGoogleApiTool,
} from "./googleApis/firstParty.js";
export {
  safeLoginReturnTo,
  loginPathWithReturnTo,
} from "./myAccess/safeReturnTo.js";
export {
  sanitizeUpstreamErrorDetail,
  upstreamHttpStatusFromError,
  classifyUpstreamAuthFailure,
  UpstreamTokenRejectedError,
  UPSTREAM_ERROR_PREVIEW_MAX,
  type UpstreamAuthFailureClass,
} from "./upstream/authFailure.js";
export {
  myAccessReconnectUrl,
  formatUpstreamCredentialFailure,
  isPersonalUpstreamCredentialFailure,
  isInvalidUpstreamTokenError,
  UpstreamCredentialFailureError,
  upstreamCredentialFailure,
  type UpstreamCredentialFailureKind,
} from "./myAccess/reconnectUrl.js";
