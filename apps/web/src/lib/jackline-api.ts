import { api, apiPage, apiPageAll } from "@/lib/api";
import type {
  ClientKind,
  ClientRegistrationType,
  MeData,
  MintedGatewayCredential,
  MyAccessServer,
  PublicAuditEvent,
  PublicClient,
  PublicConnection,
  PublicOAuthApp,
  PublicConnectionDetail,
  PublicGatewayCredential,
  PublicRole,
  PublicRoleDetail,
  PublicSecret,
  PublicServer,
  PublicTool,
  DirectoryUser,
  PublicUser,
  RoleType,
  ServerAuthMethod,
  ServerCredentialMode,
  ServerKind,
  ToolStatus,
  ToolHttpMethod,
  UpstreamCredentialStatus,
} from "@jackline/shared";

export type SignupInput = {
  email: string;
  password: string;
  name: string;
  organizationName: string;
};

export type SignupResult = {
  user: PublicUser;
  tenant: { id: string; name: string; slug: string };
  membership: { id: string; role: string; userId: string; tenantId: string };
};

export type RemovedMemberResult = {
  membershipId: string;
  userId: string;
  connectionsDisabled: number;
  gatewayTokensRevoked: number;
  oauthTokensRevoked: number;
  sessionsEnded: boolean;
};

export const jacklineApi = {
  signup: (body: SignupInput) =>
    api<SignupResult>("/api/v1/signup", { method: "POST", body }),

  signupStatus: () => api<{ open: boolean }>("/api/v1/signup/status"),

  signupSocial: (body: { organizationName: string }) =>
    api<SignupResult>("/api/v1/signup/social", { method: "POST", body }),

  authComplete: (body: {
    intent: "login" | "signup";
    inviteToken?: string;
    organizationName?: string;
  }) =>
    api<import("@jackline/shared").AuthCompleteResult>("/api/v1/auth/complete", {
      method: "POST",
      body,
    }),

  me: () => api<MeData>("/api/v1/me"),

  listServers: (tenantId: string) =>
    apiPage<PublicServer>("/api/v1/servers", {
      tenantId,
      searchParams: { limit: "100" },
    }),

  listAllServers: (tenantId: string) =>
    apiPageAll<PublicServer>("/api/v1/servers", {
      tenantId,
      searchParams: { limit: "100" },
    }),

  createServer: (
    tenantId: string,
    body: {
      name: string;
      baseUrl: string;
      authMethod: ServerAuthMethod;
      kind: ServerKind;
      source?: "custom" | "catalog";
      credentialMode?: ServerCredentialMode;
      connectorKey?: string | null;
      docsUrl?: string | null;
      oauthAuthorizeUrl?: string | null;
      oauthTokenUrl?: string | null;
      oauthScopes?: string | null;
      oauthRegistrationUrl?: string | null;
      oauthResource?: string | null;
      oauthClientId?: string | null;
      oauthAppId?: string | null;
    },
  ) => api<PublicServer>("/api/v1/servers", { tenantId, method: "POST", body }),

  updateServer: (
    tenantId: string,
    id: string,
    body: {
      name?: string;
      baseUrl?: string;
      authMethod?: ServerAuthMethod;
      kind?: ServerKind;
      status?: PublicServer["status"];
      credentialMode?: ServerCredentialMode;
      docsUrl?: string | null;
      connectorKey?: string | null;
      source?: "custom" | "catalog";
      oauthAuthorizeUrl?: string | null;
      oauthTokenUrl?: string | null;
      oauthScopes?: string | null;
      oauthRegistrationUrl?: string | null;
      oauthResource?: string | null;
      oauthClientId?: string | null;
      oauthAppId?: string | null;
      requiresApproval?: boolean;
    },
  ) =>
    api<PublicServer>(`/api/v1/servers/${id}`, {
      tenantId,
      method: "PATCH",
      body,
    }),

  // Shared OAuth apps (client secret is write-only; never returned).
  listOAuthApps: (tenantId: string) =>
    api<{ items: PublicOAuthApp[] }>("/api/v1/oauth-apps", { tenantId }),

  createOAuthApp: (
    tenantId: string,
    body: {
      name: string;
      clientId: string;
      clientSecret?: string;
      authorizeUrl?: string | null;
      tokenUrl?: string | null;
      registrationUrl?: string | null;
    },
  ) =>
    api<PublicOAuthApp>("/api/v1/oauth-apps", { tenantId, method: "POST", body }),

  createOAuthAppFromServer: (
    tenantId: string,
    body: { serverId: string; name: string },
  ) =>
    api<PublicOAuthApp>("/api/v1/oauth-apps/from-server", {
      tenantId,
      method: "POST",
      body,
    }),

  updateOAuthApp: (
    tenantId: string,
    id: string,
    body: {
      name?: string;
      clientId?: string;
      clientSecret?: string;
      authorizeUrl?: string | null;
      tokenUrl?: string | null;
      registrationUrl?: string | null;
    },
  ) =>
    api<PublicOAuthApp>(`/api/v1/oauth-apps/${id}`, {
      tenantId,
      method: "PATCH",
      body,
    }),

  deleteOAuthApp: (tenantId: string, id: string, options?: { detach?: boolean }) =>
    api<PublicOAuthApp>(`/api/v1/oauth-apps/${id}`, {
      tenantId,
      method: "DELETE",
      ...(options?.detach ? { searchParams: { detach: "true" } } : {}),
    }),

  discoverServerOauth: (tenantId: string, baseUrl: string) =>
    api<{
      resource: string | null;
      authorizeUrl: string;
      tokenUrl: string;
      registrationUrl: string | null;
      scopes: string | null;
      issuer: string | null;
    }>("/api/v1/servers/discover-oauth", {
      tenantId,
      method: "POST",
      body: { baseUrl },
    }),

  syncServerTools: (tenantId: string, id: string) =>
    api<{
      discovered: number;
      removed?: number;
      created: number;
      updated: number;
      tools: PublicTool[];
    }>(`/api/v1/servers/${id}/sync-tools`, {
      tenantId,
      method: "POST",
      body: {},
    }),

  listTools: (tenantId: string, serverId?: string) =>
    apiPage<PublicTool>("/api/v1/tools", {
      tenantId,
      searchParams: { limit: "100", serverId },
    }),

  listAllTools: (tenantId: string, serverId?: string) =>
    apiPageAll<PublicTool>("/api/v1/tools", {
      tenantId,
      searchParams: { limit: "100", serverId },
    }),

  createTool: (
    tenantId: string,
    body: {
      name: string;
      serverId: string;
      status?: ToolStatus;
      description?: string | null;
      httpMethod?: ToolHttpMethod | null;
      pathTemplate?: string | null;
    },
  ) => api<PublicTool>("/api/v1/tools", { tenantId, method: "POST", body }),

  updateTool: (
    tenantId: string,
    id: string,
    body: { status?: ToolStatus; name?: string; requiresApproval?: boolean },
  ) =>
    api<PublicTool>(`/api/v1/tools/${id}`, {
      tenantId,
      method: "PATCH",
      body,
    }),

  listRoles: (tenantId: string) =>
    apiPage<PublicRole>("/api/v1/roles", {
      tenantId,
      searchParams: { limit: "100" },
    }),

  getRole: (tenantId: string, id: string) =>
    api<PublicRoleDetail>(`/api/v1/roles/${id}`, { tenantId }),

  createRole: (
    tenantId: string,
    body: { name: string; type: RoleType; description?: string | null },
  ) =>
    api<PublicRoleDetail>("/api/v1/roles", { tenantId, method: "POST", body }),

  updateRole: (
    tenantId: string,
    id: string,
    body: {
      name?: string;
      type?: RoleType;
      description?: string | null;
    },
  ) =>
    api<PublicRoleDetail>(`/api/v1/roles/${id}`, {
      tenantId,
      method: "PATCH",
      body,
    }),

  setRoleTools: (tenantId: string, id: string, toolIds: string[]) =>
    api<PublicRoleDetail>(`/api/v1/roles/${id}/tools`, {
      tenantId,
      method: "PUT",
      body: { toolIds },
    }),

  listClients: (tenantId: string) =>
    apiPage<PublicClient>("/api/v1/clients", {
      tenantId,
      searchParams: { limit: "100" },
    }),

  createClient: (
    tenantId: string,
    body: {
      name: string;
      kind: ClientKind;
      apiRole: string;
      apiTeam?: string | null;
      ownerUserId?: string | null;
      registrationType?: ClientRegistrationType;
    },
  ) => api<PublicClient>("/api/v1/clients", { tenantId, method: "POST", body }),

  rotateClientCredentials: (
    tenantId: string,
    clientId: string,
    body: { apiRole?: string; apiTeam?: string | null } = {},
  ) =>
    api<{
      clientId: string;
      clientSecret: string;
      tokenUrl: string;
      apiRole: string;
      apiTeam: string | null;
    }>(`/api/v1/clients/${clientId}/credentials`, {
      tenantId,
      method: "POST",
      body,
    }),

  revokeClientCredentials: (tenantId: string, clientId: string) =>
    api<PublicClient>(`/api/v1/clients/${clientId}/credentials`, {
      tenantId,
      method: "DELETE",
    }),

  listUsers: (tenantId: string, kind?: string) =>
    apiPage<DirectoryUser>("/api/v1/users", {
      tenantId,
      searchParams: { limit: "100", kind },
    }),

  createServiceUser: (
    tenantId: string,
    body: { kind: "service"; name: string; email?: string },
  ) => api<PublicUser>("/api/v1/users", { tenantId, method: "POST", body }),

  listSecrets: (tenantId: string) =>
    apiPage<PublicSecret>("/api/v1/secrets", {
      tenantId,
      searchParams: { limit: "100" },
    }),

  createSecret: (
    tenantId: string,
    body: {
      kind: string;
      name: string;
      value: string;
      serverId?: string | null;
      userId?: string | null;
      connectionId?: string | null;
    },
  ) => api<PublicSecret>("/api/v1/secrets", { tenantId, method: "POST", body }),

  updateSecret: (
    tenantId: string,
    id: string,
    body: { name?: string; value?: string },
  ) =>
    api<PublicSecret>(`/api/v1/secrets/${id}`, {
      tenantId,
      method: "PATCH",
      body,
    }),

  deleteSecret: (tenantId: string, id: string) =>
    api<PublicSecret>(`/api/v1/secrets/${id}`, {
      tenantId,
      method: "DELETE",
    }),

  listConnections: (tenantId: string) =>
    apiPage<PublicConnection>("/api/v1/connections", {
      tenantId,
      searchParams: { limit: "50" },
    }),

  createConnection: (
    tenantId: string,
    body: { clientId: string; userId: string },
  ) =>
    api<PublicConnectionDetail>("/api/v1/connections", {
      tenantId,
      method: "POST",
      body,
    }),

  getConnection: (tenantId: string, id: string) =>
    api<PublicConnectionDetail>(`/api/v1/connections/${id}`, { tenantId }),

  listEffectiveTools: (tenantId: string, connectionId: string) =>
    api<{ items: import("@jackline/shared").PublicEffectiveTool[] }>(
      `/api/v1/connections/${connectionId}/effective-tools`,
      { tenantId },
    ),

  updateConnection: (
    tenantId: string,
    id: string,
    body: { status: PublicConnection["status"] },
  ) =>
    api<PublicConnectionDetail>(`/api/v1/connections/${id}`, {
      tenantId,
      method: "PATCH",
      body,
    }),

  attachConnectionRole: (tenantId: string, id: string, roleId: string) =>
    api<PublicConnectionDetail>(`/api/v1/connections/${id}/roles`, {
      tenantId,
      method: "POST",
      body: { roleId },
    }),

  attachToolOverride: (
    tenantId: string,
    id: string,
    body: { toolId: string; type: "allow" | "deny" },
  ) =>
    api<PublicConnectionDetail>(`/api/v1/connections/${id}/tool-overrides`, {
      tenantId,
      method: "POST",
      body,
    }),

  removeToolOverride: (tenantId: string, id: string, toolId: string) =>
    api<PublicConnectionDetail>(
      `/api/v1/connections/${id}/tool-overrides/${toolId}`,
      { tenantId, method: "DELETE" },
    ),

  listCredentials: (tenantId: string, connectionId: string) =>
    api<PublicGatewayCredential[]>(
      `/api/v1/connections/${connectionId}/credentials`,
      { tenantId },
    ),

  mintCredential: (tenantId: string, connectionId: string) =>
    api<MintedGatewayCredential>(
      `/api/v1/connections/${connectionId}/credentials`,
      { tenantId, method: "POST", body: {} },
    ),

  setMemberToolEnabled: (
    tenantId: string,
    connectionId: string,
    toolId: string,
    enabled: boolean,
  ) =>
    api<PublicConnectionDetail>(
      `/api/v1/connections/${connectionId}/member-tools/${toolId}`,
      { tenantId, method: "POST", body: { enabled } },
    ),

  listAccessRequests: (tenantId: string, status?: string) =>
    api<{ items: import("@jackline/shared").PublicAccessRequest[] }>(
      "/api/v1/access-requests",
      { tenantId, searchParams: { status } },
    ),

  createAccessRequest: (
    tenantId: string,
    body: { connectionId: string; serverId: string },
  ) =>
    api<import("@jackline/shared").PublicAccessRequest>("/api/v1/access-requests", {
      tenantId,
      method: "POST",
      body,
    }),

  attachAutoAllowedTools: (
    tenantId: string,
    body: { connectionId: string; serverId: string },
  ) =>
    api<{ attachedToolIds: string[] }>("/api/v1/access-requests/attach-auto", {
      tenantId,
      method: "POST",
      body,
    }),

  approveAccessRequest: (
    tenantId: string,
    id: string,
    body: { toolIds?: string[] | null; note?: string | null } = {},
  ) =>
    api<import("@jackline/shared").PublicAccessRequest>(
      `/api/v1/access-requests/${id}/approve`,
      { tenantId, method: "POST", body },
    ),

  denyAccessRequest: (
    tenantId: string,
    id: string,
    body: { note?: string | null } = {},
  ) =>
    api<import("@jackline/shared").PublicAccessRequest>(
      `/api/v1/access-requests/${id}/deny`,
      { tenantId, method: "POST", body },
    ),

  cancelAccessRequest: (tenantId: string, id: string) =>
    api<import("@jackline/shared").PublicAccessRequest>(
      `/api/v1/access-requests/${id}/cancel`,
      { tenantId, method: "POST" },
    ),

  listToolApprovals: (tenantId: string) =>
    api<{ items: import("@jackline/shared").PublicToolApproval[] }>(
      "/api/v1/tool-approvals",
      { tenantId },
    ),

  decideToolApproval: (
    tenantId: string,
    id: string,
    body: import("@jackline/shared").DecideToolApprovalBody,
  ) =>
    api<import("@jackline/shared").PublicToolApproval>(
      `/api/v1/tool-approvals/${id}/decide`,
      { tenantId, method: "POST", body },
    ),

  listNotifications: (tenantId: string) =>
    api<{
      items: import("@jackline/shared").PublicNotification[];
      unreadCount: number;
    }>("/api/v1/notifications", { tenantId }),

  markNotificationRead: (tenantId: string, id: string) =>
    api<import("@jackline/shared").PublicNotification>(
      `/api/v1/notifications/${id}/read`,
      { tenantId, method: "POST", body: {} },
    ),

  markAllNotificationsRead: (tenantId: string) =>
    api<{ updated: number }>("/api/v1/notifications/read-all", {
      tenantId,
      method: "POST",
      body: {},
    }),

  revokeCredential: (
    tenantId: string,
    connectionId: string,
    secretId: string,
  ) =>
    api<PublicGatewayCredential>(
      `/api/v1/connections/${connectionId}/credentials/${secretId}`,
      { tenantId, method: "DELETE" },
    ),

  listAuditEvents: (
    tenantId: string,
    searchParams?: Record<string, string | undefined>,
  ) =>
    apiPage<PublicAuditEvent>("/api/v1/audit-events", {
      tenantId,
      searchParams: { limit: "50", ...searchParams },
    }),

  getSsoConfig: (tenantId: string) =>
    api<import("@jackline/shared").PublicSsoConfig>("/api/v1/settings/sso", {
      tenantId,
    }),

  updateSsoConfig: (
    tenantId: string,
    body: import("@jackline/shared").UpdateSsoConfigBody,
  ) =>
    api<import("@jackline/shared").PublicSsoConfig>("/api/v1/settings/sso", {
      tenantId,
      method: "PATCH",
      body,
    }),

  rotateScimToken: (tenantId: string) =>
    api<import("@jackline/shared").RotateScimTokenResult>(
      "/api/v1/settings/scim/token",
      { tenantId, method: "POST", body: {} },
    ),

  listInvites: (tenantId: string) =>
    api<{ items: import("@jackline/shared").PublicInvite[] }>(
      "/api/v1/settings/invites",
      { tenantId },
    ),

  createInvite: (
    tenantId: string,
    body: import("@jackline/shared").CreateInviteBody,
  ) =>
    api<{ invite: import("@jackline/shared").PublicInvite; token: string }>(
      "/api/v1/settings/invites",
      { tenantId, method: "POST", body },
    ),

  listAdmins: (tenantId: string) =>
    api<{
      items: Array<{
        membershipId: string;
        userId: string;
        email: string;
        name: string;
        role: string;
        team: string | null;
      }>;
    }>("/api/v1/settings/admins", { tenantId }),

  updateMemberRole: (
    tenantId: string,
    membershipId: string,
    body: { role: string; team?: string | null },
  ) =>
    api<{
      membershipId: string;
      userId: string;
      role: string;
      team: string | null;
    }>(`/api/v1/settings/members/${membershipId}`, {
      tenantId,
      method: "PATCH",
      body,
    }),

  removeMember: (tenantId: string, membershipId: string) =>
    api<RemovedMemberResult>(`/api/v1/settings/members/${membershipId}`, {
      tenantId,
      method: "DELETE",
    }),

  acceptInvite: (token: string) =>
    api<import("@jackline/shared").PublicInvite>("/api/v1/invites/accept", {
      method: "POST",
      body: { token },
    }),

  listSsoProviders: () =>
    api<{ items: Array<{ providerId: string; label: string }> }>(
      "/api/v1/sso/providers",
    ),

  listMyAccessServers: (tenantId: string) =>
    api<{ items: MyAccessServer[] }>("/api/v1/me/servers", { tenantId }),

  startOauthConnect: (
    tenantId: string,
    serverId: string,
    options?: {
      returnTo?: string | null;
      mode?: "connect" | "add" | "reconnect";
      accountId?: string;
      expectedEmail?: string;
      label?: string;
    },
  ) =>
    api<{ authorizeUrl: string; redirectUri: string }>("/api/v1/oauth/start", {
      tenantId,
      method: "POST",
      body: {
        serverId,
        ...(options?.returnTo ? { returnTo: options.returnTo } : {}),
        ...(options?.mode ? { mode: options.mode } : {}),
        ...(options?.accountId ? { accountId: options.accountId } : {}),
        ...(options?.expectedEmail ? { expectedEmail: options.expectedEmail } : {}),
        ...(options?.label ? { label: options.label } : {}),
      },
    }),

  renameUpstreamAccount: (tenantId: string, accountId: string, label: string) =>
    api<import("@jackline/shared").MyAccessAccount>(
      `/api/v1/me/accounts/${accountId}`,
      { tenantId, method: "PATCH", body: { label } },
    ),

  makeDefaultUpstreamAccount: (tenantId: string, accountId: string) =>
    api<import("@jackline/shared").MyAccessAccount>(
      `/api/v1/me/accounts/${accountId}/default`,
      { tenantId, method: "POST" },
    ),

  deleteUpstreamAccount: (tenantId: string, accountId: string) =>
    api<{ deleted: true }>(`/api/v1/me/accounts/${accountId}`, {
      tenantId,
      method: "DELETE",
    }),

  upsertMyAccessCredential: (
    tenantId: string,
    serverId: string,
    body: { name?: string; value: string },
  ) =>
    api<PublicSecret>(`/api/v1/me/servers/${serverId}/credential`, {
      tenantId,
      method: "PUT",
      body,
    }),

  deleteMyAccessCredential: (tenantId: string, serverId: string) =>
    api<{ deleted: true }>(`/api/v1/me/servers/${serverId}/credential`, {
      tenantId,
      method: "DELETE",
    }),

  listUpstreamCredentials: (tenantId: string, connectionId: string) =>
    api<{ items: UpstreamCredentialStatus[] }>(
      `/api/v1/connections/${connectionId}/upstream-credentials`,
      { tenantId },
    ),

  getChatSession: (tenantId: string) =>
    api<import("@jackline/shared").PublicChatSession>("/api/v1/chat/session", {
      tenantId,
    }),

  getChatSettings: (tenantId: string) =>
    api<import("@jackline/shared").PublicChatSettings>("/api/v1/chat/settings", {
      tenantId,
    }),

  getPlatformEmailSettings: (tenantId: string) =>
    api<import("@jackline/shared").PublicPlatformEmailSettings>(
      "/api/v1/platform/email",
      { tenantId },
    ),

  getEmailDeliveryStatus: () =>
    api<import("@jackline/shared").PublicEmailDeliveryStatus>(
      "/api/v1/platform/email/status",
    ),

  updatePlatformEmailSettings: (
    tenantId: string,
    body: import("@jackline/shared").UpdatePlatformEmailSettingsBody,
  ) =>
    api<import("@jackline/shared").PublicPlatformEmailSettings>(
      "/api/v1/platform/email",
      { tenantId, method: "PATCH", body },
    ),

  updateChatSettings: (
    tenantId: string,
    body: import("@jackline/shared").UpdateChatSettingsBody,
  ) =>
    api<import("@jackline/shared").PublicChatSettings>("/api/v1/chat/settings", {
      tenantId,
      method: "PUT",
      body,
    }),

  listAgents: (tenantId: string) =>
    api<{ items: import("@jackline/shared").PublicAgent[] }>("/api/v1/agents", {
      tenantId,
    }),

  createAgent: (
    tenantId: string,
    body: import("@jackline/shared").CreateAgentBody,
  ) =>
    api<import("@jackline/shared").PublicAgent>("/api/v1/agents", {
      tenantId,
      method: "POST",
      body,
    }),

  getAgent: (tenantId: string, agentId: string) =>
    api<import("@jackline/shared").PublicAgent>(`/api/v1/agents/${agentId}`, {
      tenantId,
    }),

  updateAgent: (
    tenantId: string,
    agentId: string,
    body: import("@jackline/shared").UpdateAgentBody,
  ) =>
    api<import("@jackline/shared").PublicAgent>(`/api/v1/agents/${agentId}`, {
      tenantId,
      method: "PATCH",
      body,
    }),

  setAgentTools: (tenantId: string, agentId: string, toolIds: string[]) =>
    api<import("@jackline/shared").PublicAgent>(
      `/api/v1/agents/${agentId}/tools`,
      {
        tenantId,
        method: "PUT",
        body: { toolIds },
      },
    ),

  publishAgent: (tenantId: string, agentId: string) =>
    api<import("@jackline/shared").PublicAgent>(
      `/api/v1/agents/${agentId}/publish`,
      { tenantId, method: "POST" },
    ),

  pauseAgent: (tenantId: string, agentId: string) =>
    api<import("@jackline/shared").PublicAgent>(
      `/api/v1/agents/${agentId}/pause`,
      { tenantId, method: "POST" },
    ),

  listAgentKnocks: (tenantId: string, agentId: string) =>
    api<{ items: import("@jackline/shared").PublicKnock[] }>(
      `/api/v1/agents/${agentId}/knocks`,
      { tenantId },
    ),

  approveKnock: (
    tenantId: string,
    knockId: string,
    body?: import("@jackline/shared").ApproveKnockBody,
  ) =>
    api<import("@jackline/shared").PublicTrustGrant>(
      `/api/v1/knocks/${knockId}/approve`,
      { tenantId, method: "POST", body: body ?? {} },
    ),

  denyKnock: (
    tenantId: string,
    knockId: string,
    body?: import("@jackline/shared").DenyKnockBody,
  ) =>
    api<import("@jackline/shared").PublicKnock>(
      `/api/v1/knocks/${knockId}/deny`,
      { tenantId, method: "POST", body: body ?? {} },
    ),

  listTrustGrants: (tenantId: string, agentId: string) =>
    api<{ items: import("@jackline/shared").PublicTrustGrant[] }>(
      `/api/v1/agents/${agentId}/trust-grants`,
      { tenantId },
    ),

  getAgentTranscript: (
    tenantId: string,
    agentId: string,
    peerAgentCardUrl?: string,
  ) =>
    api<import("@jackline/shared").AgentTranscriptResponse>(
      `/api/v1/agents/${agentId}/transcript`,
      {
        tenantId,
        searchParams: peerAgentCardUrl
          ? { peerAgentCardUrl }
          : undefined,
      },
    ),

  streamAgentTranscript: async (
    tenantId: string,
    agentId: string,
    handlers: {
      onSnapshot: (
        data: import("@jackline/shared").AgentTranscriptResponse,
      ) => void;
      onEntry: (
        entry: import("@jackline/shared").AgentTranscriptEntry,
      ) => void;
      onThreads: (
        threads: import("@jackline/shared").AgentConversationThread[],
      ) => void;
      onError: (message: string) => void;
    },
    options?: { signal?: AbortSignal; peerAgentCardUrl?: string },
  ) => {
    const url = new URL(
      `/api/v1/agents/${agentId}/transcript/stream`,
      window.location.origin,
    );
    if (options?.peerAgentCardUrl) {
      url.searchParams.set("peerAgentCardUrl", options.peerAgentCardUrl);
    }
    const res = await fetch(url, {
      method: "GET",
      credentials: "include",
      headers: {
        Accept: "text/event-stream",
        "X-Jackline-Tenant-Id": tenantId,
      },
      signal: options?.signal,
    });
    if (!res.ok || !res.body) {
      throw new Error(`Transcript stream failed (${res.status})`);
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const chunks = buffer.split("\n\n");
      buffer = chunks.pop() ?? "";
      for (const chunk of chunks) {
        const lines = chunk.split("\n");
        let event = "message";
        let data = "";
        for (const line of lines) {
          if (line.startsWith("event:")) event = line.slice(6).trim();
          if (line.startsWith("data:")) data += line.slice(5).trim();
        }
        if (!data) continue;
        try {
          const parsed = JSON.parse(data) as unknown;
          if (event === "snapshot") {
            handlers.onSnapshot(
              parsed as import("@jackline/shared").AgentTranscriptResponse,
            );
          } else if (event === "entry") {
            handlers.onEntry(
              parsed as import("@jackline/shared").AgentTranscriptEntry,
            );
          } else if (event === "threads") {
            const threads = (parsed as { threads?: unknown }).threads;
            if (Array.isArray(threads)) {
              handlers.onThreads(
                threads as import("@jackline/shared").AgentConversationThread[],
              );
            }
          } else if (event === "error") {
            const message =
              parsed &&
              typeof parsed === "object" &&
              typeof (parsed as { message?: unknown }).message === "string"
                ? (parsed as { message: string }).message
                : "Stream error";
            handlers.onError(message);
          }
        } catch {
          // ignore malformed frames
        }
      }
    }
  },

  revokeTrustGrant: (tenantId: string, grantId: string) =>
    api<import("@jackline/shared").PublicTrustGrant>(
      `/api/v1/trust-grants/${grantId}/revoke`,
      { tenantId, method: "POST" },
    ),
};
