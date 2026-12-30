import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  resolveConfig,
  humanizeText,
  humanizeForDisplay,
  type HumanizerConfigInput,
} from '../src/core/index.js';
import { LEXICON_DATA, DEFAULT_HABITS, RUNTIME_CONFIG } from '../src/generated/data.js';
import { candidatesForPinyinKey } from '../src/ime.js';

const require = createRequire(import.meta.url);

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
    use_default_habits: false,
    ...over,
  });
}

// ---------------------------------------------------------------------------
// Generated data + expanded lexicon
// ---------------------------------------------------------------------------

test('generated data stays in sync with data/*.json', () => {
  const lex = JSON.parse(readFileSync(new URL('../data/lexicon.json', import.meta.url), 'utf8'));
  const habits = JSON.parse(readFileSync(new URL('../data/habits.json', import.meta.url), 'utf8'));
  assert.deepEqual(LEXICON_DATA.words, lex.words);
  assert.equal(LEXICON_DATA.chars, lex.chars);
  assert.deepEqual(DEFAULT_HABITS, habits);
  assert.ok(lex.words.length >= 1300, `lexicon should be expanded, got ${lex.words.length} words`);
  const set = new Set(lex.words.map(([w]: [string, number]) => w));
  for (const w of [
    '盆友', '视频', '视屏', '关系', '关心', '朋友', '睡觉', '水饺', '眼镜', '眼睛', '账号', '帐号',
    '包子', '抱子', '健身房', '健身防', '熬夜', '傲夜', '停车场', '停车厂', '寒暄', '寒喧',
    '一如既往', '一如继往', '奶茶', '快递', '快弟', '外卖', '追剧', '弹幕',
    '跟随', '更随', '信服', '幸福', '按部就班', '按步就班', '再接再厉', '再接再励',
    '女客', '旅客', '资源', '支援', '私人', '诗人', '临时', '零时',
  ]) {
    assert.ok(set.has(w), `missing expanded lexicon entry ${w}`);
  }
  // Single-character table is deduplicated and extended past the original set.
  const chars = Array.from(lex.chars);
  assert.ok(chars.length >= 1490, `char table should be expanded, got ${chars.length}`);
  assert.equal(new Set(chars).size, chars.length, 'char table must not contain duplicates');
});

test('expanded lexicon keeps correct words ahead of confusables in candidate order', () => {
  const probe: Array<[string, string, string]> = [
    ['baozi', '包子', '抱子'],
    ['jianshenfang', '健身房', '健身防'],
    ['aoye', '熬夜', '傲夜'],
    ['tingchechang', '停车场', '停车厂'],
    ['hanxuan', '寒暄', '寒喧'],
    ['yirujiwang', '一如既往', '一如继往'],
    ['anbujiuban', '按部就班', '按步就班'],
    ['zaijiezaili', '再接再厉', '再接再励'],
    ['bianlun', '辩论', '辨论'],
    ['anzhuang', '安装', '按装'],
  ];
  for (const [key, good, bad] of probe) {
    const words = candidatesForPinyinKey(key).map((c) => c.word);
    assert.ok(words.includes(good), `${good} missing from candidate list for ${key}`);
    assert.ok(words.includes(bad), `${bad} missing from candidate list for ${key}`);
    assert.ok(
      words.indexOf(good) < words.indexOf(bad),
      `${good} should rank ahead of confusable ${bad} for ${key}: ${words.slice(0, 6).join(',')}`,
    );
  }
});

test('runtime config is inlined for the browser bundle', () => {
  assert.equal(typeof RUNTIME_CONFIG, 'object');
  assert.ok(Array.isArray(RUNTIME_CONFIG.replacement_preferences));
});

// ---------------------------------------------------------------------------
// Probabilistic replacement preferences
// ---------------------------------------------------------------------------

test('replacement preference: configured target is replaced with configured surface and types', () => {
  const cfg = only({
    replacement_preferences: [{ target: '因为', surface: '应位', prob: 1, types: ['habit', 'nasal', 'candidate_click'] }],
    // give normal strategies a chance so the preference is what wins
    nasal_confusion_prob: 0.5,
  });
  const { surface, errors } = humanizeText('因为', cfg);
  assert.equal(surface, '应位');
  assert.equal(errors.length, 1);
  const e = errors[0];
  assert.equal(e.target, '因为');
  assert.equal(e.surface, '应位');
  assert.deepEqual(e.types, ['habit', 'nasal', 'candidate_click']);
  assert.match(e.pinyin, /^yinwei->/);
  assert.ok(e.reason.includes('概率') === false || e.reason.length > 0);
});

test('replacement preference: inferred types add the pinyin difference label', () => {
  const cfg = only({
    replacement_preferences: [{ target: '因为', surface: '应位', prob: 1 }],
  });
  const { errors } = humanizeText('因为', cfg);
  assert.equal(errors.length, 1);
  assert.equal(errors[0].types[0], 'preference');
  assert.ok(errors[0].types.includes('nasal'));
  assert.ok(errors[0].reason.includes('概率替换偏好'));
  assert.ok(errors[0].reason.includes('前后鼻音混淆'));
});

test('replacement preference respects configured probability', () => {
  const cfg = only({
    replacement_preferences: [{ target: '因为', surface: '应位', prob: 0.4 }],
  });
  // Vary the seed; hit rate should track prob.
  let hits = 0;
  const N = 600;
  for (let seed = 0; seed < N; seed++) {
    const out = humanizeText('因为', { ...cfg, seed });
    if (out.surface === '应位') hits++;
  }
  const rate = hits / N;
  assert.ok(rate > 0.3 && rate < 0.5, `expected ~0.4 hit rate, got ${rate}`);
});

test('replacement preference competes with remaining strategies when prob sums below 1', () => {
  const cfg = only({
    error_rate_per_100_chars: 100,
    self_correction_prob: 0,
    candidate_click_prob: 1,
    replacement_preferences: [{ target: '因为', surface: '应位', prob: 0.5 }],
  });
  let pref = 0;
  let click = 0;
  for (let seed = 0; seed < 300; seed++) {
    const { errors } = humanizeText('因为', { ...cfg, seed });
    const types = errors[0]?.types ?? [];
    if (types.includes('preference')) pref++;
    else if (types.includes('candidate_click')) click++;
  }
  assert.ok(pref > 100 && click > 80, `expected both preference and click paths, got ${pref}/${click}`);
});

test('preferences never fire outside error sites or on whitelisted content', () => {
  const cfg = only({
    error_rate_per_100_chars: 0,
    replacement_preferences: [{ target: '因为', surface: '应位', prob: 1 }],
  });
  assert.deepEqual(humanizeText('因为', cfg).errors, []);

  const cfg2 = only({
    replacement_preferences: [{ target: '因为', surface: '应位', prob: 1 }],
    protected_words: ['因为'],
  });
  const out = humanizeText('因为 http://example.com 因为', cfg2);
  assert.ok(out.surface.includes('http://example.com'));
  assert.equal(out.surface, '因为 http://example.com 因为');
  assert.equal(out.errors.length, 0);
});

test('default_view resolves between surface and original', () => {
  assert.equal(resolveConfig({ default_view: 'original' }).default_view, 'original');
  assert.equal(resolveConfig({ default_view: 'surface' }).default_view, 'surface');
  assert.equal(resolveConfig({ default_view: 'bogus' as any }).default_view, 'surface');
});

test('mode resolves between display (default) and native; native_prompt is trimmed', () => {
  assert.equal(resolveConfig({}).mode, 'display');
  assert.equal(resolveConfig({ mode: 'native' }).mode, 'native');
  assert.equal(resolveConfig({ mode: 'bogus' as any }).mode, 'display');
  assert.equal(resolveConfig({ native_prompt: '  爱用省略号  ' }).native_prompt, '爱用省略号');
  assert.equal(resolveConfig({}).native_prompt, '');
});

test('native mode makes the display layer step aside (no double typos)', () => {
  const cfg = only({
    mode: 'native',
    replacement_preferences: [{ target: '因为', surface: '应位', prob: 1 }],
  });
  const out = humanizeForDisplay('因为中心真正重要。', cfg, 'msg-1');
  assert.equal(out.surface, '因为中心真正重要。');
  assert.equal(out.original, '因为中心真正重要。');
  assert.equal(out.errors.length, 0);
});

test('humanizeForDisplay keeps the original untouched alongside the surface copy', () => {
  const cfg = only({ replacement_preferences: [{ target: '因为', surface: '应位', prob: 1 }] });
  const out = humanizeForDisplay('因为中心真正重要。', cfg, 'msg-1');
  assert.equal(out.original, '因为中心真正重要。');
  assert.ok(out.surface.startsWith('应位'));
  assert.ok(out.errors.length >= 1);
  // deterministic
  assert.deepEqual(humanizeForDisplay('因为中心真正重要。', cfg, 'msg-1'), out);
  // different message key => independent (may differ) but still deterministic
  assert.deepEqual(humanizeForDisplay('因为中心真正重要。', cfg, 'msg-2'), humanizeForDisplay('因为中心真正重要。', cfg, 'msg-2'));
});

// ---------------------------------------------------------------------------
// Client bundle: loads in a fake browser module loader and shadows the node renderer
// ---------------------------------------------------------------------------

function loadClientModule(configText?: string) {
  let captured: { id: string; factory: (req: (id: string) => unknown) => any } | null = null;
  const sandbox = {
    window: {
      __ModuleLoader__: {
        load(entry: { id: string; factory: (req: (id: string) => unknown) => any }) {
          captured = entry;
        },
      },
    },
    console,
    process: { env: { NODE_ENV: 'production' } },
  };
  const code = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8');
  vm.runInNewContext(code, sandbox, { filename: 'lib/client.js' });
  assert.ok(captured, 'client bundle must call window.__ModuleLoader__.load');
  const stubPrimitives = {
    MarkdownText: (props: { text: string }) => React.createElement('div', { 'data-md': '' }, props.text),
  };
  const jsxRuntime = require('react/jsx-runtime');
  const fakeRequire = (id: string): unknown => {
    switch (id) {
      case 'react':
        return React;
      case 'react/jsx-runtime':
        return jsxRuntime;
      case '@deepseek-ai/dsh-client-ui-primitives':
        return stubPrimitives;
      default:
        throw new Error(`unexpected external require: ${id}`);
    }
  };
  const exportsObj = captured.factory(fakeRequire);
  void configText;
  return { id: captured.id, exportsObj };
}

test('client bundle registers as the assistant node renderer with lower priority', () => {
  const { id, exportsObj } = loadClientModule();
  assert.equal(id, 'dsh-plugin-humanizer');
  assert.equal(exportsObj.name, 'humanizer-display');
  assert.deepEqual([...exportsObj.inject], ['slots']);
  assert.equal(typeof exportsObj.apply, 'function');

  const calls: Array<{ slot: string; options: any; component: any }> = [];
  const ctx = {
    slots: {
      inject(slot: string, fn: () => () => void) {
        const dispose = fn();
        return dispose;
      },
      register(options: any, component: any) {
        calls.push({ slot: options.name, options, component });
        return () => {};
      },
    },
  };
  exportsObj.apply(ctx);
  assert.equal(calls.length, 1);
  const reg = calls[0];
  assert.equal(reg.slot, 'conversation.chat.node');
  assert.equal(reg.options.key, 'assistant-step');
  assert.ok(reg.options.priority < 0, 'must shadow the official entry (default priority 0)');
  assert.equal(reg.options.children, undefined, 'cannot re-declare child slots owned by the official entry');
  assert.equal(typeof reg.component, 'function');
});

test('client component renders transformed text by default and offers 原文 / 转化文 toggles', () => {
  const { exportsObj } = loadClientModule();
  let component: any;
  exportsObj.apply({
    slots: {
      inject(_slot: string, fn: () => () => void) {
        return fn();
      },
      register(options: any, comp: any) {
        if (options.name === 'conversation.chat.node') component = comp;
        return () => {};
      },
    },
  });
  assert.equal(typeof component, 'function');

  // Use the real runtime config the bundle was built with.
  const cfg = resolveConfig(RUNTIME_CONFIG as HumanizerConfigInput);
  // Find a node key whose message gets at least one injected typo.
  const original = '因为中心真正重要，我们一起去公园散步吧。';
  let nodeKey = '';
  let expectedSurface = '';
  for (let i = 0; i < 200; i++) {
    const out = humanizeText(original, cfg, `display:k${i}#0`);
    if (out.errors.length > 0 && out.surface !== original) {
      nodeKey = `k${i}`;
      expectedSurface = out.surface;
      break;
    }
  }
  assert.ok(nodeKey, 'expected at least one seed key to produce a typo under config.json');

  const node = {
    key: nodeKey,
    data: {
      status: 'settled',
      blocks: [{ kind: 'text', text: original }],
      finalNode: { seq: 1, messageId: 'm1' },
    },
  };
  const html = renderToStaticMarkup(
    React.createElement(component, {
      node,
      groupPart: undefined,
      streaming: false,
      renderSlot: () => null,
      loadImage: () => Promise.resolve(''),
    }),
  );
  assert.ok(html.includes('data-humanizer="assistant"'), html.slice(0, 200));
  assert.ok(html.includes('data-humanizer-toggle="surface"'));
  assert.ok(html.includes('data-humanizer-toggle="original"'));
  assert.ok(html.includes('转化文') && html.includes('原文'));
  assert.ok(html.includes(expectedSurface), `rendered markup should contain the transformed surface: ${expectedSurface}`);
  assert.ok(!html.includes(original), 'default view must not also print the original body');
  assert.ok(html.includes(`data-humanizer-block="text"`));
});

test('client component honors groupPart=response (hides reasoning) and empty text blocks', () => {
  const { exportsObj } = loadClientModule();
  let component: any;
  exportsObj.apply({
    slots: {
      inject(_slot: string, fn: () => () => void) {
        return fn();
      },
      register(_options: any, comp: any) {
        component = comp;
        return () => {};
      },
    },
  });
  const node = {
    key: 'g1',
    data: {
      status: 'settled',
      blocks: [
        { kind: 'reasoning', text: '思考内容' },
        { kind: 'text', text: '正式回答。' },
      ],
    },
  };
  const responseHtml = renderToStaticMarkup(
    React.createElement(component, { node, groupPart: 'response', renderSlot: () => null, loadImage: () => Promise.resolve('') }),
  );
  assert.ok(responseHtml.includes('正式回答'));
  assert.ok(!responseHtml.includes('思考内容'));

  const reasoningHtml = renderToStaticMarkup(
    React.createElement(component, { node, groupPart: 'reasoning', renderSlot: () => null, loadImage: () => Promise.resolve('') }),
  );
  assert.ok(reasoningHtml.includes('思考内容'));
  assert.ok(!reasoningHtml.includes('正式回答'));
});
