import { safeLoginReturnTo } from "@jackline/shared";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { Link, Navigate, useNavigate, useSearchParams } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useAuth } from "@/components/auth-provider";
import { authClient } from "@/lib/auth-client";
import { jacklineApi } from "@/lib/jackline-api";
import { authCompleteRedirect } from "@/pages/AuthCompletePage";

const PLATFORM_GOOGLE_ID = "google";

function oauthErrorMessage(code: string, description?: string | null): string {
  const detail = description?.trim();
  const withDetail = (message: string) =>
    detail ? `${message} (${detail})` : message;

  switch (code) {
    case "account_not_linked":
      return "This Google email matches an existing password account that is not verified yet. Sign in with email and password first — we will send a verification link — then try Google again.";
    case "sso_account_not_linked":
      return "Single sign-on could not be used for this account. Sign in the way you did before, or ask your organization admin for help.";
    case "unable_to_create_user":
      return "Could not create your account from Google. Try again or use email and password.";
    case "unable_to_create_session":
      return "Signed in with Google but could not start a session. Try again.";
    case "signup_disabled":
      return "New account creation is disabled on this instance. Ask an admin for an invite.";
    case "state_mismatch":
    case "please_restart_the_process":
      return "Sign-in expired or was interrupted. Please try Google again.";
    case "oauth_provider_not_found":
      return "Google sign-in is not enabled on this instance. Ask an operator to set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET.";
    case "invalid_code":
      return withDetail(
        "Google sign-in failed while exchanging the auth code. Confirm the Google Cloud OAuth client secret matches Secret Manager (jackline-pulumi-googleClientSecret) and that the authorized redirect URI is exactly /api/auth/callback/google.",
      );
    default:
      return withDetail(
        `Google sign-in failed (${code.replace(/_/g, " ")}). Try again.`,
      );
  }
}

function loginErrorCallbackUrl(): string {
  return `${window.location.origin}/login`;
}

export function LoginPage() {
  const { user, loading, refresh } = useAuth();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const returnTo = safeLoginReturnTo(
    searchParams.get("return_to"),
    window.location.origin,
  );
  const oauthError = searchParams.get("error");
  const oauthErrorDescription = searchParams.get("error_description");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [inviteToken, setInviteToken] = useState("");
  const [providers, setProviders] = useState<
    Array<{ providerId: string; label: string }>
  >([]);
  const googleProvider = providers.find((p) => p.providerId === PLATFORM_GOOGLE_ID);
  const tenantProviders = providers.filter(
    (p) => p.providerId !== PLATFORM_GOOGLE_ID,
  );
  const [signupOpen, setSignupOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    void jacklineApi
      .listSsoProviders()
      .then((page) => setProviders(page.items))
      .catch(() => setProviders([]));
    void jacklineApi
      .signupStatus()
      .then((s) => setSignupOpen(s.open))
      .catch(() => setSignupOpen(false));
  }, []);

  useEffect(() => {
    if (oauthError) {
      setError(oauthErrorMessage(oauthError, oauthErrorDescription));
    }
  }, [oauthError, oauthErrorDescription]);

  function finishLoginRedirect() {
    if (returnTo) {
      window.location.assign(returnTo);
      return;
    }
    navigate("/auth/complete?intent=login", { replace: true });
  }

  if (!loading && user?.emailVerified) {
    if (returnTo) {
      window.location.assign(returnTo);
      return null;
    }
    return <Navigate to="/dashboard" replace />;
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const result = await authClient.signIn.email({
        email,
        password,
        callbackURL: authCompleteRedirect(
          "login",
          inviteToken.trim() || undefined,
          returnTo,
        ),
      });
      if (result.error) {
        const code = result.error.code ?? "";
        if (code === "EMAIL_NOT_VERIFIED") {
          navigate("/verify-email", {
            replace: true,
            state: { email, returnTo },
          });
          return;
        }
        setError(result.error.message ?? "Sign in failed");
        return;
      }
      if (inviteToken.trim()) {
        await jacklineApi.acceptInvite(inviteToken.trim());
      }
      await refresh();
      finishLoginRedirect();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Sign in failed");
    } finally {
      setSubmitting(false);
    }
  }

  async function onGoogle(intent: "login" | "signup") {
    setError(null);
    setSubmitting(true);
    try {
      await authClient.signIn.social({
        provider: "google",
        callbackURL: authCompleteRedirect(
          intent,
          intent === "login" ? inviteToken.trim() || undefined : undefined,
          returnTo,
        ),
        errorCallbackURL: loginErrorCallbackUrl(),
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Google sign-in failed");
      setSubmitting(false);
    }
  }

  async function onSso(providerId: string) {
    setError(null);
    setSubmitting(true);
    try {
      await authClient.signIn.social({
        provider: providerId,
        callbackURL: authCompleteRedirect(
          "login",
          inviteToken.trim() || undefined,
          returnTo,
        ),
        errorCallbackURL: loginErrorCallbackUrl(),
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "SSO failed");
      setSubmitting(false);
    }
  }

  return (
    <AuthScreen
      title="Sign in"
      subtitle="Access your Jackline control plane."
      footer={
        signupOpen ? (
          <>
            No organization yet?{" "}
            <Link to="/signup" className="text-primary hover:underline">
              Create one
            </Link>
          </>
        ) : (
          <>Need access? Ask an admin for an invite.</>
        )
      }
    >
      {googleProvider ? (
        <Button
          type="button"
          variant="outline"
          className="mb-4 w-full"
          disabled={submitting}
          onClick={() => void onGoogle("login")}
        >
          {googleProvider.label}
        </Button>
      ) : null}
      <form className="space-y-4" onSubmit={(e) => void onSubmit(e)}>
        <Field label="Email" htmlFor="email">
          <Input
            id="email"
            type="email"
            autoComplete="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
        </Field>
        <Field label="Password" htmlFor="password">
          <Input
            id="password"
            type="password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </Field>
        <Field label="Invite token (optional)" htmlFor="invite">
          <Input
            id="invite"
            value={inviteToken}
            onChange={(e) => setInviteToken(e.target.value)}
            placeholder="inv_…"
          />
        </Field>
        {error ? <p className="text-sm text-deny">{error}</p> : null}
        <Button type="submit" className="w-full" disabled={submitting}>
          {submitting ? "Signing in…" : "Sign in"}
        </Button>
      </form>
      {tenantProviders.length > 0 ? (
        <div className="mt-4 space-y-2 border-t border-border pt-4">
          <p className="section-label">SSO</p>
          {tenantProviders.map((p) => (
            <Button
              key={p.providerId}
              type="button"
              variant="outline"
              className="w-full"
              disabled={submitting}
              onClick={() => void onSso(p.providerId)}
            >
              {p.label}
            </Button>
          ))}
        </div>
      ) : null}
    </AuthScreen>
  );
}

export function SignupPage() {
  const { user, loading, refresh } = useAuth();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const oauthError = searchParams.get("error");
  const oauthErrorDescription = searchParams.get("error_description");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [organizationName, setOrganizationName] = useState("");
  const [providers, setProviders] = useState<
    Array<{ providerId: string; label: string }>
  >([]);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [signupOpen, setSignupOpen] = useState<boolean | null>(null);
  const [verificationSkipped, setVerificationSkipped] = useState(false);

  const googleProvider = providers.find((p) => p.providerId === PLATFORM_GOOGLE_ID);

  useEffect(() => {
    void jacklineApi
      .listSsoProviders()
      .then((page) => setProviders(page.items))
      .catch(() => setProviders([]));
    void jacklineApi
      .signupStatus()
      .then((s) => setSignupOpen(s.open))
      .catch(() => setSignupOpen(false));
    void jacklineApi
      .getEmailDeliveryStatus()
      .then((s) => setVerificationSkipped(s.verificationSkipped))
      .catch(() => setVerificationSkipped(false));
  }, []);

  useEffect(() => {
    if (oauthError) {
      setError(oauthErrorMessage(oauthError, oauthErrorDescription));
    }
  }, [oauthError, oauthErrorDescription]);

  if (!loading && user?.emailVerified) {
    return <Navigate to="/dashboard" replace />;
  }

  if (signupOpen === false) {
    return <Navigate to="/login" replace />;
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const result = await jacklineApi.signup({
        name,
        email,
        password,
        organizationName,
      });
      if (result.user.emailVerified) {
        // No email provider: the API skipped verification and signed us in.
        await refresh();
        navigate("/auth/complete?intent=login", { replace: true });
        return;
      }
      navigate("/verify-email", { replace: true, state: { email } });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Signup failed");
    } finally {
      setSubmitting(false);
    }
  }

  async function onGoogleSignup() {
    setError(null);
    setSubmitting(true);
    try {
      await authClient.signIn.social({
        provider: "google",
        callbackURL: authCompleteRedirect("signup"),
        errorCallbackURL: loginErrorCallbackUrl(),
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Google sign-up failed");
      setSubmitting(false);
    }
  }

  if (signupOpen === null) {
    return (
      <div className="flex min-h-svh items-center justify-center text-sm text-muted-foreground">
        Loading…
      </div>
    );
  }

  return (
    <AuthScreen
      title="Create organization"
      subtitle="Spin up a tenant and the first full_admin."
      footer={
        <>
          Already have an account?{" "}
          <Link to="/login" className="text-primary hover:underline">
            Sign in
          </Link>
        </>
      }
    >
      {googleProvider ? (
        <Button
          type="button"
          variant="outline"
          className="mb-4 w-full"
          disabled={submitting}
          onClick={() => void onGoogleSignup()}
        >
          {googleProvider.label}
        </Button>
      ) : null}
      <form className="space-y-4" onSubmit={onSubmit}>
        <Field label="Organization" htmlFor="org">
          <Input
            id="org"
            required
            value={organizationName}
            onChange={(e) => setOrganizationName(e.target.value)}
          />
        </Field>
        <Field label="Your name" htmlFor="name">
          <Input
            id="name"
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </Field>
        <Field label="Email" htmlFor="signup-email">
          <Input
            id="signup-email"
            type="email"
            autoComplete="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
        </Field>
        <Field label="Password" htmlFor="signup-password">
          <Input
            id="signup-password"
            type="password"
            autoComplete="new-password"
            required
            minLength={8}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </Field>
        {verificationSkipped ? (
          <p className="text-xs text-muted-foreground">
            Email isn't configured on this instance, so your email address
            won't be verified. Set up Settings → Email before inviting others.
          </p>
        ) : null}
        {error ? <p className="text-sm text-deny">{error}</p> : null}
        <Button type="submit" className="w-full" disabled={submitting}>
          {submitting ? "Creating…" : "Create organization"}
        </Button>
      </form>
    </AuthScreen>
  );
}

function AuthScreen({
  title,
  subtitle,
  footer,
  children,
}: {
  title: string;
  subtitle: string;
  footer: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="lattice-bg flex min-h-svh items-center justify-center p-4 pt-[max(1rem,env(safe-area-inset-top))] pb-[max(1rem,env(safe-area-inset-bottom))] sm:p-6">
      <div className="w-full max-w-md border border-border bg-card p-5 shadow-none sm:p-6">
        <div className="mb-6 space-y-1">
          <p className="section-label">Jackline</p>
          <h1 className="text-2xl font-medium tracking-[-0.03em]">{title}</h1>
          <p className="text-sm text-muted-foreground">{subtitle}</p>
        </div>
        {children}
        <p className="mt-6 text-center text-sm text-muted-foreground">{footer}</p>
      </div>
    </div>
  );
}

function Field({
  label,
  htmlFor,
  children,
}: {
  label: string;
  htmlFor: string;
  children: ReactNode;
}) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={htmlFor}>{label}</Label>
      {children}
    </div>
  );
}
