import "server-only";
import { Auth0Client } from "@auth0/nextjs-auth0/server";

/**
 * Auth0 client (Regular Web Application "AIEM Web"). Reads AUTH0_DOMAIN, AUTH0_CLIENT_ID,
 * AUTH0_CLIENT_SECRET, AUTH0_SECRET (cookie encryption) and APP_BASE_URL from the environment.
 * Access tokens are requested for the platform API (AUTH0_AUDIENCE).
 */
export const auth0 = new Auth0Client({
  authorizationParameters: {
    audience: process.env.AUTH0_AUDIENCE,
    scope: "openid profile email offline_access",
  },
});
