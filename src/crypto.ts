import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

const B36 = "abcdefghijklmnopqrstuvwxyz0123456789";
const B62 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";

export function randomString(len: number, alphabet = B62): string {
  const bytes = randomBytes(len * 2);
  let out = "";
  for (let i = 0; out.length < len && i < bytes.length; i++) {
    const b = bytes[i]!;
    if (b < 256 - (256 % alphabet.length)) out += alphabet[b % alphabet.length];
  }
  return out.length === len ? out : randomString(len, alphabet);
}

/** Artifact ids become hostnames, so: lowercase letters and digits, starting with a letter. */
export const newArtifactId = () => randomString(1, B36.slice(0, 26)) + randomString(7, B36);

export const newApiKey = () => "oa_" + randomString(40);

function sign(secret: string, payload: string): string {
  return createHmac("sha256", secret).update(payload).digest("base64url");
}

/**
 * A view token lets the content host serve one version of one artifact for a short time.
 * It goes in the URL path, so the content host never needs cookies.
 */
export function makeViewToken(secret: string, id: string, version: number, ttlSeconds = 2 * 3600, now = Date.now()): string {
  const exp = Math.floor(now / 1000) + ttlSeconds;
  return `${version}.${exp}.${sign(secret, `view:${id}:${version}:${exp}`)}`;
}

export function checkViewToken(secret: string, id: string, token: string, now = Date.now()): number | null {
  const [v, exp, sig] = token.split(".");
  if (!v || !exp || !sig || !/^\d+$/.test(v) || !/^\d+$/.test(exp)) return null;
  if (Number(exp) * 1000 < now) return null;
  const want = Buffer.from(sign(secret, `view:${id}:${v}:${exp}`));
  const got = Buffer.from(sig);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
  return Number(v);
}
