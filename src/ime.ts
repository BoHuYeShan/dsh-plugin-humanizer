import { readFileSync } from 'node:fs';
import { pinyin } from 'pinyin-pro';
import { weightedIndex } from './rng.js';

export type ConfusionKind = 'nasal' | 'flat_retroflex' | 'fuzzy';

export interface LexEntry {
  word: string;
  py: string[];
  pyKey: string;
  freq: number;
}

export interface Candidate extends LexEntry {
  /** 1-based position in the candidate list for its pinyin (theoretical IME order). */
  rank: number;
}

export interface PinyinVariant {
  kind: ConfusionKind;
  syllables: string[];
  key: string;
  syllableIndex: number;
}

interface LexiconData {
  words: Array<[string, number]>;
  chars: string;
}

let cachedLexicon: Map<string, LexEntry> | null = null;
let cachedByPinyin: Map<string, LexEntry[]> | null = null;

/** Lowercase, ASCII-only pinyin syllables for Chinese text (ü is written as v). */
export function pinyinOf(text: string): string[] {
  const raw = pinyin(text, { toneType: 'none', type: 'array', v: true }) as string[];
  return raw.map((s) => s.toLowerCase().replace(/[^a-z]/g, '')).filter((s) => s.length > 0);
}

export function pinyinKeyOf(text: string): string {
  return pinyinOf(text).join('');
}

function buildLexicon(): void {
  if (cachedLexicon) return;
  const data = JSON.parse(
    readFileSync(new URL('../data/lexicon.json', import.meta.url), 'utf8'),
  ) as LexiconData;
  const entries = new Map<string, LexEntry>();
  const add = (word: string, freq: number): void => {
    if (!word) return;
    const existing = entries.get(word);
    if (existing) {
      existing.freq = Math.max(existing.freq, freq);
      return;
    }
    const py = pinyinOf(word);
    if (py.length === 0) return;
    entries.set(word, { word, py, pyKey: py.join(''), freq });
  };
  for (const [word, freq] of data.words) add(word, freq);
  // Single characters: earlier characters in the list are more frequent, giving
  // a plausible candidate order for homophone clicks.
  const chars = Array.from(data.chars);
  for (let i = 0; i < chars.length; i++) add(chars[i], Math.max(800, 50000 - i * 7));

  cachedLexicon = entries;
  const byPinyin = new Map<string, LexEntry[]>();
  for (const entry of entries.values()) {
    const list = byPinyin.get(entry.pyKey) ?? [];
    list.push(entry);
    byPinyin.set(entry.pyKey, list);
  }
  for (const list of byPinyin.values()) {
    list.sort((a, b) => b.freq - a.freq || (a.word < b.word ? -1 : 1));
  }
  cachedByPinyin = byPinyin;
}

export function getLexicon(): Map<string, LexEntry> {
  buildLexicon();
  return cachedLexicon as Map<string, LexEntry>;
}

export function lookupEntry(word: string): LexEntry | undefined {
  buildLexicon();
  return cachedLexicon?.get(word);
}

/**
 * Candidate list shown by the IME for a typed pinyin string, ordered by frequency.
 * `charsOnly` restricts to single-character candidates.
 */
export function candidatesForPinyinKey(pyKey: string, charsOnly = false): Candidate[] {
  buildLexicon();
  const list = (cachedByPinyin?.get(pyKey) ?? []).filter((e) => !charsOnly || e.word.length === 1);
  return list.map((e, i) => ({ ...e, rank: i + 1 }));
}

export function candidatesForSyllables(syllables: string[], charsOnly = false): Candidate[] {
  return candidatesForPinyinKey(syllables.join(''), charsOnly);
}

/** Theoretical rank (1-based) of a word in its own pinyin candidate list, 0 if unknown. */
export function theoreticalRankOf(word: string, charsOnly = false): number {
  const entry = lookupEntry(word);
  if (!entry) return 0;
  const cands = candidatesForPinyinKey(entry.pyKey, charsOnly);
  return cands.find((c) => c.word === word)?.rank ?? 0;
}

// ---------------------------------------------------------------------------
// Pinyin confusion variants: nasal finals, flat/retroflex initials, fuzzy initials
// ---------------------------------------------------------------------------

function nasalSyllable(s: string): string[] {
  if (s.endsWith('ang') || s.endsWith('ing') || s.endsWith('eng')) return [s.slice(0, -1)];
  if (s.endsWith('an') || s.endsWith('in') || s.endsWith('en')) return [`${s}g`];
  return [];
}

function flatSyllable(s: string): string[] {
  if (s.startsWith('zh') && s.length > 2) return [`z${s.slice(2)}`];
  if (s.startsWith('ch') && s.length > 2) return [`c${s.slice(2)}`];
  if (s.startsWith('sh') && s.length > 2) return [`s${s.slice(2)}`];
  if (s.startsWith('z') && !s.startsWith('zh')) return [`zh${s.slice(1)}`];
  if (s.startsWith('c') && !s.startsWith('ch')) return [`ch${s.slice(1)}`];
  if (s.startsWith('s') && !s.startsWith('sh')) return [`sh${s.slice(1)}`];
  return [];
}

function fuzzySyllable(s: string): string[] {
  if (s.startsWith('n')) return [`l${s.slice(1)}`];
  if (s.startsWith('l')) return [`n${s.slice(1)}`];
  if (s.startsWith('f')) return [`h${s.slice(1)}`];
  if (s.startsWith('h')) return [`f${s.slice(1)}`];
  return [];
}

/** All single-syllable confusion variants of a pinyin sequence (deduplicated). */
export function confusionVariants(py: string[]): PinyinVariant[] {
  const out: PinyinVariant[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < py.length; i++) {
    const syl = py[i];
    const groups: Array<[ConfusionKind, string[]]> = [
      ['nasal', nasalSyllable(syl)],
      ['flat_retroflex', flatSyllable(syl)],
      ['fuzzy', fuzzySyllable(syl)],
    ];
    for (const [kind, alts] of groups) {
      for (const alt of alts) {
        if (!alt || alt === syl) continue;
        const next = [...py];
        next[i] = alt;
        const key = next.join('');
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({ kind, syllables: next, key, syllableIndex: i });
      }
    }
  }
  return out;
}

/** Classify how a surface pinyin differs from the target pinyin, if at all. */
export function classifyPinyinDiff(target: string[], surface: string[]): ConfusionKind | 'homophone' | null {
  if (target.join('') === surface.join('')) return null;
  const len = Math.max(target.length, surface.length);
  for (let i = 0; i < len; i++) {
    const a = target[i] ?? '';
    const b = surface[i] ?? '';
    if (a === b) continue;
    if (nasalSyllable(a).includes(b) || nasalSyllable(b).includes(a)) {
      return b === nasalSyllable(a)[0] || a === nasalSyllable(b)[0] ? 'nasal' : 'nasal';
    }
    if (flatSyllable(a).includes(b) || flatSyllable(b).includes(a)) return 'flat_retroflex';
    if (fuzzySyllable(a).includes(b) || fuzzySyllable(b).includes(a)) return 'fuzzy';
    return 'homophone';
  }
  return 'homophone';
}

// ---------------------------------------------------------------------------
// Click model: P(click = k) ∝ exp(-|k - anchor_rank| / tau) * habit_weight[k]
// ---------------------------------------------------------------------------

export interface ClickModelOptions {
  /** Rank the user is aiming at (normally 1, or the habitual word's rank). */
  anchorRank?: number;
  /** The user's habitual wrong word, if any; gets habit_boost weight. */
  habitWord?: string;
  /** Never choose this word (e.g. the correct target in a pure misclick). */
  excludeWord?: string;
  tau: number;
  firstCandidateWeight: number;
  habitBoost: number;
  rng: () => number;
}

export interface ClickResult {
  candidate: Candidate;
  probability: number;
}

/** Sample which candidate the user clicks, and report its marginal probability. */
export function clickCandidate(candidates: Candidate[], opts: ClickModelOptions): ClickResult | null {
  const anchor = opts.anchorRank ?? 1;
  const eligible = candidates.filter((c) => c.word !== opts.excludeWord);
  if (eligible.length === 0) return null;
  const weights = eligible.map((c) => {
    let w = Math.exp(-Math.abs(c.rank - anchor) / opts.tau);
    if (c.rank === 1) w *= opts.firstCandidateWeight;
    if (opts.habitWord && c.word === opts.habitWord) w *= opts.habitBoost;
    return w;
  });
  const idx = weightedIndex(weights, opts.rng);
  if (idx < 0) return null;
  const total = weights.reduce((a, b) => a + b, 0);
  return { candidate: eligible[idx], probability: weights[idx] / total };
}

/** Full probability distribution (for tests, docs and explanation). */
export function clickDistribution(candidates: Candidate[], opts: Omit<ClickModelOptions, 'rng'>): number[] {
  const anchor = opts.anchorRank ?? 1;
  const eligible = candidates.filter((c) => c.word !== opts.excludeWord);
  const weights = eligible.map((c) => {
    let w = Math.exp(-Math.abs(c.rank - anchor) / opts.tau);
    if (c.rank === 1) w *= opts.firstCandidateWeight;
    if (opts.habitWord && c.word === opts.habitWord) w *= opts.habitBoost;
    return w;
  });
  const total = weights.reduce((a, b) => a + b, 0) || 1;
  return weights.map((w) => w / total);
}
