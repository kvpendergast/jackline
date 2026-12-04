export {
  PERMISSIONS,
  PLATFORM_RESOURCES,
  RESOURCES,
  SCOPED_RESOURCES,
  SCOPES,
  isPermission,
  resourceOf,
  scopeCovers,
  type Action,
  type Permission,
  type Resource,
  type Scope,
} from "./catalog.js";
export {
  LEGACY_ROLE_ALIASES,
  ORG_ROLES,
  ROLE_GRANTS,
  parseOrgRole,
  validateRoleGrants,
  type OrgRole,
  type RoleGrants,
} from "./roles.js";
export {
  authorize,
  canAssignRole,
  effectivePermissions,
  grantFor,
  scopeFilter,
  type Actor,
  type ResourceRef,
  type ScopeFilter,
} from "./authorize.js";
