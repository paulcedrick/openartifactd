// Shared by the updater service and the app that calls it. Bun and Node built-ins only: the updater image carries
// no node_modules.

import { createHmac, timingSafeEqual } from "node:crypto";

/** The only image the updater will ever install. */
export const IMAGE = "ghcr.io/paulcedrick/openartifactd";

/** A release version, and nothing else: no tag names, digests, paths or shell characters. */
export const isRelease = (v: unknown): v is string => typeof v === "string" && /^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(v);

/**
 * The secret the app shows the updater. UPDATER_TOKEN if set; otherwise derived from SESSION_SECRET, which both
 * containers read from .env, so a server needs no new setting.
 */
export function updaterToken(env: Record<string, string | undefined>): string | null {
  if (env.UPDATER_TOKEN) return env.UPDATER_TOKEN;
  if (!env.SESSION_SECRET) return null;
  return createHmac("sha256", env.SESSION_SECRET).update("openartifactd updater token").digest("base64url");
}

export function sameSecret(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** The value of OA_VERSION in a .env file's text, or null when the line is missing or empty. */
export function readVersionLine(text: string): string | null {
  for (const line of text.split("\n")) {
    const m = /^\s*(?:export\s+)?OA_VERSION\s*=\s*(.*?)\s*$/.exec(line);
    if (m) return m[1]!.replace(/^(['"])(.*)\1$/, "$2") || null;
  }
  return null;
}

/**
 * Sets OA_VERSION, leaving every other line exactly as it was. null removes the setting, which means the compose
 * default (stable). Adds the line at the end when there is none.
 */
export function writeVersionLine(text: string, value: string | null): string {
  const lines = text.split("\n");
  const i = lines.findIndex((l) => /^\s*(?:export\s+)?OA_VERSION\s*=/.test(l));
  const line = `OA_VERSION=${value ?? ""}`;
  if (i >= 0) lines[i] = line;
  else {
    if (lines.length && lines.at(-1) === "") lines.pop();
    lines.push(line, "");
  }
  return lines.join("\n");
}
