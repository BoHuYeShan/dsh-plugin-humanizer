import { readFileSync } from 'node:fs';

/** Default whitelist: URLs, ASCII words / identifiers and digit runs are never edited. */
export const DEFAULT_WHITELIST_PATTERNS = ['https?://\\S+', '[A-Za-z0-9_]+', '\\d+'];

export interface HumanizerConfig {
  /** Master switch for the output-side post-processor. */
  enabled: boolean;
  /** Deterministic seed. Same seed + same text => same surface text. */
  seed: number;
  /**
   * Error sites per 100 transformable characters.
   * Role-play default is deliberately low (1.2); the original benchmark value is 2.5.
   */
  error_rate_per_100_chars: number;
  nasal_confusion_prob: number;
  flat_retroflex_prob: number;
  fuzzy_sound_prob: number;
  habit_word_prob: number;
  candidate_click_prob: number;
  hand_slip_prob: number;
  homophone_prob: number;
  punctuation_prob: number;
  /** Chance that a planned error is caught by lookahead and never emitted. */
  self_correction_prob: number;
  /** Streaming holdback in characters (roughly 1-2 words). */
  lookahead_chars: number;
  /** Hint kept for docs / future segmentation; lookahead_chars is authoritative. */
  lookahead_words: number;
  /** Click-model temperature (smaller => more likely to click near the intended rank). */
  click_tau: number;
  /** Extra weight for the first candidate. */
  first_candidate_weight: number;
  /** Multiplier applied to a user's habitual wrong word in the candidate list. */
  habit_boost: number;
  whitelist_patterns: string[];
  /** Literal words/names that must stay untouched (e.g. people, places). */
  protected_words: string[];
  /** Long-term habitual replacements: correct -> user's fixed wrong form. */
  habit_words: Record<string, string>;
  /** Merge the built-in habit table under `habit_words` (default true). */
  use_default_habits: boolean;
  /** Enable the homophone-pun helper (tool + CLI). */
  puns_enabled: boolean;
}

export interface HumanizerConfigInput extends Partial<Omit<HumanizerConfig, 'habit_words'>> {
  habit_words?: Record<string, string>;
}

function loadDefaultHabits(): Record<string, string> {
  try {
    const raw = readFileSync(new URL('../data/habits.json', import.meta.url), 'utf8');
    return JSON.parse(raw) as Record<string, string>;
  } catch {
    return {};
  }
}

export function defaultConfig(): HumanizerConfig {
  return {
    enabled: true,
    seed: 42,
    error_rate_per_100_chars: 1.2,
    nasal_confusion_prob: 0.14,
    flat_retroflex_prob: 0.08,
    fuzzy_sound_prob: 0.05,
    habit_word_prob: 0.1,
    candidate_click_prob: 0.22,
    hand_slip_prob: 0.08,
    homophone_prob: 0.18,
    punctuation_prob: 0.05,
    self_correction_prob: 0.15,
    lookahead_chars: 6,
    lookahead_words: 2,
    click_tau: 1.2,
    first_candidate_weight: 1.25,
    habit_boost: 4,
    whitelist_patterns: [...DEFAULT_WHITELIST_PATTERNS],
    protected_words: [],
    habit_words: loadDefaultHabits(),
    use_default_habits: true,
    puns_enabled: true,
  };
}

function clampProb(name: string, value: unknown, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  if (value < 0 || value > 1) {
    throw new Error(`config.${name} must be within [0, 1], got ${value}`);
  }
  return value;
}

/** Merge user input over defaults and validate numeric ranges. */
export function resolveConfig(input: HumanizerConfigInput = {}): HumanizerConfig {
  const base = defaultConfig();
  const merged: HumanizerConfig = { ...base, ...input } as HumanizerConfig;

  // Habit words are merged so a deployment can add habits without losing defaults.
  const baseHabits = input.use_default_habits === false ? {} : base.habit_words;
  merged.habit_words = { ...baseHabits, ...(input.habit_words ?? {}) };
  merged.use_default_habits = input.use_default_habits !== false;
  if (!Array.isArray(input.whitelist_patterns)) merged.whitelist_patterns = base.whitelist_patterns;
  if (!Array.isArray(input.protected_words)) merged.protected_words = base.protected_words;

  if (typeof merged.seed !== 'number' || !Number.isFinite(merged.seed)) {
    throw new Error('config.seed must be a finite number');
  }
  merged.seed = Math.trunc(merged.seed);

  if (
    typeof merged.error_rate_per_100_chars !== 'number' ||
    !Number.isFinite(merged.error_rate_per_100_chars) ||
    merged.error_rate_per_100_chars < 0
  ) {
    throw new Error('config.error_rate_per_100_chars must be a non-negative number');
  }

  for (const key of [
    'nasal_confusion_prob',
    'flat_retroflex_prob',
    'fuzzy_sound_prob',
    'habit_word_prob',
    'candidate_click_prob',
    'hand_slip_prob',
    'homophone_prob',
    'punctuation_prob',
    'self_correction_prob',
  ] as const) {
    merged[key] = clampProb(key, merged[key], base[key]);
  }

  if (typeof merged.lookahead_chars !== 'number' || !Number.isFinite(merged.lookahead_chars)) {
    merged.lookahead_chars = base.lookahead_chars;
  }
  merged.lookahead_chars = Math.max(2, Math.trunc(merged.lookahead_chars));
  if (typeof merged.lookahead_words !== 'number' || !Number.isFinite(merged.lookahead_words)) {
    merged.lookahead_words = base.lookahead_words;
  }
  merged.lookahead_words = Math.max(1, Math.trunc(merged.lookahead_words));

  if (typeof merged.click_tau !== 'number' || !(merged.click_tau > 0)) merged.click_tau = base.click_tau;
  if (typeof merged.first_candidate_weight !== 'number' || !(merged.first_candidate_weight > 0)) {
    merged.first_candidate_weight = base.first_candidate_weight;
  }
  if (typeof merged.habit_boost !== 'number' || !(merged.habit_boost > 0)) merged.habit_boost = base.habit_boost;

  merged.enabled = merged.enabled !== false;
  merged.puns_enabled = merged.puns_enabled !== false;
  merged.whitelist_patterns = merged.whitelist_patterns.filter((p) => typeof p === 'string' && p.length > 0);
  merged.protected_words = merged.protected_words.filter((w) => typeof w === 'string' && w.length > 0);
  return merged;
}

/** Load a JSON config file and resolve it over defaults. */
export function loadConfigFile(path: string): HumanizerConfig {
  const raw = readFileSync(path, 'utf8');
  return resolveConfig(JSON.parse(raw) as HumanizerConfigInput);
}

/** Safe regex compilation for user-provided whitelist patterns. */
export function compileWhitelist(patterns: string[]): RegExp[] {
  const out: RegExp[] = [];
  for (const p of patterns) {
    try {
      out.push(new RegExp(`(?:${p})`, 'uy'));
    } catch {
      // Skip invalid user patterns instead of crashing the stream.
    }
  }
  return out;
}
