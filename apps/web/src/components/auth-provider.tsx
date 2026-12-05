import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import type { Permission, Scope } from "@jackline/authz";
import type { MeData, PublicMembershipContext, PublicUser } from "@jackline/shared";
import {
  canWith,
  type PermissionGrants,
  type PermissionResource,
} from "@/lib/permissions";
import { ApiError } from "@/lib/api";
import { authClient } from "@/lib/auth-client";
import { jacklineApi } from "@/lib/jackline-api";

const TENANT_KEY = "jackline-tenant-id";

type AuthContextValue = {
  loading: boolean;
  user: PublicUser | null;
  memberships: PublicMembershipContext[];
  membership: PublicMembershipContext | null;
  tenantId: string | null;
  tenant: PublicMembershipContext["tenant"] | null;
  setTenantId: (id: string) => void;
  /**
   * Whether the current membership holds `permission` (optionally for a
   * specific object). Hides UI the server would refuse; never a security check.
   */
  can: (permission: Permission, resource?: PermissionResource) => boolean;
  /** Scope the current membership holds for `permission`, or `null`. */
  scopeOf: (permission: Permission) => Scope | null;
  refresh: () => Promise<void>;
  signOut: () => Promise<void>;
};

const AuthContext = createContext<AuthContextValue | null>(null);

function readStoredTenant(): string | null {
  try {
    return localStorage.getItem(TENANT_KEY);
  } catch {
    return null;
  }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [loading, setLoading] = useState(true);
  const [me, setMe] = useState<MeData | null>(null);
  const [tenantId, setTenantIdState] = useState<string | null>(readStoredTenant);

  const refresh = useCallback(async () => {
    try {
      const data = await jacklineApi.me();
      setMe(data);
      setTenantIdState((current) => {
        const ids = data.memberships.map((m) => m.tenant.id);
        if (current && ids.includes(current)) return current;
        const next = ids[0] ?? null;
        if (next) {
          try {
            localStorage.setItem(TENANT_KEY, next);
          } catch {
            /* ignore */
          }
        }
        return next;
      });
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        setMe(null);
        return;
      }
      throw error;
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        await refresh();
      } catch {
        if (!cancelled) setMe(null);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [refresh]);

  const setTenantId = useCallback((id: string) => {
    setTenantIdState(id);
    try {
      localStorage.setItem(TENANT_KEY, id);
    } catch {
      /* ignore */
    }
  }, []);

  const signOut = useCallback(async () => {
    await authClient.signOut();
    setMe(null);
    setTenantIdState(null);
    try {
      localStorage.removeItem(TENANT_KEY);
    } catch {
      /* ignore */
    }
  }, []);

  const tenant = useMemo(() => {
    if (!me || !tenantId) return null;
    return me.memberships.find((m) => m.tenant.id === tenantId)?.tenant ?? null;
  }, [me, tenantId]);

  const membership = useMemo(() => {
    if (!me || !tenantId) return null;
    return me.memberships.find((m) => m.tenant.id === tenantId) ?? null;
  }, [me, tenantId]);

  const can = useCallback(
    (permission: Permission, resource?: PermissionResource) =>
      canWith(
        {
          userId: me?.user.id ?? null,
          team: membership?.team ?? null,
          grants: (membership?.permissions ?? {}) as PermissionGrants,
        },
        permission,
        resource,
      ),
    [me, membership],
  );

  const scopeOf = useCallback(
    (permission: Permission): Scope | null =>
      (membership?.permissions as PermissionGrants | undefined)?.[permission] ??
      null,
    [membership],
  );

  const value = useMemo<AuthContextValue>(
    () => ({
      loading,
      user: me?.user ?? null,
      memberships: me?.memberships ?? [],
      membership,
      tenantId,
      tenant,
      setTenantId,
      can,
      scopeOf,
      refresh,
      signOut,
    }),
    [loading, me, membership, tenantId, tenant, setTenantId, can, scopeOf, refresh, signOut],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used within AuthProvider");
  return ctx;
}

/** `can(permission, resource?)` for the current membership. */
export function useCan() {
  return useAuth().can;
}
