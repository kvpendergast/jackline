import { createAuthClient } from "better-auth/react";

/**
 * Same-origin via Vite proxy → API `/api/auth/*`.
 * Generic OIDC/SSO providers sign in through `signIn.social({ provider })`
 * (Better Auth 1.7 removed `genericOAuthClient()` and `signIn.oauth2`).
 */
export const authClient = createAuthClient();
