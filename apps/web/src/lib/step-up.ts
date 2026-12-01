/** OpenID PAPE policy asking Auth0 for a multi-factor login (see docs/auth0.md Action). */
export const MFA_ACR = "http://schemas.openid.net/pape/policies/2007/06/multi-factor";

/** Login URL that forces MFA and returns the user to where they were. */
export function stepUpLoginUrl(returnTo: string): string {
  const safe = returnTo.startsWith("/") && !returnTo.startsWith("//") ? returnTo : "/";
  const params = new URLSearchParams({ acr_values: MFA_ACR, returnTo: safe });
  return `/auth/login?${params.toString()}`;
}

/** Plain login URL that returns the user to where they were. */
export function loginUrl(returnTo: string): string {
  const safe = returnTo.startsWith("/") && !returnTo.startsWith("//") ? returnTo : "/";
  return `/auth/login?${new URLSearchParams({ returnTo: safe }).toString()}`;
}
