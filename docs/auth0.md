# Auth0 setup

Tenant: `dev-jg3qw3lceynz55c5.us.auth0.com` (development).

| Item                           | Value                                                                                     |
| ------------------------------ | ----------------------------------------------------------------------------------------- |
| Application                    | `AIEM Web`, Regular Web Application                                                       |
| Callback / logout / web origin | `http://localhost:3000/auth/callback`, `http://localhost:3000`, `http://localhost:3000`   |
| API                            | `AIEM API`, identifier `https://api.aiem.ngcodelab.com`, RS256                            |
| MFA                            | One-time password enabled; policy **Never** (the platform asks for MFA only where needed) |

## Post-login Action (required)

Auth0 access tokens do not include the user's email, name or whether MFA was used. The API needs
all three, so add this Action once:

1. **Actions → Library → Create Action → Build from scratch**: name `AIEM claims`, trigger
   **Login / Post Login**, runtime Node 22.
2. Replace the code with the snippet below, then **Deploy**.
3. **Actions → Triggers → post-login**: drag `AIEM claims` into the flow, then **Apply**.

```js
const MFA_ACR = "http://schemas.openid.net/pape/policies/2007/06/multi-factor";

exports.onExecutePostLogin = async (event, api) => {
  const ns = "https://aiem.ngcodelab.com/";
  const usedMfa = (event.authentication?.methods ?? []).some((m) => m.name === "mfa");
  // Step-up: the web app asks for MFA (acr_values) when an approval needs it.
  const wantsMfa = (event.transaction?.acr_values ?? []).includes(MFA_ACR);
  if (wantsMfa && !usedMfa) {
    // Tokens are only issued after this challenge succeeds, so the claim below is safe.
    api.multifactor.enable("any", { allowRememberBrowser: false });
  }
  api.accessToken.setCustomClaim(`${ns}email`, event.user.email);
  api.accessToken.setCustomClaim(`${ns}name`, event.user.name);
  api.accessToken.setCustomClaim(`${ns}amr`, usedMfa || wantsMfa ? ["mfa"] : []);
};
```

If you added the earlier version of this Action, replace its code with the one above and
**Deploy** again.

## Secrets

The client secret goes in your local `.env` (`AUTH0_CLIENT_SECRET`) and, for deployed
environments, in GitHub environment secrets. Never commit it or paste it into chat.
