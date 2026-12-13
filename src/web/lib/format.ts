/** Dates arrive as ISO strings after the trip through JSON; the server renders from the same strings. */
export type When = string | Date;

export function ago(d: When, now: number): string {
  const s = Math.max(0, Math.round((now - new Date(d).getTime()) / 1000));
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  if (s < 86400 * 2) return "yesterday";
  if (s < 86400 * 7) return `${Math.floor(s / 86400)}d ago`;
  if (s < 86400 * 30) return `${Math.floor(s / 86400 / 7)}w ago`;
  return day(d);
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "Dec 3, 2026" in UTC, so the server and the browser print the same thing. */
export function day(d: When): string {
  const x = new Date(d);
  return `${MONTHS[x.getUTCMonth()]} ${x.getUTCDate()}, ${x.getUTCFullYear()}`;
}

export const bytes = (n: number) =>
  n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(0)} KB` : n < 1073741824 ? `${(n / 1048576).toFixed(1)} MB` : `${(n / 1073741824).toFixed(2)} GB`;

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** A count that may have stopped at its cap: 1000 and capped reads "1,000+". */
export const atLeast = (n: number, capped?: boolean) => (capped ? `${n.toLocaleString("en-US")}+` : String(n));

export function initials(name: string): string {
  const parts = name.split(/[-_.\s@]+/).filter(Boolean);
  const two = parts.length > 1 ? parts[0]![0]! + parts[1]![0]! : name.slice(0, 2);
  return two.toUpperCase();
}

/** Small stable hash, for picking colours from a name or id. */
export function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

/** Human list: "a, b and c". */
export function list(xs: string[]): string {
  if (xs.length < 2) return xs.join("");
  return `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`;
}
