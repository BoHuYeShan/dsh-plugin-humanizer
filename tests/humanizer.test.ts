import test from 'node:test';
import assert from 'node:assert/strict';
import {
  resolveConfig,
  humanizeText,
  TypoStreamer,
  confusionVariants,
  neighborKeys,
  allKeySlipVariants,
  sampleKeySlip,
  candidatesForPinyinKey,
  clickDistribution,
  suggestPuns,
  type HumanizerConfigInput,
} from '../src/core/index.js';
import { deriveRng } from '../src/rng.js';

/** Config with a 100% error-site rate and only the chosen strategy enabled. */
function only(over: HumanizerConfigInput) {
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
    ...over,
  });
}

test('前后鼻音: 中心 -> zhongxing candidate, explainable manifest', () => {
  const cfg = only({ nasal_confusion_prob: 1, seed: 42 });
  const { surface, errors } = humanizeText('中心', cfg);
  assert.equal(errors.length, 1);
  const e = errors[0];
  assert.equal(e.target, '中心');
  assert.equal(e.pinyin, 'zhongxin->zhongxing');
  assert.equal(e.theoretical_rank, 1);
  assert.ok(['中兴', '中性', '重刑', '中星'].includes(e.surface));
  assert.equal(surface, e.surface);
  assert.ok(e.types.includes('nasal'));
  assert.ok(e.types.includes('candidate_click'));
  assert.ok(e.reason.includes('前后鼻音混淆'));
  assert.ok(e.click_rank >= 1);
  assert.ok(e.confidence > 0 && e.confidence <= 1);
});

test('前后鼻音 variants cover in/ing, en/eng, an/ang, ian/iang, uan/uang', () => {
  const keys = (s: string[]) => confusionVariants(s).filter((v) => v.kind === 'nasal').map((v) => v.key);
  assert.ok(keys(['yin']).includes('ying'));
  assert.ok(keys(['ying']).includes('yin'));
  assert.ok(keys(['zhen']).includes('zheng'));
  assert.ok(keys(['zheng']).includes('zhen'));
  assert.ok(keys(['xin']).includes('xing'));
  assert.ok(keys(['xing']).includes('xin'));
  assert.ok(keys(['tian']).includes('tiang'));
  assert.ok(keys(['jiang']).includes('jian'));
  assert.ok(keys(['guang']).includes('guan'));
  assert.ok(keys(['huan']).includes('huang'));
});

test('平翘舌: z/zh, c/ch, s/sh variants are produced', () => {
  const flat = (s: string[]) => confusionVariants(s).filter((v) => v.kind === 'flat_retroflex').map((v) => v.key);
  assert.ok(flat(['zhi']).includes('zi'));
  assert.ok(flat(['zi']).includes('zhi'));
  assert.ok(flat(['chi']).includes('ci'));
  assert.ok(flat(['shi']).includes('si'));
  const { errors } = humanizeText('早', only({ flat_retroflex_prob: 1 }));
  assert.equal(errors.length, 1);
  assert.equal(errors[0].pinyin, 'zao->zhao');
  assert.ok(errors[0].types.includes('flat_retroflex'));
  assert.ok(errors[0].types.includes('candidate_click'));
});

test('模糊音: n/l and f/h variants; 你 ni -> li candidate', () => {
  const fuzzy = (s: string[]) => confusionVariants(s).filter((v) => v.kind === 'fuzzy').map((v) => v.key);
  assert.ok(fuzzy(['ni']).includes('li'));
  assert.ok(fuzzy(['li']).includes('ni'));
  assert.ok(fuzzy(['fang']).includes('hang'));
  const { errors } = humanizeText('你', only({ fuzzy_sound_prob: 1 }));
  assert.equal(errors.length, 1);
  assert.equal(errors[0].pinyin, 'ni->li');
  assert.ok(errors[0].types.includes('fuzzy'));
});

test('候选误选: correct pinyin, wrong candidate clicked', () => {
  const { surface, errors } = humanizeText('因为', only({ candidate_click_prob: 1 }));
  assert.equal(errors.length, 1);
  assert.equal(surface, '音位');
  assert.equal(errors[0].pinyin, 'yinwei->yinwei');
  assert.equal(errors[0].theoretical_rank, 1);
  assert.equal(errors[0].click_rank, 2);
  assert.deepEqual(errors[0].types, ['candidate_click', 'click_order']);
});

test('习惯字偏置: 因为 -> 应位 with habit + nasal + candidate_click', () => {
  const cfg = only({ habit_word_prob: 1, habit_words: { 因为: '应位' } });
  const { surface, errors } = humanizeText('因为', cfg);
  assert.equal(surface, '应位');
  assert.equal(errors.length, 1);
  const e = errors[0];
  assert.equal(e.pinyin, 'yinwei->yingwei');
  assert.ok(e.types.includes('habit'));
  assert.ok(e.types.includes('nasal'));
  assert.ok(e.types.includes('candidate_click'));
  assert.equal(e.click_rank, 3); // 应位 is 3rd in 应为/英伟/应位/营为
  assert.equal(e.confidence > 0, true);
});

test('传统错别字: 的/得/地, 在/再, 己/已, 未/末 and shape pairs', () => {
  const cfg = only({ homophone_prob: 1 });
  const de = humanizeText('的', cfg).errors[0];
  assert.ok(['得', '地'].includes(de.surface));
  assert.ok(de.types.includes('grammar_de'));

  const zai = humanizeText('在', cfg).errors[0];
  assert.equal(zai.surface, '再');
  assert.ok(zai.types.includes('zai_zai'));

  const ji = humanizeText('己', cfg).errors[0];
  assert.equal(ji.surface, '已');
  assert.ok(ji.types.includes('ji_yi'));

  const wei = humanizeText('未', cfg).errors[0];
  assert.equal(wei.surface, '末');
  assert.ok(wei.types.includes('wei_mo'));

  const shape = humanizeText('人', cfg).errors[0];
  assert.equal(shape.surface, '入');
  assert.ok(shape.types.includes('shape_similar'));

  // Same-pinyin word misuse (regular homophone).
  const word = humanizeText('重要', cfg).errors[0];
  assert.equal(word.surface, '中药');
  assert.deepEqual(word.types, ['homophone']);
});

test('手误层: neighbour keys, repeat, missing, swap, and sample determinism', () => {
  assert.ok(neighborKeys('n').includes('m'));
  assert.ok(neighborKeys('q').includes('w'));
  const variants = allKeySlipVariants('shi');
  assert.ok(variants.some((v) => v.kind === 'adjacent'));
  assert.ok(variants.some((v) => v.kind === 'repeat' && v.key === 'sshi'));
  assert.ok(variants.some((v) => v.kind === 'missing' && v.key === 'si'));
  assert.ok(variants.some((v) => v.kind === 'swap' && v.key === 'sih'));

  const a = sampleKeySlip('zhongyao', deriveRng(42, 'slip'));
  const b = sampleKeySlip('zhongyao', deriveRng(42, 'slip'));
  assert.deepEqual(a, b);
  assert.ok(a && a.key !== 'zhongyao');

  const cfg = only({ hand_slip_prob: 1 });
  const { errors } = humanizeText('重要', cfg);
  assert.equal(errors.length, 1);
  assert.ok(errors[0].types[0].startsWith('hand_slip_'));
  assert.notEqual(errors[0].surface, '重要');
  assert.ok(errors[0].pinyin.startsWith('zhongyao->'));
});

test('标点 / 中英文切换错误', () => {
  const cfg = only({ punctuation_prob: 1 });
  const { errors } = humanizeText('，', cfg);
  assert.equal(errors.length, 1);
  assert.ok(errors[0].types.includes('punctuation'));
  assert.ok(['。', ',', '、'].includes(errors[0].surface));
  assert.equal(errors[0].theoretical_rank, 0);
  assert.equal(errors[0].click_rank, 0);

  // The comma alternates include ASCII ',' which is tagged as a CJK/English switch.
  const asciiRun = humanizeText('，，，，，，，，', cfg);
  assert.ok(asciiRun.errors.some((e) => e.types.includes('cn_en_switch')));
});

test('click model: probabilities sum to 1, adjacent ranks dominate, habit boosts weight', () => {
  const cands = candidatesForPinyinKey('zhongxin');
  const base = { anchorRank: 1, tau: 1.2, firstCandidateWeight: 1.25, habitBoost: 4 };
  const dist = clickDistribution(cands, base);
  assert.ok(Math.abs(dist.reduce((a, b) => a + b, 0) - 1) < 1e-9);
  assert.ok(dist[0] > dist[1]);
  assert.ok(dist[1] > dist[cands.length - 1]);

  const habitDist = clickDistribution(cands, { ...base, habitWord: '衷心' });
  const idx = cands.findIndex((c) => c.word === '衷心');
  assert.ok(habitDist[idx] > dist[idx]);
});

test('whitelist: code blocks, inline code, URLs, ASCII, numbers and protected words survive', () => {
  const cfg = only({
    nasal_confusion_prob: 1,
    flat_retroflex_prob: 1,
    fuzzy_sound_prob: 1,
    habit_word_prob: 1,
    candidate_click_prob: 1,
    hand_slip_prob: 1,
    homophone_prob: 1,
    punctuation_prob: 1,
    protected_words: ['张三丰'],
  });
  const protectedParts = [
    'https://example.com/a?b=1&c=2',
    '`const 因为 = 1`',
    '1234567890',
    'HelloWorld_v2',
    '张三丰',
    '```js\nconst 因为 = "中心";\n```',
  ];
  const text = `看 ${protectedParts[0]} 和 ${protectedParts[1]}，数字 ${protectedParts[2]} 英文 ${protectedParts[3]} 人名 ${protectedParts[4]}。\n${protectedParts[5]}\n因为中心真正重要。`;
  const { surface } = humanizeText(text, cfg);
  for (const part of protectedParts) {
    assert.ok(surface.includes(part), `whitelisted part changed: ${part}\n${surface}`);
  }
  assert.ok(surface.includes('因为') || surface.includes('应位'));

  // Whitelist-only input must come back byte-identical with no errors.
  const onlyProtected = `${protectedParts.join(' ')} 123 abc_URL`;
  const clean = humanizeText(onlyProtected, cfg);
  assert.equal(clean.surface, onlyProtected);
  assert.equal(clean.errors.length, 0);
});

test('fixed seed is reproducible and chunking does not change the result', () => {
  const cfg = resolveConfig({ seed: 42, error_rate_per_100_chars: 30, self_correction_prob: 0 });
  const text = '因为中心真正重要，我觉得这个地方真的很不错，一起去公园散步吧。';
  const a = humanizeText(text, cfg);
  const b = humanizeText(text, cfg);
  assert.deepEqual(a, b);
  assert.ok(a.errors.length > 0);

  // Different stream chunking must yield identical surface and manifest.
  const chunksA = ['因为中心真正重要，', '我觉得这个地方真的很不错，一起', '去公园散步吧。'];
  const chunksB = ['因', '为中心真正重要，我觉', '得这个地方真的很不错，一起去公园', '散步吧。'];
  const run = (chunks: string[]) => {
    const s = new TypoStreamer(cfg);
    let out = '';
    for (const c of chunks) out += s.feed(c);
    out += s.flush();
    return { surface: out, errors: s.manifest.toArray() };
  };
  const ra = run(chunksA);
  const rb = run(chunksB);
  assert.deepEqual(ra, a);
  assert.deepEqual(rb, a);

  const other = humanizeText(text, resolveConfig({ seed: 7, error_rate_per_100_chars: 30, self_correction_prob: 0 }));
  assert.notDeepEqual(other, a);
});

test('lookahead streaming emits incrementally but holds the tail; feed output is never retracted', () => {
  const cfg = resolveConfig({ seed: 42, error_rate_per_100_chars: 30, self_correction_prob: 0, lookahead_chars: 6 });
  const text = '因为中心真正重要，我觉得这个地方真的很不错，一起去公园散步吧。';
  const s = new TypoStreamer(cfg);
  let acc = '';
  let sawIncremental = false;
  for (let i = 0; i < text.length; i += 4) {
    const delta = s.feed(text.slice(i, i + 4));
    if (delta) sawIncremental = true;
    acc += delta;
    // Emitted prefix must always be a prefix of the final output.
    assert.equal(acc, s.text);
  }
  acc += s.flush();
  assert.ok(sawIncremental, 'expected incremental emission for a long reply');
  assert.equal(acc, s.text);
  const whole = humanizeText(text, cfg);
  assert.equal(acc, whole.surface);
  assert.deepEqual(s.manifest.toArray(), whole.errors);

  // Short inputs are held until flush (bounded lookahead), so nothing is emitted early.
  const short = new TypoStreamer(cfg);
  assert.equal(short.feed('因为'), '');
  assert.ok(short.flush().length > 0);
});

test('error rate stays near config over long text', () => {
  const cfg = resolveConfig({ seed: 42, error_rate_per_100_chars: 2.5, self_correction_prob: 0 });
  const sentence = '我觉得今天天气很好，我们一起去公园散步吧。';
  const text = sentence.repeat(40); // ~800 chars
  const { surface, errors } = humanizeText(text, cfg);
  const cjkCount = Array.from(text).filter((c) => /[\u4e00-\u9fff]/.test(c)).length;
  const per100 = (errors.length / cjkCount) * 100;
  assert.ok(per100 > 1.2 && per100 < 4.2, `error rate ${per100.toFixed(2)} per 100 chars out of expected range`);
  assert.ok(surface.length > 0);
});

test('homophone pun helper suggests same-sound and near-sound puns with explanations', () => {
  const puns = suggestPuns('因为中心真正重要。', { maxPuns: 6 });
  assert.ok(puns.length > 0);
  assert.ok(puns.some((p) => p.original === '因为' && p.pun === '音位' && p.kind === 'homophone'));
  assert.ok(puns.some((p) => p.original === '中心' && p.pun === '忠心'));
  for (const p of puns) {
    assert.ok(p.pinyin.length > 0);
    assert.ok(p.explanation.includes('谐音') || p.explanation.includes('玩梗'));
  }
  const near = suggestPuns('中心', { maxPuns: 10 });
  assert.ok(near.some((p) => p.kind === 'near_homophone'));
});
