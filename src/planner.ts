import type { HumanizerConfig } from './config.js';
import { IDIOM_DATA } from './generated/data.js';
import {
  candidatesForPinyinKey,
  classifyPinyinDiff,
  clickCandidate,
  confusionVariants,
  lookupEntry,
  pinyinKeyOf,
  pinyinOf,
  theoreticalRankOf,
  type Candidate,
  type ConfusionKind,
  type LexEntry,
} from './ime.js';
import { sampleKeySlip, specialConfusion, punctuationSlip } from './handslip.js';
import type { ErrorEntry } from './manifest.js';
import { deriveRng, weightedIndex } from './rng.js';

export const TYPE_LABELS: Record<string, string> = {
  nasal: '前后鼻音混淆',
  flat_retroflex: '平翘舌混淆',
  fuzzy: '模糊音混淆',
  habit: '习惯字偏置',
  preference: '概率替换偏好',
  candidate_click: '候选误点',
  click_order: '候选点击顺序误选',
  homophone: '同音字误用',
  grammar_de: '的/得/地混用',
  zai_zai: '在/再同音混用',
  ji_yi: '己/已形近混淆',
  wei_mo: '未/末形近混淆',
  shape_similar: '形近字混淆',
  hand_slip_adjacent: '邻键误触',
  hand_slip_repeat: '重复按键',
  hand_slip_missing: '漏键',
  hand_slip_swap: '相邻字符交换',
  cn_en_switch: '中英文切换错误',
  punctuation: '标点全半角/中英文切换错误',
  idiom: '成语语境误用',
};

export function reasonFor(types: string[]): string {
  const labels: string[] = [];
  for (const t of types) {
    const label = TYPE_LABELS[t];
    if (label && !labels.includes(label)) labels.push(label);
  }
  return labels.join('+');
}

function confidenceFor(types: string[]): number {
  return Math.min(0.97, Math.round((0.6 + 0.09 * types.length) * 100) / 100);
}

type Strategy =
  | 'habit'
  | 'nasal'
  | 'flat_retroflex'
  | 'fuzzy'
  | 'candidate_click'
  | 'hand_slip'
  | 'homophone'
  | 'punctuation';

const CONFUSION_STRATEGIES: ConfusionKind[] = ['nasal', 'flat_retroflex', 'fuzzy'];

export interface PlanUnitOptions {
  /** True for a multi-character lexicon word; false for a single character. */
  isWord: boolean;
}

/**
 * ErrorPlanner: given one unit (word / character / punctuation), deterministically
 * decide whether an error happens and which explainable strategy produces it.
 *
 * All randomness comes from RNGs derived from (seed, unit index, purpose), so the
 * plan for a unit never depends on stream chunk boundaries.
 */
export class ErrorPlanner {
  constructor(private readonly cfg: HumanizerConfig) {}

  private rng(unitIndex: number, purpose: string): () => number {
    return deriveRng(this.cfg.seed, 'u', unitIndex, purpose);
  }

  private classCandidates(cands: Candidate[], isWord: boolean): Candidate[] {
    return cands.filter((c) => (isWord ? c.word.length > 1 : c.word.length === 1));
  }

  private eligibleCandidates(pyKey: string, isWord: boolean): Candidate[] {
    return this.classCandidates(candidatesForPinyinKey(pyKey), isWord);
  }

  private finish(
    types: string[],
    target: string,
    surface: string,
    pinyin: string,
    theoreticalRank: number,
    clickRank: number,
  ): ErrorEntry {
    return {
      target,
      surface,
      types,
      pinyin,
      theoretical_rank: theoreticalRank,
      click_rank: clickRank,
      reason: reasonFor(types),
      confidence: confidenceFor(types),
    };
  }

  /** Plan an error for one punctuation character, or null. */
  planPunctuation(ch: string, unitIndex: number): ErrorEntry | null {
    const p = 1 - Math.pow(1 - this.cfg.error_rate_per_100_chars / 100, 1);
    if (this.rng(unitIndex, 'site')() >= p) return null;
    if (this.rng(unitIndex, 'selfcorrect')() < this.cfg.self_correction_prob) return null;
    if (this.cfg.punctuation_prob <= 0 || this.rng(unitIndex, 'punctgate')() >= this.cfg.punctuation_prob) {
      return null;
    }
    const slip = punctuationSlip(ch, this.rng(unitIndex, 'punct'));
    if (!slip) return null;
    const types = ['punctuation', ...(slip.ascii ? ['cn_en_switch'] : [])];
    return this.finish(types, ch, slip.surface, `${ch}->${slip.surface}`, 0, 0);
  }

  /**
   * Plan a context-triggered typo for a complete idiom. The streamer only calls
   * this when the entire idiom is present, so partial fragments never trigger it.
   */
  planIdiom(text: string, unitIndex: number): ErrorEntry | null {
    const variants = IDIOM_DATA[text];
    if (!variants || variants.length === 0) return null;
    const len = Array.from(text).length;
    const pSite = 1 - Math.pow(1 - this.cfg.error_rate_per_100_chars / 100, len);
    if (this.rng(unitIndex, 'site')() >= pSite) return null;
    if (this.rng(unitIndex, 'selfcorrect')() < this.cfg.self_correction_prob) return null;
    if (this.cfg.idiom_typo_prob <= 0 || this.rng(unitIndex, 'idiomgate')() >= this.cfg.idiom_typo_prob) {
      return null;
    }
    const rng = this.rng(unitIndex, 'idiom');
    const surface = variants[Math.min(variants.length - 1, Math.floor(rng() * variants.length))];
    if (!surface || surface === text) return null;
    const targetPy = pinyinOf(text);
    const surfPy = pinyinOf(surface);
    const targetKey = targetPy.join('');
    const surfKey = surfPy.join('');
    const own = candidatesForPinyinKey(targetKey);
    const theoreticalRank = own.find((c) => c.word === text)?.rank ?? 0;
    const clickRank =
      own.find((c) => c.word === surface)?.rank ??
      candidatesForPinyinKey(surfKey).find((c) => c.word === surface)?.rank ??
      0;
    const types = ['idiom'];
    const diff = classifyPinyinDiff(targetPy, surfPy);
    if (diff) types.push(diff);
    else if (targetKey === surfKey) types.push('homophone');
    return this.finish(types, text, surface, `${targetKey}->${surfKey}`, theoreticalRank, clickRank);
  }

  /** Plan an error for a character or lexicon word, or null. */
  planText(text: string, unitIndex: number, opts: PlanUnitOptions): ErrorEntry | null {
    const entry: LexEntry | undefined = lookupEntry(text);
    const targetPy = entry?.py ?? pinyinOf(text);
    if (targetPy.length === 0) return null;
    const targetKey = targetPy.join('');
    const len = Array.from(text).length;
    const pSite = 1 - Math.pow(1 - this.cfg.error_rate_per_100_chars / 100, len);
    if (this.rng(unitIndex, 'site')() >= pSite) return null;
    // Lookahead lets a careful typist catch the slip before it is emitted.
    if (this.rng(unitIndex, 'selfcorrect')() < this.cfg.self_correction_prob) return null;

    const own = this.eligibleCandidates(targetKey, opts.isWord);
    const theoreticalRank = own.find((c) => c.word === text)?.rank ?? theoreticalRankOf(text, !opts.isWord);

    // Configured probabilistic replacement preferences win over the generic strategies.
    const preferred = this.planPreference(text, targetPy, targetKey, theoreticalRank, opts, unitIndex);
    if (preferred) return preferred;

    const habit = this.cfg.habit_words[text];
    const habitEntry = habit ? lookupEntry(habit) : undefined;
    const habitPy = habitEntry?.py ?? (habit ? pinyinOf(habit) : undefined);
    const habitKey = habitPy?.join('');

    const weights: Array<{ strategy: Strategy; weight: number }> = [];
    const push = (strategy: Strategy, weight: number): void => {
      if (weight > 0) weights.push({ strategy, weight });
    };
    if (habit) push('habit', this.cfg.habit_word_prob);
    for (const kind of CONFUSION_STRATEGIES) {
      const w =
        kind === 'nasal'
          ? this.cfg.nasal_confusion_prob
          : kind === 'flat_retroflex'
            ? this.cfg.flat_retroflex_prob
            : this.cfg.fuzzy_sound_prob;
      if (
        confusionVariants(targetPy).some(
          (v) => v.kind === kind && this.eligibleCandidates(v.key, opts.isWord).length > 0,
        )
      ) {
        push(kind, w);
      }
    }
    if (own.filter((c) => c.word !== text).length > 0) {
      push('candidate_click', this.cfg.candidate_click_prob);
    }
    push('hand_slip', this.cfg.hand_slip_prob);
    if (own.filter((c) => c.word !== text).length > 0 || this.hasCharAlt(text, opts.isWord)) {
      push('homophone', this.cfg.homophone_prob);
    }
    if (weights.length === 0) return null;

    const pickRng = this.rng(unitIndex, 'strategy');
    const start = weightedIndex(
      weights.map((w) => w.weight),
      pickRng,
    );
    // Try the chosen strategy first, then the others in order as fallbacks.
    for (let step = 0; step < weights.length; step++) {
      const idx = (start + step) % weights.length;
      const strategy = weights[idx].strategy;
      const plan = this.runStrategy(strategy, {
        text,
        targetPy,
        targetKey,
        opts,
        unitIndex,
        own,
        theoreticalRank,
        habit,
        habitPy,
        habitKey,
      });
      if (plan) return plan;
    }
    return null;
  }

  /**
   * Sample a configured replacement preference for this target. Each preference
   * contributes its `prob` as probability mass at an error site; a total below 1
   * leaves the remainder to the normal strategies.
   */
  private planPreference(
    text: string,
    targetPy: string[],
    targetKey: string,
    theoreticalRank: number,
    opts: PlanUnitOptions,
    unitIndex: number,
  ): ErrorEntry | null {
    const prefs = this.cfg.replacement_preferences.filter((p) => p.target === text);
    if (prefs.length === 0) return null;
    const total = Math.min(1, prefs.reduce((sum, p) => sum + p.prob, 0));
    if (total <= 0) return null;
    const rng = this.rng(unitIndex, 'preference');
    if (rng() >= total) return null;
    const roll = rng() * total;
    let acc = 0;
    let picked = prefs[prefs.length - 1];
    for (const p of prefs) {
      acc += p.prob;
      if (roll < acc) {
        picked = p;
        break;
      }
    }
    const surfPy = pinyinOf(picked.surface);
    const surfKey = surfPy.join('');
    if (!surfKey) return null;
    const clickRank =
      candidatesForPinyinKey(surfKey).find((c) => c.word === picked.surface && (opts.isWord ? c.word.length > 1 : c.word.length === 1))?.rank ?? 0;
    const types: string[] = picked.types && picked.types.length > 0 ? [...picked.types] : ['preference'];
    if (!picked.types || picked.types.length === 0) {
      const diff = classifyPinyinDiff(targetPy, surfPy);
      if (diff) types.push(diff);
    }
    return this.finish(types, text, picked.surface, `${targetKey}->${surfKey}`, theoreticalRank, clickRank);
  }

  private hasCharAlt(text: string, isWord: boolean): boolean {
    for (const ch of Array.from(text)) {
      if (specialConfusion(ch, () => 0.5)) return true;
      const py = pinyinOf(ch).join('');
      if (py && this.charAlternatives(ch, py, () => 0.5).length > 0) return true;
    }
    return isWord ? false : true; // single chars always have candidates in the built-in lexicon
  }

  private charAlternatives(ch: string, pyKey: string, rng: () => number): string[] {
    const cands = candidatesForPinyinKey(pyKey).filter((c) => c.word.length === 1 && c.word !== ch);
    if (cands.length === 0) return [];
    // Keep the nearest candidates (high frequency); choose one with the RNG.
    const pool = cands.slice(0, Math.min(5, cands.length));
    return [pool[Math.floor(rng() * pool.length)].word];
  }

  private runStrategy(
    strategy: Strategy,
    ctx: {
      text: string;
      targetPy: string[];
      targetKey: string;
      opts: PlanUnitOptions;
      unitIndex: number;
      own: Candidate[];
      theoreticalRank: number;
      habit?: string;
      habitPy?: string[];
      habitKey?: string;
    },
  ): ErrorEntry | null {
    const { text, targetPy, targetKey, opts, unitIndex, own, theoreticalRank } = ctx;

    if (strategy === 'habit') {
      if (!ctx.habit) return null;
      const surface = ctx.habit;
      const surfPy = ctx.habitPy ?? pinyinOf(surface);
      const surfKey = ctx.habitKey ?? surfPy.join('');
      const cands = this.eligibleCandidates(surfKey, opts.isWord);
      const clickRank = cands.find((c) => c.word === surface)?.rank ?? 0;
      const types = ['habit'];
      let diff: string | null = classifyPinyinDiff(targetPy, surfPy);
      // 的/得/地 are polyphonic; label a habit between them as the grammar confusion.
      if (diff === 'homophone' && ['的', '得', '地'].includes(surface) && ['的', '得', '地'].includes(text)) {
        diff = 'grammar_de';
      }
      if (diff) types.push(diff);
      if (clickRank > 0) types.push('candidate_click');
      return this.finish(types, text, surface, `${targetKey}->${surfKey}`, theoreticalRank, clickRank);
    }

    if (strategy === 'nasal' || strategy === 'flat_retroflex' || strategy === 'fuzzy') {
      const variants = confusionVariants(targetPy).filter(
        (v) => v.kind === strategy && this.eligibleCandidates(v.key, opts.isWord).length > 0,
      );
      if (variants.length === 0) return null;
      const rng = this.rng(unitIndex, strategy);
      const variant = variants[Math.floor(rng() * variants.length)];
      return this.clickFromPinyin(variant.key, variant.kind, ctx, rng);
    }

    if (strategy === 'candidate_click') {
      const eligible = own.filter((c) => c.word !== text);
      if (eligible.length === 0) return null;
      const rng = this.rng(unitIndex, 'candidate_click');
      const click = clickCandidate(own, {
        anchorRank: theoreticalRank || 1,
        habitWord: ctx.habit,
        excludeWord: text,
        tau: this.cfg.click_tau,
        firstCandidateWeight: this.cfg.first_candidate_weight,
        habitBoost: this.cfg.habit_boost,
        rng,
      });
      if (!click) return null;
      const types = ['candidate_click'];
      if (click.candidate.rank !== theoreticalRank) types.push('click_order');
      return this.finish(types, text, click.candidate.word, `${targetKey}->${click.candidate.pyKey}`, theoreticalRank, click.candidate.rank);
    }

    if (strategy === 'hand_slip') {
      const rng = this.rng(unitIndex, 'hand_slip');
      const slip = sampleKeySlip(targetKey, rng);
      if (!slip || slip.key === targetKey) return null;
      const cands = this.eligibleCandidates(slip.key, opts.isWord);
      const base = `hand_slip_${slip.kind}`;
      if (cands.length > 0) {
        const click = clickCandidate(cands, {
          anchorRank: 1,
          habitWord: ctx.habit,
          tau: this.cfg.click_tau,
          firstCandidateWeight: this.cfg.first_candidate_weight,
          habitBoost: this.cfg.habit_boost,
          rng,
        });
        if (!click) return null;
        return this.finish([base, 'candidate_click'], text, click.candidate.word, `${targetKey}->${slip.key}`, theoreticalRank, click.candidate.rank);
      }
      // No candidate for the slipped pinyin: it is left as raw letters (IME still in English mode).
      return this.finish([base, 'cn_en_switch'], text, slip.key, `${targetKey}->${slip.key}`, theoreticalRank, 0);
    }

    if (strategy === 'homophone') {
      const rng = this.rng(unitIndex, 'homophone');
      // Dedicated teaching pairs (的/得/地, 在/再, 己/已, 未/末, shape-similar) come first.
      const special = this.charLevelSpecial(text, targetKey, theoreticalRank, rng);
      if (special) return special;
      const others = own.filter((c) => c.word !== text);
      if (others.length > 0) {
        // Same-pinyin word misuse (e.g. 重要 -> 中药).
        const pool = others.slice(0, Math.min(4, others.length));
        const picked = pool[Math.floor(rng() * pool.length)];
        return this.finish(['homophone'], text, picked.word, `${targetKey}->${picked.pyKey}`, theoreticalRank, picked.rank);
      }
      return this.charLevelHomophone(text, targetKey, theoreticalRank, rng);
    }

    return null;
  }

  private clickFromPinyin(
    pyKey: string,
    kind: ConfusionKind,
    ctx: {
      text: string;
      opts: PlanUnitOptions;
      theoreticalRank: number;
      habit?: string;
    },
    rng: () => number,
  ): ErrorEntry | null {
    const cands = this.eligibleCandidates(pyKey, ctx.opts.isWord);
    if (cands.length === 0) return null;
    const habitCand = ctx.habit ? cands.find((c) => c.word === ctx.habit) : undefined;
    const click = clickCandidate(cands, {
      anchorRank: habitCand?.rank ?? 1,
      habitWord: ctx.habit,
      excludeWord: ctx.text,
      tau: this.cfg.click_tau,
      firstCandidateWeight: this.cfg.first_candidate_weight,
      habitBoost: this.cfg.habit_boost,
      rng,
    });
    if (!click) return null;
    const types: string[] = [kind, 'candidate_click'];
    if (!habitCand && click.candidate.rank !== ctx.theoreticalRank) types.push('click_order');
    return this.finish(
      types,
      ctx.text,
      click.candidate.word,
      `${pinyinKeyOf(ctx.text)}->${pyKey}`,
      ctx.theoreticalRank,
      click.candidate.rank,
    );
  }

  private charLevelSpecial(
    text: string,
    targetKey: string,
    theoreticalRank: number,
    rng: () => number,
  ): ErrorEntry | null {
    const chars = Array.from(text);
    const order = chars.map((_, i) => i).sort((a, b) => (chars[a] < chars[b] ? -1 : 1));
    for (const i of order) {
      const special = specialConfusion(chars[i], rng);
      if (special) {
        const surfaceChars = [...chars];
        surfaceChars[i] = special.surface;
        const surface = surfaceChars.join('');
        const surfPy = pinyinOf(surface);
        const surfKey = surfPy.length > 0 ? surfPy.join('') : `${targetKey}${special.surface}`;
        const clickRank = candidatesForPinyinKey(surfKey).find((c) => c.word === special.surface)?.rank ?? 0;
        return this.finish([special.type], text, surface, `${targetKey}->${surfKey}`, theoreticalRank, clickRank);
      }
    }
    return null;
  }

  private charLevelHomophone(
    text: string,
    targetKey: string,
    theoreticalRank: number,
    rng: () => number,
  ): ErrorEntry | null {
    const chars = Array.from(text);
    const order = chars.map((_, i) => i).sort((a, b) => (chars[a] < chars[b] ? -1 : 1));
    // Pick a homophone character at one position (special pairs are handled separately).
    for (const i of order) {
      const ch = chars[i];
      if (!/[\u4e00-\u9fff]/.test(ch)) continue;
      const pyKey = pinyinOf(ch).join('');
      if (!pyKey) continue;
      const alts = this.charAlternatives(ch, pyKey, rng);
      if (alts.length === 0) continue;
      const surfaceChars = [...chars];
      surfaceChars[i] = alts[0];
      const surface = surfaceChars.join('');
      const rank = candidatesForPinyinKey(pyKey).find((c) => c.word === alts[0])?.rank ?? 0;
      const surfKey = pinyinOf(surface).join('') || targetKey;
      return this.finish(['homophone'], text, surface, `${targetKey}->${surfKey}`, theoreticalRank, rank);
    }
    return null;
  }
}
