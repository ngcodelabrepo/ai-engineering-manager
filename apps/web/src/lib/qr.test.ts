import { afterEach, describe, expect, it } from "vitest";
import { appBaseUrl, qrDataUrl } from "./qr";

describe("build download QR codes (MD-5)", () => {
  const saved = process.env.APP_BASE_URL;
  afterEach(() => {
    if (saved === undefined) delete process.env.APP_BASE_URL;
    else process.env.APP_BASE_URL = saved;
  });

  it("renders an SVG image", async () => {
    const url = await qrDataUrl("https://aiem.example/orgs/o/builds/b/download");
    expect(url.startsWith("data:image/svg+xml;utf8,")).toBe(true);
    expect(decodeURIComponent(url)).toContain("<svg");
  });

  it("points at the web app's configured address", () => {
    process.env.APP_BASE_URL = "https://aiem.example/";
    expect(appBaseUrl("ignored:3000")).toBe("https://aiem.example");
    delete process.env.APP_BASE_URL;
    expect(appBaseUrl("192.168.1.12:3000")).toBe("http://192.168.1.12:3000");
  });
});
