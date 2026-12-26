import QRCode from "qrcode";

/**
 * MD-5: a QR code as an SVG data URL (rendered with <img>, so no markup is injected into the page).
 * It encodes a page of this web app, not a storage link: scanning it signs the person in and
 * the platform checks they may download before handing out a 15-minute link.
 */
export async function qrDataUrl(text: string): Promise<string> {
  const svg = await QRCode.toString(text, { type: "svg", margin: 1, errorCorrectionLevel: "M" });
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

/** The web app's own address, for links meant to be opened on another device. */
export function appBaseUrl(requestHost: string | null): string {
  const configured = process.env.APP_BASE_URL?.replace(/\/+$/, "");
  if (configured) return configured;
  return requestHost ? `http://${requestHost}` : "http://localhost:3000";
}
