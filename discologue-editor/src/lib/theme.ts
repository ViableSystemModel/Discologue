export function readableAccent(accent: string): string {
  return `color-mix(in srgb, ${accent} 65%, var(--foreground))`;
}
