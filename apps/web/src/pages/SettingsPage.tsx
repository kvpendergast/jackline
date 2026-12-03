import { useEffect, useState, type FormEvent } from "react";
import { useAuth } from "@/components/auth-provider";
import { assignableRoles, roleLabel } from "@/lib/permissions";
import { Field, FieldSelect } from "@/components/jackline/FormBits";
import { PageHeader, MonoId } from "@/components/jackline/PageHeader";
import { KindBadge } from "@/components/jackline/StatusBadge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { ApiError } from "@/lib/api";
import { jacklineApi } from "@/lib/jackline-api";
import type {
  ChatLlmProvider,
  CreateInviteBody,
  EmailConnectorKey,
  PublicInvite,
  PublicPlatformEmailSettings,
  PublicSsoConfig,
} from "@jackline/shared";
import { EMAIL_CONNECTOR_PRESETS } from "@jackline/shared";

type Tab = "sso" | "scim" | "chat" | "email" | "invites" | "admins";

export function SettingsPage() {
  const { tenantId, membership, user, can, scopeOf } = useAuth();
  const canSso = can("sso:manage");
  const canScim = can("scim:manage");
  const canChat = can("chat_settings:manage");
  const canEmail = can("platform_email:manage");
  const tenantWideInvites = scopeOf("members:invite") === "tenant";
  const [tab, setTab] = useState<Tab>(canSso ? "sso" : "invites");
  const [sso, setSso] = useState<PublicSsoConfig | null>(null);
  const [invites, setInvites] = useState<PublicInvite[]>([]);
  const [admins, setAdmins] = useState<
    Array<{
      membershipId: string;
      userId: string;
      email: string;
      name: string;
      role: string;
      team: string | null;
    }>
  >([]);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  async function load() {
    if (!tenantId) return;
    const [invitePage, adminPage] = await Promise.all([
      jacklineApi.listInvites(tenantId),
      jacklineApi.listAdmins(tenantId),
    ]);
    setInvites(invitePage.items);
    setAdmins(adminPage.items);
    if (canSso) {
      setSso(await jacklineApi.getSsoConfig(tenantId));
    } else {
      setSso(null);
    }
  }

  useEffect(() => {
    const hidden =
      (tab === "sso" && !canSso) ||
      (tab === "scim" && !canScim) ||
      (tab === "chat" && !canChat) ||
      (tab === "email" && !canEmail);
    if (hidden) setTab("invites");
  }, [canSso, canScim, canChat, canEmail, tab]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoading(true);
      setError(null);
      try {
        await load();
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof ApiError ? err.message : "Failed to load");
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tenantId, canSso]);

  const tabs = (
    [
      ...(canSso ? ([["sso", "SSO / OIDC"]] as const) : []),
      ...(canScim ? ([["scim", "SCIM"]] as const) : []),
      ...(canChat ? ([["chat", "Chat"]] as const) : []),
      ...(canEmail ? ([["email", "Email"]] as const) : []),
      ["invites", "Invites"],
      ["admins", "Admins"],
    ] as const
  );

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Organization"
        title="Settings"
        description={
          tenantWideInvites
            ? "SSO, SCIM, Chat model, platform email, invites, and membership roles (owner / admin / team admin / member)."
            : `Team-scoped invites and membership for ${membership?.team ?? "your team"}.`
        }
      />

      {error ? <p className="text-sm text-deny">{error}</p> : null}
      {info ? <p className="text-sm text-allow">{info}</p> : null}
      {loading ? (
        <p className="text-sm text-muted-foreground">Loading settings…</p>
      ) : null}

      <div className="border-b border-border pb-3">
        <label className="sr-only" htmlFor="settings-tab">
          Settings section
        </label>
        <select
          id="settings-tab"
          className="w-full border border-border bg-background px-3 py-2.5 text-sm lg:hidden"
          value={tab}
          onChange={(e) => {
            setTab(e.target.value as typeof tab);
            setInfo(null);
            setError(null);
          }}
        >
          {tabs.map(([id, label]) => (
            <option key={id} value={id}>
              {label}
            </option>
          ))}
        </select>
        <div className="hidden flex-wrap gap-2 lg:flex">
          {tabs.map(([id, label]) => (
            <Button
              key={id}
              type="button"
              variant={tab === id ? "default" : "outline"}
              size="sm"
              onClick={() => {
                setTab(id);
                setInfo(null);
                setError(null);
              }}
            >
              {label}
            </Button>
          ))}
        </div>
      </div>

      {tab === "sso" && sso ? (
        <SsoForm
          sso={sso}
          onSaved={async (next, message) => {
            setSso(next);
            setInfo(message);
            setError(null);
          }}
          onError={setError}
        />
      ) : null}

      {tab === "scim" && sso ? (
        <ScimPanel
          sso={sso}
          onRotated={async (message) => {
            setInfo(message);
            await load();
          }}
          onError={setError}
        />
      ) : null}

      {tab === "chat" && canChat ? (
        <ChatSettingsForm onError={setError} onSaved={setInfo} />
      ) : null}

      {tab === "email" && canEmail ? (
        <PlatformEmailSettingsForm onError={setError} onSaved={setInfo} />
      ) : null}

      {tab === "invites" ? (
        <InvitesPanel
          invites={invites}
          tenantWide={tenantWideInvites}
          actorRole={membership?.role ?? "member"}
          actorUserId={user?.id ?? ""}
          actorTeam={membership?.team ?? null}
          onCreated={async (message) => {
            setInfo(message);
            await load();
          }}
          onError={setError}
        />
      ) : null}

      {tab === "admins" ? (
        <section className="border border-border bg-card">
          <Table>
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead className="font-mono text-[10px] uppercase tracking-wider">
                  User
                </TableHead>
                <TableHead className="font-mono text-[10px] uppercase tracking-wider">
                  Role
                </TableHead>
                <TableHead className="font-mono text-[10px] uppercase tracking-wider">
                  Team
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {admins.map((row) => (
                <TableRow key={row.membershipId}>
                  <TableCell>
                    <div className="font-medium">{row.name}</div>
                    <div className="text-xs text-muted-foreground">{row.email}</div>
                  </TableCell>
                  <TableCell>
                    <KindBadge kind={row.role} />
                  </TableCell>
                  <TableCell className="font-mono text-[12px] text-muted-foreground">
                    {row.team ?? "—"}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </section>
      ) : null}
    </div>
  );
}

function SsoForm({
  sso,
  onSaved,
  onError,
}: {
  sso: PublicSsoConfig;
  onSaved: (sso: PublicSsoConfig, message: string) => Promise<void>;
  onError: (message: string) => void;
}) {
  const { tenantId } = useAuth();
  const [enabled, setEnabled] = useState(sso.enabled);
  const [issuer, setIssuer] = useState(sso.issuer ?? "");
  const [clientId, setClientId] = useState(sso.clientId ?? "");
  const [clientSecret, setClientSecret] = useState("");
  const [autoCreateUsers, setAutoCreateUsers] = useState(sso.autoCreateUsers);
  const [requireSso, setRequireSso] = useState(sso.requireSso);
  const [allowedDomains, setAllowedDomains] = useState(
    sso.allowedDomains.join(", "),
  );
  const [autoJoinRole, setAutoJoinRole] = useState(sso.autoJoinRole);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (!tenantId) return;
    setBusy(true);
    try {
      const domains = allowedDomains
        .split(",")
        .map((d) => d.trim())
        .filter(Boolean);
      const next = await jacklineApi.updateSsoConfig(tenantId, {
        enabled,
        issuer: issuer.trim() || null,
        clientId: clientId.trim() || null,
        autoCreateUsers,
        requireSso,
        allowedDomains: domains,
        autoJoinRole,
        ...(clientSecret.trim()
          ? { clientSecret: clientSecret.trim() }
          : {}),
      });
      setClientSecret("");
      await onSaved(next, `SSO saved. Provider id: ${next.providerId}`);
    } catch (err) {
      onError(err instanceof ApiError ? err.message : "Save failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="max-w-lg space-y-3 border border-border bg-card p-4" onSubmit={(e) => void onSubmit(e)}>
      <p className="text-sm text-muted-foreground">
        Configure a generic OIDC IdP (Okta, Entra, Keycloak, Authentik, …).
        Provider id for login:{" "}
        <span className="font-mono text-foreground">{sso.providerId}</span>
      </p>
      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={enabled}
          onChange={(e) => setEnabled(e.target.checked)}
        />
        Enable SSO
      </label>
      <Field label="Issuer URL" htmlFor="sso-issuer">
        <Input
          id="sso-issuer"
          type="url"
          value={issuer}
          onChange={(e) => setIssuer(e.target.value)}
          placeholder="https://login.example.com/oauth2/default"
        />
      </Field>
      <Field label="Client ID" htmlFor="sso-client-id">
        <Input
          id="sso-client-id"
          value={clientId}
          onChange={(e) => setClientId(e.target.value)}
        />
      </Field>
      <Field
        label={sso.hasClientSecret ? "Client secret (leave blank to keep)" : "Client secret"}
        htmlFor="sso-secret"
      >
        <Input
          id="sso-secret"
          type="password"
          autoComplete="off"
          value={clientSecret}
          onChange={(e) => setClientSecret(e.target.value)}
        />
      </Field>
      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={requireSso}
          onChange={(e) => setRequireSso(e.target.checked)}
        />
        Require SSO (block platform Google and email/password for members)
      </label>
      <Field label="Allowed email domains" htmlFor="sso-domains">
        <Input
          id="sso-domains"
          value={allowedDomains}
          onChange={(e) => setAllowedDomains(e.target.value)}
          placeholder="acme.com, acme.co.uk"
        />
      </Field>
      <Field label="Auto-join role" htmlFor="sso-auto-role">
        <select
          id="sso-auto-role"
          className="w-full border border-border bg-background px-3 py-2 text-sm"
          value={autoJoinRole}
          onChange={(e) =>
            setAutoJoinRole(
              e.target.value as "admin" | "team_admin" | "member",
            )
          }
        >
          <option value="member">Member</option>
          <option value="team_admin">Team admin</option>
          <option value="admin">Admin</option>
        </select>
      </Field>
      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={autoCreateUsers}
          onChange={(e) => setAutoCreateUsers(e.target.checked)}
        />
        Auto-create users on domain SSO sign-in
      </label>
      <Button type="submit" disabled={busy}>
        {busy ? "Saving…" : "Save SSO"}
      </Button>
    </form>
  );
}

function ScimPanel({
  sso,
  onRotated,
  onError,
}: {
  sso: PublicSsoConfig;
  onRotated: (message: string) => Promise<void>;
  onError: (message: string) => void;
}) {
  const { tenantId } = useAuth();
  const [token, setToken] = useState<string | null>(null);
  const [baseUrl, setBaseUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function rotate() {
    if (!tenantId) return;
    setBusy(true);
    try {
      const result = await jacklineApi.rotateScimToken(tenantId);
      setToken(result.token);
      setBaseUrl(result.scimBaseUrl);
      await onRotated("SCIM token rotated — copy it now; it will not be shown again.");
    } catch (err) {
      onError(err instanceof ApiError ? err.message : "Rotate failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="max-w-lg space-y-3 border border-border bg-card p-4">
      <p className="text-sm text-muted-foreground">
        Point your IdP SCIM client at Jackline. Token status:{" "}
        {sso.hasScimToken ? "configured" : "not set"}. SCIM enabled flag:{" "}
        {sso.scimEnabled ? "on" : "off"} (turned on when you rotate).
      </p>
      <Button type="button" disabled={busy} onClick={() => void rotate()}>
        {busy ? "Rotating…" : "Rotate SCIM token"}
      </Button>
      {token && baseUrl ? (
        <div className="space-y-2 border border-deny/40 bg-deny/5 p-3">
          <p className="section-label">Shown once</p>
          <pre className="overflow-x-auto font-mono text-[11px] break-all whitespace-pre-wrap">
            Base URL: {baseUrl}
            {"\n"}
            Bearer: {token}
          </pre>
        </div>
      ) : null}
    </section>
  );
}

function InvitesPanel({
  invites,
  tenantWide,
  actorRole,
  actorUserId,
  actorTeam,
  onCreated,
  onError,
}: {
  invites: PublicInvite[];
  tenantWide: boolean;
  actorRole: string;
  actorUserId: string;
  actorTeam: string | null;
  onCreated: (message: string) => Promise<void>;
  onError: (message: string) => void;
}) {
  const { tenantId } = useAuth();
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<CreateInviteBody["role"]>("member");
  const [team, setTeam] = useState(actorTeam ?? "");
  const [mintedToken, setMintedToken] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (!tenantId) return;
    setBusy(true);
    try {
      const result = await jacklineApi.createInvite(tenantId, {
        email,
        role,
        team: tenantWide ? team.trim() || null : actorTeam,
      });
      setMintedToken(result.token);
      setEmail("");
      await onCreated(`Invite created for ${result.invite.email}`);
    } catch (err) {
      onError(err instanceof ApiError ? err.message : "Invite failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      <form
        className="max-w-lg space-y-3 border border-border bg-card p-4"
        onSubmit={(e) => void onSubmit(e)}
      >
        <Field label="Email" htmlFor="invite-email">
          <Input
            id="invite-email"
            type="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
        </Field>
        <Field label="Role">
          <FieldSelect
            value={role}
            onChange={(e) => setRole(e.target.value as CreateInviteBody["role"])}
          >
            {[...assignableRoles({ userId: actorUserId, role: actorRole, team: actorTeam })]
              .reverse()
              .map((r) => (
                <option key={r} value={r}>
                  {roleLabel(r)}
                </option>
              ))}
          </FieldSelect>
        </Field>
        {tenantWide ? (
          <Field label="Team (required for team admin)" htmlFor="invite-team">
            <Input
              id="invite-team"
              value={team}
              onChange={(e) => setTeam(e.target.value)}
              placeholder="platform"
            />
          </Field>
        ) : (
          <p className="text-xs text-muted-foreground">
            Invites are scoped to team{" "}
            <span className="font-mono">{actorTeam ?? "—"}</span>.
          </p>
        )}
        <Button type="submit" disabled={busy}>
          {busy ? "Creating…" : "Create invite"}
        </Button>
      </form>

      {mintedToken ? (
        <div className="border border-deny/40 bg-deny/5 p-3">
          <p className="section-label mb-1">Invite token (shown once)</p>
          <pre className="overflow-x-auto font-mono text-[11px] break-all">
            {mintedToken}
          </pre>
          <p className="mt-2 text-xs text-muted-foreground">
            Recipient signs in, then POST /api/v1/invites/accept with this token
            (or use Accept invite on the login screen when added).
          </p>
        </div>
      ) : null}

      <section className="border border-border bg-card">
        <Table>
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead className="font-mono text-[10px] uppercase tracking-wider">
                Email
              </TableHead>
              <TableHead className="font-mono text-[10px] uppercase tracking-wider">
                Role
              </TableHead>
              <TableHead className="font-mono text-[10px] uppercase tracking-wider">
                Expires
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {invites.length === 0 ? (
              <TableRow>
                <TableCell colSpan={3} className="text-muted-foreground">
                  No pending invites.
                </TableCell>
              </TableRow>
            ) : null}
            {invites.map((row) => (
              <TableRow key={row.id}>
                <TableCell>
                  <div>{row.email}</div>
                  <MonoId>{row.id.slice(0, 8)}…</MonoId>
                </TableCell>
                <TableCell>
                  <KindBadge kind={row.role} />
                  {row.team ? (
                    <span className="ml-2 font-mono text-[11px] text-muted-foreground">
                      {row.team}
                    </span>
                  ) : null}
                </TableCell>
                <TableCell className="text-xs text-muted-foreground">
                  {new Date(row.expiresAt).toLocaleString()}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </section>
    </div>
  );
}

function ChatSettingsForm({
  onError,
  onSaved,
}: {
  onError: (message: string) => void;
  onSaved: (message: string) => void;
}) {
  const { tenantId } = useAuth();
  const [provider, setProvider] = useState<ChatLlmProvider>("anthropic");
  const [model, setModel] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [apiKeySet, setApiKeySet] = useState(false);
  const [apiKeyMasked, setApiKeyMasked] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!tenantId) return;
    let cancelled = false;
    void jacklineApi
      .getChatSettings(tenantId)
      .then((data) => {
        if (cancelled) return;
        if (data.provider) setProvider(data.provider);
        if (data.model) setModel(data.model);
        if (data.baseUrl) setBaseUrl(data.baseUrl);
        setApiKeySet(data.apiKeySet);
        setApiKeyMasked(data.apiKeyMasked);
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          onError(err instanceof ApiError ? err.message : "Failed to load Chat settings");
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [tenantId, onError]);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (!tenantId) return;
    setBusy(true);
    try {
      const needsBase =
        provider === "ollama" || provider === "openai_compatible";
      const saved = await jacklineApi.updateChatSettings(tenantId, {
        provider,
        model: model.trim().toLowerCase(),
        ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
        baseUrl: needsBase ? baseUrl : null,
      });
      setApiKey("");
      setApiKeySet(saved.apiKeySet);
      setApiKeyMasked(saved.apiKeyMasked);
      onSaved("Chat settings saved.");
    } catch (err) {
      onError(err instanceof ApiError ? err.message : "Save failed");
    } finally {
      setBusy(false);
    }
  }

  if (loading) {
    return <p className="text-sm text-muted-foreground">Loading Chat settings…</p>;
  }

  const needsBase = provider === "ollama" || provider === "openai_compatible";

  return (
    <form className="max-w-lg space-y-3 border border-border bg-card p-4" onSubmit={(e) => void onSubmit(e)}>
      <p className="text-sm text-muted-foreground">
        Inference for in-product Chat. Tools still go through the Jackline Chat
        client and gateway policy. The API key is stored with tenant secrets and
        never sent to the browser after save.
      </p>
      <Field label="Provider">
        <FieldSelect
          value={provider}
          onChange={(e) => setProvider(e.target.value as ChatLlmProvider)}
        >
          <option value="openrouter">openrouter</option>
          <option value="openai">openai</option>
          <option value="anthropic">anthropic</option>
          <option value="ollama">ollama</option>
          <option value="openai_compatible">openai_compatible</option>
        </FieldSelect>
      </Field>
      <Field label="Model" htmlFor="chat-model">
        <Input
          id="chat-model"
          required
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          placeholder={
            provider === "openrouter"
              ? "anthropic/claude-sonnet-4.6"
              : provider === "anthropic"
                ? "claude-sonnet-4-6"
                : "gpt-4.1"
          }
          value={model}
          onChange={(e) => setModel(e.target.value)}
        />
      </Field>
      {needsBase ? (
        <Field label="Base URL" htmlFor="chat-base-url">
          <Input
            id="chat-base-url"
            required
            placeholder="http://127.0.0.1:11434/v1"
            value={baseUrl}
            onChange={(e) => setBaseUrl(e.target.value)}
          />
        </Field>
      ) : null}
      <Field label="API key" htmlFor="chat-api-key">
        <Input
          id="chat-api-key"
          type="password"
          autoComplete="off"
          placeholder={
            apiKeySet
              ? (apiKeyMasked ?? "Saved — paste to replace")
              : provider === "ollama"
                ? "Optional for Ollama"
                : "Paste provider API key"
          }
          value={apiKey}
          onChange={(e) => setApiKey(e.target.value)}
          required={!apiKeySet && provider !== "ollama"}
        />
      </Field>
      <Button type="submit" disabled={busy}>
        {busy ? "Saving…" : "Save Chat settings"}
      </Button>
    </form>
  );
}

function PlatformEmailSettingsForm({
  onError,
  onSaved,
}: {
  onError: (message: string) => void;
  onSaved: (message: string) => void;
}) {
  const { tenantId } = useAuth();
  const [settings, setSettings] = useState<PublicPlatformEmailSettings | null>(
    null,
  );
  const [connectorKey, setConnectorKey] = useState<EmailConnectorKey>("console");
  const [fromEmail, setFromEmail] = useState("");
  const [fromName, setFromName] = useState("");
  const [smtpHost, setSmtpHost] = useState("");
  const [smtpPort, setSmtpPort] = useState("587");
  const [smtpSecure, setSmtpSecure] = useState(false);
  const [smtpUser, setSmtpUser] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);

  const preset = EMAIL_CONNECTOR_PRESETS.find((p) => p.key === connectorKey);

  useEffect(() => {
    if (!tenantId) return;
    let cancelled = false;
    void jacklineApi
      .getPlatformEmailSettings(tenantId)
      .then((data) => {
        if (cancelled) return;
        setSettings(data);
        setConnectorKey(data.connectorKey);
        setFromEmail(data.fromEmail ?? "");
        setFromName(data.fromName ?? "");
        setSmtpHost(data.smtpHost ?? "");
        setSmtpPort(String(data.smtpPort ?? 587));
        setSmtpSecure(data.smtpSecure);
        setSmtpUser(data.smtpUser ?? "");
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          onError(
            err instanceof ApiError ? err.message : "Failed to load email settings",
          );
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [tenantId, onError]);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (!tenantId) return;
    setBusy(true);
    try {
      const saved = await jacklineApi.updatePlatformEmailSettings(tenantId, {
        connectorKey,
        fromEmail: fromEmail.trim(),
        fromName: fromName.trim() || undefined,
        ...(connectorKey === "smtp"
          ? {
              smtpHost: smtpHost.trim(),
              smtpPort: Number(smtpPort),
              smtpSecure,
              smtpUser: smtpUser.trim() || undefined,
              ...(apiKey.trim() ? { smtpPass: apiKey.trim() } : {}),
            }
          : {}),
        ...(connectorKey === "resend" && apiKey.trim()
          ? { apiKey: apiKey.trim() }
          : {}),
      });
      setSettings(saved);
      setApiKey("");
      onSaved("Platform email settings saved.");
    } catch (err) {
      onError(err instanceof ApiError ? err.message : "Save failed");
    } finally {
      setBusy(false);
    }
  }

  if (loading) {
    return <p className="text-sm text-muted-foreground">Loading email settings…</p>;
  }

  return (
    <form
      className="max-w-lg space-y-3 border border-border bg-card p-4"
      onSubmit={(e) => void onSubmit(e)}
    >
      <p className="text-sm text-muted-foreground">
        Platform-wide outbound email for verification messages and future
        notifications. Environment variables apply until you save settings here.
        {settings?.source === "environment" ? (
          <span className="mt-1 block text-allow">
            Currently using environment configuration.
          </span>
        ) : null}
        {settings?.deliveryReady ? (
          <span className="mt-1 block text-allow">
            Delivery ready — verification emails can be sent.
          </span>
        ) : (
          <span className="mt-1 block text-deny">
            Not delivery-ready — choose Resend or SMTP and provide credentials.
          </span>
        )}
      </p>
      <Field label="Connector" htmlFor="email-connector">
        <FieldSelect
          id="email-connector"
          value={connectorKey}
          onChange={(e) => setConnectorKey(e.target.value as EmailConnectorKey)}
        >
          {EMAIL_CONNECTOR_PRESETS.map((option) => (
            <option key={option.key} value={option.key}>
              {option.name}
            </option>
          ))}
        </FieldSelect>
      </Field>
      {preset ? (
        <p className="text-xs text-muted-foreground">{preset.description}</p>
      ) : null}
      {connectorKey !== "console" ? (
        <>
          <Field label="From email" htmlFor="email-from">
            <Input
              id="email-from"
              type="email"
              required
              value={fromEmail}
              onChange={(e) => setFromEmail(e.target.value)}
            />
          </Field>
          <Field label="From name (optional)" htmlFor="email-from-name">
            <Input
              id="email-from-name"
              value={fromName}
              onChange={(e) => setFromName(e.target.value)}
            />
          </Field>
        </>
      ) : null}
      {connectorKey === "smtp" ? (
        <>
          <Field label="SMTP host" htmlFor="email-smtp-host">
            <Input
              id="email-smtp-host"
              required
              value={smtpHost}
              onChange={(e) => setSmtpHost(e.target.value)}
            />
          </Field>
          <Field label="SMTP port" htmlFor="email-smtp-port">
            <Input
              id="email-smtp-port"
              type="number"
              required
              value={smtpPort}
              onChange={(e) => setSmtpPort(e.target.value)}
            />
          </Field>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={smtpSecure}
              onChange={(e) => setSmtpSecure(e.target.checked)}
            />
            Use TLS (port 465)
          </label>
          <Field label="SMTP user (optional)" htmlFor="email-smtp-user">
            <Input
              id="email-smtp-user"
              value={smtpUser}
              onChange={(e) => setSmtpUser(e.target.value)}
            />
          </Field>
        </>
      ) : null}
      {preset?.requiresApiKey || connectorKey === "smtp" ? (
        <Field
          label={connectorKey === "smtp" ? "SMTP password" : "API key"}
          htmlFor="email-api-key"
        >
          <Input
            id="email-api-key"
            type="password"
            autoComplete="off"
            placeholder={
              settings?.hasApiKey ? "Saved — paste to replace" : "Paste secret"
            }
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
            required={!settings?.hasApiKey && connectorKey === "resend"}
          />
        </Field>
      ) : null}
      <Button type="submit" disabled={busy}>
        {busy ? "Saving…" : "Save email settings"}
      </Button>
    </form>
  );
}
