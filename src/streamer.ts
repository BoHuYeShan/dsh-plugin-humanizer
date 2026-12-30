import { compileWhitelist, type HumanizerConfig } from './config.js';
import { IDIOM_DATA } from './generated/data.js';
import { getLexicon } from './ime.js';
import { ErrorManifest } from './manifest.js';
import { ErrorPlanner } from './planner.js';
import { hashString } from './rng.js';

const CJK = /[\u3400-\u9fff]/;
const PUNCT = new Set(['，', '。', '、', '；', '：', '？', '！', '（', '）', '“', '”', '‘', '’']);

/**
 * TypoStreamer: incremental, append-only surface generator with bounded lookahead.
 *
 * - `feed(chunk)` returns the transformed text delta that is safe to emit now.
 * - `flush()` returns the remaining delta at end of stream.
 * - Nothing already emitted is ever retracted; a planned slip can still be
 *   suppressed by the lookahead (`self_correction_prob`) before it is emitted.
 *
 * Whitelisted atoms (code fences, inline code, URLs, ASCII words, digits and
 * user patterns / protected words) are copied through untouched.
 */
export class TypoStreamer {
  readonly manifest = new ErrorManifest();
  private readonly cfg: HumanizerConfig;
  private readonly planner: ErrorPlanner;
  private readonly whitelist: RegExp[];
  private readonly protectedWords: string[];
  private readonly lexicon: Map<string, unknown>;
  private readonly idioms: string[];
  private readonly holdback: number;

  private pending = '';
  private unitIndex = 0;
  private lineStart = true;
  private output = '';
  private flushed = false;

  constructor(config: HumanizerConfig, seedKey = '') {
    // A per-request seed key makes the same seed deterministic per session/request
    // while allowing different replies to vary.
    const effectiveSeed = seedKey ? hashString(`${config.seed}|${seedKey}`) >>> 0 : config.seed >>> 0;
    this.cfg = effectiveSeed === config.seed ? config : { ...config, seed: effectiveSeed };
    this.planner = new ErrorPlanner(this.cfg);
    this.whitelist = compileWhitelist(this.cfg.whitelist_patterns);
    this.protectedWords = [...this.cfg.protected_words].sort((a, b) => b.length - a.length);
    this.lexicon = getLexicon();
    this.idioms = Object.keys(IDIOM_DATA).sort((a, b) => b.length - a.length);
    this.holdback = Math.max(4, this.cfg.lookahead_chars);
  }

  /** All text emitted so far. */
  get text(): string {
    return this.output;
  }

  feed(chunk: string): string {
    if (this.flushed) throw new Error('TypoStreamer already flushed');
    if (!chunk) return '';
    this.pending += chunk;
    return this.process(false);
  }

  flush(): string {
    if (this.flushed) return '';
    this.flushed = true;
    return this.process(true);
  }

  private emit(text: string): void {
    if (!text) return;
    this.output += text;
    const last = text[text.length - 1];
    this.lineStart = last === '\n';
  }

  private matchesWhitelistAt(pos: number, flushing: boolean): { text: string; wait: boolean } | null {
    // Literal protected words first (names, places, jargon).
    for (const word of this.protectedWords) {
      if (word && this.pending.startsWith(word, pos)) return { text: word, wait: false };
    }
    for (const re of this.whitelist) {
      re.lastIndex = pos;
      const m = re.exec(this.pending);
      if (!m || !m[0]) continue;
      const end = pos + m[0].length;
      if (end >= this.pending.length && !flushing) return { text: m[0], wait: true };
      return { text: m[0], wait: false };
    }
    return null;
  }

  /** Complete idiom starting at pos, or ''. */
  private matchIdiom(pos: number): string {
    for (const idiom of this.idioms) {
      if (this.pending.startsWith(idiom, pos)) return idiom;
    }
    return '';
  }

  /** True when the pending tail at pos is a proper prefix of some idiom (wait for more text). */
  private isIdiomPrefixAt(pos: number): boolean {
    const rest = this.pending.slice(pos);
    if (!rest) return false;
    return this.idioms.some((idiom) => idiom.length > rest.length && idiom.startsWith(rest));
  }

  /** Longest lexicon word (len 2..4) starting at pos, or ''. */
  private matchWord(pos: number): string {
    const maxLen = Math.min(4, this.pending.length - pos);
    for (let len = maxLen; len >= 2; len--) {
      const slice = this.pending.slice(pos, pos + len);
      if (!Array.from(slice).every((c) => CJK.test(c))) continue;
      if (this.lexicon.has(slice)) return slice;
    }
    return '';
  }

  private process(flushing: boolean): string {
    let delta = '';
    let pos = 0;
    const append = (text: string): void => {
      delta += text;
      this.emit(text);
    };
    const consume = (count: number): void => {
      pos += count;
    };

    while (pos < this.pending.length) {
      const rest = this.pending.slice(pos);
      const ch = rest[0];

      // 1. Fenced code block: line-start ``` or ~~~ ... closing marker, copied verbatim.
      if (this.lineStart && (rest.startsWith('```') || rest.startsWith('~~~'))) {
        const marker = rest.slice(0, 3);
        const close = rest.indexOf(marker, 3);
        if (close === -1) {
          if (!flushing) break; // wait for the closing fence
          append(rest);
          consume(rest.length);
          break;
        }
        const block = rest.slice(0, close + 3);
        append(block);
        consume(block.length);
        continue;
      }

      // 2. Inline code span: `...` copied verbatim.
      if (ch === '`') {
        const close = rest.indexOf('`', 1);
        if (close === -1) {
          if (!flushing) break;
          append(rest);
          consume(rest.length);
          break;
        }
        const span = rest.slice(0, close + 1);
        append(span);
        consume(span.length);
        continue;
      }

      // 3. Whitelist atoms: URLs, ASCII words, numbers, custom patterns, protected words.
      const wl = this.matchesWhitelistAt(pos, flushing);
      if (wl) {
        if (wl.wait) break;
        append(wl.text);
        consume(wl.text.length);
        continue;
      }

      // 4. Chinese text: bounded lookahead, then idiom/word/character planning.
      if (CJK.test(ch)) {
        if (!flushing && this.pending.length - pos <= this.holdback) break;
        const idiom = this.matchIdiom(pos);
        if (idiom) {
          const plan = this.planner.planIdiom(idiom, this.unitIndex);
          this.unitIndex++;
          if (plan) {
            this.manifest.add(plan);
            append(plan.surface);
          } else {
            append(idiom);
          }
          consume(idiom.length);
          continue;
        }
        if (!flushing && this.isIdiomPrefixAt(pos)) break;
        const word = this.matchWord(pos);
        const unit = word || ch;
        const plan = this.planner.planText(unit, this.unitIndex, { isWord: word.length > 1 });
        this.unitIndex++;
        if (plan) {
          this.manifest.add(plan);
          append(plan.surface);
        } else {
          append(unit);
        }
        consume(unit.length);
        continue;
      }

      // 5. Full-width punctuation: occasional half-width / wrong-mark slip.
      if (PUNCT.has(ch)) {
        const plan = this.planner.planPunctuation(ch, this.unitIndex);
        this.unitIndex++;
        if (plan) {
          this.manifest.add(plan);
          append(plan.surface);
        } else {
          append(ch);
        }
        consume(1);
        continue;
      }

      // 6. Everything else (whitespace, newlines, emoji, other script): verbatim.
      append(ch);
      consume(1);
    }

    if (pos > 0) this.pending = this.pending.slice(pos);
    return delta;
  }
}

/**
 * Convenience one-shot API: humanize a complete string.
 * `seedKey` scopes the deterministic seed to one message/session (same as TypoStreamer).
 */
export function humanizeText(
  text: string,
  config: HumanizerConfig,
  seedKey = '',
): { surface: string; errors: ReturnType<ErrorManifest['toArray']> } {
  const streamer = new TypoStreamer(config, seedKey);
  let surface = streamer.feed(text);
  surface += streamer.flush();
  return { surface, errors: streamer.manifest.toArray() };
}

/**
 * Display-layer one-shot transform used by the browser plugin: returns the
 * surface text plus the manifest, without ever mutating the source text.
 */
export function humanizeForDisplay(
  text: string,
  config: HumanizerConfig,
  seedKey = '',
): { surface: string; original: string; errors: ReturnType<ErrorManifest['toArray']> } {
  // Native mode: the model already writes the slips; never transform twice.
  if (config.mode === 'native') return { surface: text, original: text, errors: [] };
  const out = humanizeText(text, config, seedKey);
  return { surface: out.surface, original: text, errors: out.errors };
}
