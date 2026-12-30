import test from 'node:test';
import assert from 'node:assert/strict';
import {
  resolveConfig,
  humanizeText,
  TypoStreamer,
  type HumanizerConfigInput,
} from '../src/core/index.js';

/** Isolate idiom injection: every other error strategy is switched off. */
function idiomOnly(over: HumanizerConfigInput = {}) {
  return resolveConfig({
    error_rate_per_100_chars: 100,
    self_correction_prob: 0,
    nasal_confusion_prob: 0,
    flat_retroflex_prob: 0,
    fuzzy_sound_prob: 0,
    habit_word_prob: 0,
    candidate_click_prob: 0,
    hand_slip_prob: 0,
    homophone_prob: 0,
    punctuation_prob: 0,
    idiom_typo_prob: 1,
    use_default_habits: false,
    ...over,
  });
}

test('idiom typo: a complete idiom is replaced and explained in the manifest', () => {
  const { surface, errors } = humanizeText('按部就班', idiomOnly());
  assert.equal(surface, '按步就班');
  assert.equal(errors.length, 1);
  const e = errors[0];
  assert.equal(e.target, '按部就班');
  assert.equal(e.surface, '按步就班');
  assert.deepEqual(e.types, ['idiom', 'homophone']);
  assert.equal(e.pinyin, 'anbujiuban->anbujiuban');
  assert.equal(e.theoretical_rank, 1);
  assert.equal(e.click_rank, 2);
  assert.ok(e.reason.includes('成语语境误用'));
  assert.ok(e.confidence > 0.6);
});

test('idiom typo: partial or near-miss text never triggers the idiom rule', () => {
  const cfg = idiomOnly();
  for (const text of ['按部就', '按部', '按部就学', '按步就班', '按 部 就 班']) {
    const { surface, errors } = humanizeText(text, cfg);
    assert.equal(surface, text, `partial/near-miss should stay untouched: ${text}`);
    assert.equal(errors.length, 0, `no idiom error expected for: ${text}`);
  }
});

test('idiom typo: works inside a sentence and for multiple idioms independently', () => {
  const { surface, errors } = humanizeText('今天按部就班地做事，一如既往。', idiomOnly());
  assert.equal(surface, '今天按步就班地做事，一如继往。');
  assert.deepEqual(
    errors.map((e) => `${e.target}->${e.surface}`),
    ['按部就班->按步就班', '一如既往->一如继往'],
  );
});

test('idiom typo: gates respect idiom_typo_prob, error rate and self-correction', () => {
  assert.equal(humanizeText('按部就班', idiomOnly({ idiom_typo_prob: 0 })).surface, '按部就班');
  assert.equal(humanizeText('按部就班', idiomOnly({ error_rate_per_100_chars: 0 })).surface, '按部就班');
  assert.equal(humanizeText('按部就班', idiomOnly({ self_correction_prob: 1 })).surface, '按部就班');
  const off = humanizeText('按部就班', idiomOnly({ idiom_typo_prob: 0 }));
  assert.equal(off.errors.length, 0);
});

test('idiom typo: protected words and inline code are never modified', () => {
  const protectedCfg = idiomOnly({ protected_words: ['按部就班'] });
  const p = humanizeText('按部就班', protectedCfg);
  assert.equal(p.surface, '按部就班');
  assert.equal(p.errors.length, 0);

  const { surface, errors } = humanizeText('`按部就班` 和 按部就班', idiomOnly());
  assert.equal(surface, '`按部就班` 和 按步就班');
  assert.equal(errors.length, 1);
  assert.equal(errors[0].target, '按部就班');
});

test('idiom typo: streaming waits for the full idiom and matches one-shot output', () => {
  const cfg = idiomOnly();
  const text = '今天按部就班，一如既往。';
  const one = humanizeText(text, cfg);

  const streamer = new TypoStreamer(cfg);
  let out = '';
  for (const ch of text) out += streamer.feed(ch);
  out += streamer.flush();
  assert.equal(out, one.surface);
  assert.deepEqual(streamer.manifest.toArray(), one.errors);

  // A partial idiom is held in the lookahead buffer until flush; nothing is emitted early.
  const partial = new TypoStreamer(cfg);
  assert.equal(partial.feed('按部就'), '');
  assert.equal(partial.feed('班'), '');
  assert.equal(partial.flush(), '按步就班');
});

test('idiom typo: hit rate tracks idiom_typo_prob across seeds', () => {
  let hits = 0;
  const N = 500;
  for (let seed = 0; seed < N; seed++) {
    const { surface } = humanizeText('按部就班', idiomOnly({ idiom_typo_prob: 0.35, seed }));
    if (surface === '按步就班') hits++;
  }
  const ratio = hits / N;
  assert.ok(ratio > 0.26 && ratio < 0.44, `idiom hit ratio ${ratio} should be near 0.35`);
});
