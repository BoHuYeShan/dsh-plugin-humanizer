/** One explainable injected error. Field names follow the agreed manifest schema. */
export interface ErrorEntry {
  /** The correct text the model produced. */
  target: string;
  /** The surface text actually shown to the reader. */
  surface: string;
  /** Machine-readable error types, e.g. ["nasal", "habit", "candidate_click"]. */
  types: string[];
  /** target pinyin -> surface pinyin, e.g. "yinwei->yingwei". */
  pinyin: string;
  /** The intended word's 1-based rank in its own (correct-pinyin) candidate list. */
  theoretical_rank: number;
  /** The clicked candidate's 1-based rank in the list actually shown; 0 = raw keystrokes / punctuation. */
  click_rank: number;
  /** Human-readable explanation composed from the type labels. */
  reason: string;
  /** Deterministic heuristic confidence in [0, 1]. */
  confidence: number;
}

export class ErrorManifest {
  readonly entries: ErrorEntry[] = [];

  add(entry: ErrorEntry): ErrorEntry {
    this.entries.push(entry);
    return entry;
  }

  get length(): number {
    return this.entries.length;
  }

  toArray(): ErrorEntry[] {
    return this.entries.map((e) => ({ ...e, types: [...e.types] }));
  }

  toJSON(): ErrorEntry[] {
    return this.toArray();
  }
}
