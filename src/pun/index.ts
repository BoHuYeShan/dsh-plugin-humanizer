import { pinyin } from 'pinyin-pro';
import {
  candidatesForPinyinKey,
  classifyPinyinDiff,
  confusionVariants,
  getLexicon,
  lookupEntry,
  pinyinOf,
} from '../ime.js';
import { TYPE_LABELS } from '../planner.js';

export type PunKind = 'homophone' | 'near_homophone';

export interface PunSuggestion {
  /** The word/character found in the text. */
  original: string;
  /** A same-sound or near-sound alternative that can carry the pun. */
  pun: string;
  /** Tone-marked pinyin of the pun, e.g. "zhōng xīng". */
  pinyin: string;
  kind: PunKind;
  /** Short explanation of the sound relation, usable as an aside/annotation. */
  explanation: string;
}

export interface PunOptions {
  /** Maximum number of suggestions returned. Default 8. */
  maxPuns?: number;
}

const CJK = /[\u3400-\u9fff]/;

function tonePinyin(text: string): string {
  const arr = pinyin(text, { toneType: 'symbol', type: 'array', v: true }) as string[];
  return arr.join(' ');
}

function explanationFor(original: string, pun: string, kind: PunKind, diff: string | null): string {
  if (kind === 'homophone') {
    return `“${original}”（${tonePinyin(original)}）与“${pun}”（${tonePinyin(pun)}）同音，可作谐音双关。`;
  }
  const label = diff && TYPE_LABELS[diff] ? TYPE_LABELS[diff] : '近音';
  return `“${original}”（${tonePinyin(original)}）与“${pun}”（${tonePinyin(pun)}）${label}，口语里常拿来玩梗。`;
}

/**
 * Find same-sound and near-sound word/character substitutes for the Chinese
 * content in `text`, with explanations. Used by the `homophone_pun` dsh tool and
 * the CLI `--puns` mode; it only reads the given text and never edits output.
 */
export function suggestPuns(text: string, options: PunOptions = {}): PunSuggestion[] {
  const maxPuns = Math.max(1, options.maxPuns ?? 8);
  const lexicon = getLexicon();
  const results: PunSuggestion[] = [];
  const seen = new Set<string>();
  const add = (s: PunSuggestion): void => {
    const key = `${s.original}->${s.pun}`;
    if (seen.has(key)) return;
    seen.add(key);
    results.push(s);
  };

  const originalUnits: Array<{ word: string; isWord: boolean }> = [];
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (!CJK.test(ch)) {
      i++;
      continue;
    }
    let matched = '';
    for (let len = Math.min(4, text.length - i); len >= 2; len--) {
      const slice = text.slice(i, i + len);
      if (Array.from(slice).every((c) => CJK.test(c)) && lexicon.has(slice)) {
        matched = slice;
        break;
      }
    }
    if (matched) {
      originalUnits.push({ word: matched, isWord: true });
      i += matched.length;
    } else {
      originalUnits.push({ word: ch, isWord: false });
      i += 1;
    }
  }

  // Pass 1: exact homophones; pass 2: near-homophones (nasal / flat-retroflex / fuzzy).
  for (const pass of ['homophone', 'near_homophone'] as const) {
    for (const unit of originalUnits) {
      if (results.length >= maxPuns) return results.slice(0, maxPuns);
      const entry = lookupEntry(unit.word);
      const py = entry?.py ?? pinyinOf(unit.word);
      if (py.length === 0) continue;
      const ownKey = py.join('');

      if (pass === 'homophone') {
        const cands = candidatesForPinyinKey(ownKey)
          .filter((c) => c.word !== unit.word && c.word.length === unit.word.length)
          .slice(0, unit.isWord ? 3 : 2);
        for (const c of cands) {
          add({
            original: unit.word,
            pun: c.word,
            pinyin: tonePinyin(c.word),
            kind: 'homophone',
            explanation: explanationFor(unit.word, c.word, 'homophone', null),
          });
        }
      } else {
        const variants = confusionVariants(py).slice(0, 6);
        for (const v of variants) {
          const cands = candidatesForPinyinKey(v.key)
            .filter((c) => c.word !== unit.word && c.word.length === unit.word.length)
            .slice(0, 1);
          for (const c of cands) {
            const diff = classifyPinyinDiff(py, c.py);
            add({
              original: unit.word,
              pun: c.word,
              pinyin: tonePinyin(c.word),
              kind: 'near_homophone',
              explanation: explanationFor(unit.word, c.word, 'near_homophone', diff),
            });
          }
          if (results.length >= maxPuns) return results.slice(0, maxPuns);
        }
      }
    }
  }
  return results.slice(0, maxPuns);
}
