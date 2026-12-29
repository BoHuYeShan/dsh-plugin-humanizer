import { weightedIndex } from './rng.js';

// ---------------------------------------------------------------------------
// QWERTY neighbour map (pinyin is typed on a Latin keyboard)
// ---------------------------------------------------------------------------

const KEY_ROWS: Array<{ keys: string; offset: number }> = [
  { keys: 'qwertyuiop', offset: 0 },
  { keys: 'asdfghjkl', offset: 0.25 },
  { keys: 'zxcvbnm', offset: 0.75 },
];

let adjacency: Map<string, string[]> | null = null;

function buildAdjacency(): Map<string, string[]> {
  if (adjacency) return adjacency;
  const positions = new Map<string, { row: number; col: number }>();
  KEY_ROWS.forEach((row, r) => {
    for (let c = 0; c < row.keys.length; c++) positions.set(row.keys[c], { row: r, col: c + row.offset });
  });
  const map = new Map<string, string[]>();
  for (const [ch, pos] of positions) {
    const neighbors: string[] = [];
    for (const [other, p] of positions) {
      if (other === ch) continue;
      if (p.row === pos.row && Math.abs(p.col - pos.col) === 1) neighbors.push(other);
      else if (Math.abs(p.row - pos.row) === 1 && Math.abs(p.col - pos.col) <= 0.6) neighbors.push(other);
    }
    neighbors.sort();
    map.set(ch, neighbors);
  }
  adjacency = map;
  return map;
}

export function neighborKeys(ch: string): string[] {
  return buildAdjacency().get(ch.toLowerCase()) ?? [];
}

export type KeySlipKind = 'adjacent' | 'repeat' | 'missing' | 'swap';

export interface KeySlipVariant {
  kind: KeySlipKind;
  key: string;
}

/** All single-key typing slips for a pinyin string (no spaces). */
export function allKeySlipVariants(pyKey: string): KeySlipVariant[] {
  const out: KeySlipVariant[] = [];
  if (!pyKey) return out;
  const chars = Array.from(pyKey);
  for (let i = 0; i < chars.length; i++) {
    for (const n of neighborKeys(chars[i])) {
      const next = [...chars];
      next[i] = n;
      out.push({ kind: 'adjacent', key: next.join('') });
    }
  }
  for (let i = 0; i < chars.length; i++) {
    const next = [...chars.slice(0, i + 1), chars[i], ...chars.slice(i + 1)];
    out.push({ kind: 'repeat', key: next.join('') });
  }
  if (chars.length > 1) {
    for (let i = 0; i < chars.length; i++) {
      const next = [...chars.slice(0, i), ...chars.slice(i + 1)];
      out.push({ kind: 'missing', key: next.join('') });
    }
  }
  for (let i = 0; i < chars.length - 1; i++) {
    if (chars[i] === chars[i + 1]) continue;
    const next = [...chars];
    [next[i], next[i + 1]] = [next[i + 1], next[i]];
    out.push({ kind: 'swap', key: next.join('') });
  }
  return out;
}

const KINDS: KeySlipKind[] = ['adjacent', 'repeat', 'missing', 'swap'];

/** Deterministically sample one slip variant of a pinyin string. */
export function sampleKeySlip(pyKey: string, rng: () => number): KeySlipVariant | null {
  const start = Math.floor(rng() * KINDS.length);
  for (let step = 0; step < KINDS.length; step++) {
    const kind = KINDS[(start + step) % KINDS.length];
    const variants = allKeySlipVariants(pyKey).filter((v) => v.kind === kind);
    if (variants.length === 0) continue;
    return variants[Math.floor(rng() * variants.length)];
  }
  return null;
}

// ---------------------------------------------------------------------------
// Punctuation / CJK-English switch slips
// ---------------------------------------------------------------------------

export interface PunctSlip {
  surface: string;
  ascii: boolean;
}

const PUNCT_SLIPS: Record<string, string[]> = {
  '，': ['。', ',', '、'],
  '。': ['.', '，'],
  '、': [',', '，'],
  '；': [';', '，'],
  '：': [':', '；'],
  '？': ['?', '！'],
  '！': ['!', '？'],
  '（': ['('],
  '）': [')'],
  '“': ['"'],
  '”': ['"'],
  '‘': ["'"],
  '’': ["'"],
};

export function punctuationSlip(ch: string, rng: () => number): PunctSlip | null {
  const alts = PUNCT_SLIPS[ch];
  if (!alts || alts.length === 0) return null;
  const surface = alts[Math.floor(rng() * alts.length)];
  return { surface, ascii: /^[\x00-\x7F]+$/.test(surface) };
}

// ---------------------------------------------------------------------------
// Traditional confusion pairs
// ---------------------------------------------------------------------------

/** Shape-similar characters (形近字). */
export const SHAPE_PAIRS: Record<string, string[]> = {
  己: ['已'],
  已: ['己'],
  未: ['末'],
  末: ['未'],
  人: ['入'],
  入: ['人'],
  日: ['曰'],
  曰: ['日'],
  拔: ['拨'],
  拨: ['拔'],
  析: ['折'],
  折: ['析'],
  辨: ['辩'],
  辩: ['辨'],
  候: ['侯'],
  侯: ['候'],
  茶: ['荼'],
  荼: ['茶'],
  徒: ['徙'],
  徙: ['徒'],
  崇: ['祟'],
  祟: ['崇'],
  灸: ['炙'],
  炙: ['灸'],
  赢: ['羸'],
  羸: ['赢'],
  戌: ['戍'],
  戍: ['戌'],
};

export interface SpecialConfusion {
  surface: string;
  /** Manifest type token, e.g. grammar_de / zai_zai / ji_yi / wei_mo. */
  type: string;
  reason: string;
}

/** 的/得/地、在/再 and the shape pairs with dedicated teaching labels. */
export function specialConfusion(ch: string, rng: () => number): SpecialConfusion | null {
  const deGroup = ['的', '得', '地'];
  if (deGroup.includes(ch)) {
    const alts = deGroup.filter((c) => c !== ch);
    return {
      surface: alts[Math.floor(rng() * alts.length)],
      type: 'grammar_de',
      reason: '的/得/地混用',
    };
  }
  if (ch === '在' || ch === '再') {
    return { surface: ch === '在' ? '再' : '在', type: 'zai_zai', reason: '在/再同音混用' };
  }
  if (ch === '己' || ch === '已') {
    return { surface: ch === '己' ? '已' : '己', type: 'ji_yi', reason: '己/已形近混淆' };
  }
  if (ch === '未' || ch === '末') {
    return { surface: ch === '未' ? '末' : '未', type: 'wei_mo', reason: '未/末形近混淆' };
  }
  const shape = SHAPE_PAIRS[ch];
  if (shape && shape.length > 0) {
    return {
      surface: shape[Math.floor(rng() * shape.length)],
      type: 'shape_similar',
      reason: '形近字混淆',
    };
  }
  return null;
}

/** Pick a weighted strategy index; kept here to avoid circular imports. */
export function pickWeighted(weights: number[], rng: () => number): number {
  return weightedIndex(weights, rng);
}
