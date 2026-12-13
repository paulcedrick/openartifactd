import type { CSSProperties } from "react";
import { hash } from "./format";

/**
 * Each project gets a colour field; each page a tint for its preview. Light and dark values go in
 * CSS variables, and components use them as bg-(--field) dark:bg-(--field-d).
 */
type Hue = { field: string; fieldD: string; ink: string; inkD: string; ac: string; tint: string; tintD: string };

const HUES: Hue[] = [
  { field: "#dbeafe", fieldD: "#172554", ink: "#172554", inkD: "#dbeafe", ac: "#2563eb", tint: "#eaf2ff", tintD: "#1e293b" },
  { field: "#dcfce7", fieldD: "#052e16", ink: "#14532d", inkD: "#dcfce7", ac: "#16a34a", tint: "#f0fdf4", tintD: "#14261b" },
  { field: "#ffedd5", fieldD: "#431407", ink: "#7c2d12", inkD: "#ffedd5", ac: "#ea580c", tint: "#fff7ed", tintD: "#2c1a10" },
  { field: "#fef9c3", fieldD: "#422006", ink: "#713f12", inkD: "#fef9c3", ac: "#ca8a04", tint: "#fefce8", tintD: "#29210c" },
  { field: "#ede9fe", fieldD: "#2e1065", ink: "#4c1d95", inkD: "#ede9fe", ac: "#7c3aed", tint: "#f5f3ff", tintD: "#211a35" },
  { field: "#fce7f3", fieldD: "#500724", ink: "#831843", inkD: "#fce7f3", ac: "#db2777", tint: "#fdf2f8", tintD: "#2d1220" },
  { field: "#cffafe", fieldD: "#083344", ink: "#164e63", inkD: "#cffafe", ac: "#0891b2", tint: "#ecfeff", tintD: "#0f2730" },
  { field: "#fee2e2", fieldD: "#450a0a", ink: "#7f1d1d", inkD: "#fee2e2", ac: "#dc2626", tint: "#fdecec", tintD: "#2d1414" },
  { field: "#e2e8f0", fieldD: "#0f172a", ink: "#1e293b", inkD: "#e2e8f0", ac: "#475569", tint: "#eef1f5", tintD: "#1c2230" },
];

export function hueFor(key: string): Hue {
  return HUES[hash(key) % HUES.length]!;
}

/** CSS variables for a project's colour field (null: pages with no project, in neutral stone). */
export function projectVars(name: string | null): CSSProperties {
  if (name === null)
    return { "--field": "#e7e5e4", "--field-d": "#292524", "--ink": "#292524", "--ink-d": "#e7e5e4", "--ac": "#78716c" } as CSSProperties;
  const h = hueFor(name);
  return { "--field": h.field, "--field-d": h.fieldD, "--ink": h.ink, "--ink-d": h.inkD, "--ac": h.ac } as CSSProperties;
}

/** CSS variables for a page preview, from its id. */
export function pageVars(id: string): CSSProperties {
  const h = hueFor(id);
  return { "--tint": h.tint, "--tint-d": h.tintD, "--ink": h.ink, "--ink-d": h.inkD, "--ac": h.ac } as CSSProperties;
}

const AVATARS = ["#fde68a", "#bfdbfe", "#fbcfe8", "#bbf7d0", "#ddd6fe", "#fed7aa", "#a5f3fc", "#fecaca"];
export const avatarColor = (name: string) => AVATARS[hash(name) % AVATARS.length]!;

/** Three bar heights (percent) for a preview, so cards differ at a glance. */
export function bars(id: string): number[] {
  const h = hash(id + "bars");
  return [40 + (h % 45), 55 + ((h >>> 8) % 40), 35 + ((h >>> 16) % 55)];
}

/** A small solid colour for a project's marker square in lists and the sidebar (grey for no project). */
export function swatchColor(name: string | null): string {
  return name === null ? "#8a9a93" : hueFor(name).ac;
}
