import { accessRequestsFeature } from "./features/accessRequests/index.js";
import {
  agentsPublicFeature,
  agentsTenantFeature,
} from "./features/agents/index.js";
import { chatFeature } from "./features/chat/index.js";
import {
  platformEmailPublicFeature,
  platformEmailTenantFeature,
} from "./features/platformEmail/index.js";
import { signupFeature } from "./features/signup/index.js";
import { authCompleteFeature } from "./features/authComplete/index.js";
import { healthFeature } from "./features/health/index.js";
import type { AppSlice } from "./lib/feature.js";
import { meFeature } from "./features/me/index.js";
import { auditEventsFeature } from "./features/auditEvents/index.js";
import { clientsFeature } from "./features/clients/index.js";
import { connectionsFeature } from "./features/connections/index.js";
import {
  identityPublicFeature,
  identityTenantFeature,
} from "./features/identity/index.js";
import { membersFeature } from "./features/members/index.js";
import { myAccessFeature } from "./features/myAccess/index.js";
import { oauthFeature } from "./features/oauth/index.js";
import { oauthAppsFeature } from "./features/oauthApps/index.js";
import { rolesFeature } from "./features/roles/index.js";
import { secretsFeature } from "./features/secrets/index.js";
import { serversFeature } from "./features/servers/index.js";
import { toolsFeature } from "./features/tools/index.js";
import { toolApprovalsFeature } from "./features/toolApprovals/index.js";
import { usersFeature } from "./features/users/index.js";

export type { AppSlice, FeatureRoute } from "./lib/feature.js";

/** Public `/api/v1` routes (no tenant header). */
export const publicV1Features: AppSlice[] = [
  signupFeature,
  authCompleteFeature,
  meFeature,
  identityPublicFeature,
  platformEmailPublicFeature,
  agentsPublicFeature,
];

/** Tenant-scoped `/api/v1` routes (`X-Jackline-Tenant-Id` + membership). */
export const tenantV1Features: AppSlice[] = [
  usersFeature,
  serversFeature,
  oauthAppsFeature,
  toolsFeature,
  rolesFeature,
  clientsFeature,
  connectionsFeature,
  secretsFeature,
  auditEventsFeature,
  identityTenantFeature,
  membersFeature,
  myAccessFeature,
  oauthFeature,
  accessRequestsFeature,
  toolApprovalsFeature,
  chatFeature,
  platformEmailTenantFeature,
  agentsTenantFeature,
];

/** Unversioned routes (health probes, etc.). */
export const rootFeatures: AppSlice[] = [healthFeature];
