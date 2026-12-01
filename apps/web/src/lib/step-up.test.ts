import { describe, expect, it } from "vitest";
import { loginUrl, MFA_ACR, stepUpLoginUrl } from "./step-up";

describe("login URLs", () => {
  it("asks Auth0 for MFA and returns to the page", () => {
    const url = new URL(stepUpLoginUrl("/orgs/1?tab=x"), "http://localhost");
    expect(url.pathname).toBe("/auth/login");
    expect(url.searchParams.get("acr_values")).toBe(MFA_ACR);
    expect(url.searchParams.get("returnTo")).toBe("/orgs/1?tab=x");
  });

  it.each(["https://evil.example", "//evil.example", "javascript:alert(1)"])(
    "never redirects off-site (%s)",
    (target) => {
      expect(new URL(loginUrl(target), "http://localhost").searchParams.get("returnTo")).toBe("/");
      expect(new URL(stepUpLoginUrl(target), "http://localhost").searchParams.get("returnTo")).toBe(
        "/",
      );
    },
  );
});
