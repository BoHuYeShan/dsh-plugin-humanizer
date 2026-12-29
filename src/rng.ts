/**
 * Deterministic pseudo-random helpers. All decisions are derived from
 * (seed, key parts) so the same seed + same units always produce the same
 * surface text, independent of how the input was chunked.
 */

/** FNV-1a 32-bit hash of a string. */
export function hashString(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** mulberry32 PRNG -> function returning float in [0, 1). */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Derive an independent PRNG from a base seed and arbitrary key parts. */
export function deriveRng(seed: number, ...parts: Array<string | number>): () => number {
  const key = `${seed >>> 0}|${parts.join('|')}`;
  return mulberry32(hashString(key));
}

/** Weighted choice among entries with non-negative weights. Returns index or -1. */
export function weightedIndex(weights: number[], rng: () => number): number {
  let total = 0;
  for (const w of weights) total += w > 0 ? w : 0;
  if (total <= 0) return -1;
  let r = rng() * total;
  for (let i = 0; i < weights.length; i++) {
    const w = weights[i] > 0 ? weights[i] : 0;
    r -= w;
    if (r < 0) return i;
  }
  return weights.length - 1;
}
