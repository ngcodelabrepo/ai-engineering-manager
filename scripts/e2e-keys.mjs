#!/usr/bin/env node
// Prints a throwaway RS256 key pair as env lines for the end-to-end suite:
//   E2E_SIGNING_JWK  private key the web app's test-only login signs with
//   AUTH_JWKS_JSON   matching public key set the API trusts in test mode
// Usage (CI): node scripts/e2e-keys.mjs >> "$GITHUB_ENV"
import { generateKeyPairSync, randomUUID } from "node:crypto";

const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const kid = `e2e-${randomUUID()}`;
const priv = { ...privateKey.export({ format: "jwk" }), kid, alg: "RS256", use: "sig" };
const pub = { ...publicKey.export({ format: "jwk" }), kid, alg: "RS256", use: "sig" };
console.log(`E2E_SIGNING_JWK=${JSON.stringify(priv)}`);
console.log(`AUTH_JWKS_JSON=${JSON.stringify({ keys: [pub] })}`);
