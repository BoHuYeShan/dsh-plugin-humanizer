import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as plugin from '../src/index.js';
import { apply } from '../src/index.js';

function mockContext() {
  const events: string[] = [];
  const tools: any[] = [];
  const sections: any[] = [];
  const ctx = {
    on(event: string) {
      events.push(event);
    },
    tools: {
      register(def: any) {
        tools.push(def);
        return () => {};
      },
    },
    systemPrompt: {
      section(def: any) {
        sections.push(def);
        return () => {};
      },
    },
  };
  return { ctx, events, tools, sections };
}

test('plugin exports the dsh namespace shape and no default export', () => {
  assert.equal(plugin.name, 'humanizer');
  assert.deepEqual(plugin.inject, ['tools', 'systemPrompt']);
  assert.equal(typeof plugin.apply, 'function');
  assert.ok(plugin.Config);
  assert.equal('default' in plugin, false, 'default export would make the loader drop inject/name');
});

test('host half never hooks llm/stream (output stays untouched for KV cache)', () => {
  const { ctx, events, tools, sections } = mockContext();
  apply(ctx as any, { seed: 42 });
  assert.deepEqual(events, [], 'no Cordis events such as llm/stream may be subscribed on the host');
  assert.equal(tools.length, 1);
  assert.equal(tools[0].name, 'homophone_pun');
  assert.equal(typeof tools[0].execute, 'function');
  // Default display mode registers no prompt section and no native planner tool.
  assert.equal(sections.length, 0);
  assert.equal(tools.some((t) => t.name === 'humanize_plan'), false);
});

test('homophone_pun is read-only and returns explained suggestions', async () => {
  const { ctx, tools } = mockContext();
  apply(ctx as any, {});
  const result = tools[0].execute({ text: '因为中心真正重要。', max_puns: 3 }, {});
  assert.ok(result instanceof Promise);
  const toolResult = (await result) as { puns: Array<{ original: string; pun: string; explanation: string }> };
  assert.ok(toolResult.puns.length > 0);
  assert.ok(toolResult.puns.every((p) => typeof p.explanation === 'string' && p.explanation.length > 0));
});

test('puns_enabled=false registers no tool', () => {
  const { ctx, tools } = mockContext();
  apply(ctx as any, { puns_enabled: false });
  assert.equal(tools.length, 0);
});

test('native mode registers a system-prompt persona section and the humanize_plan tool', async () => {
  const { ctx, events, tools, sections } = mockContext();
  apply(ctx as any, {
    mode: 'native',
    error_rate_per_100_chars: 3.5,
    protected_words: ['小鲸鱼'],
    native_prompt: '说话带一点东北口音。',
  });
  // Still no Cordis events / llm/stream subscription on the host.
  assert.deepEqual(events, []);
  assert.equal(sections.length, 1);
  assert.equal(sections[0].name, 'humanizer:native-persona');
  assert.equal(sections[0].order, 300);
  assert.equal(sections[0].interpolate, false);
  const prompt = String(sections[0].text);
  assert.match(prompt, /3\.5 处\/100 字/);
  assert.match(prompt, /小鲸鱼/);
  assert.match(prompt, /东北口音/);
  assert.match(prompt, /homophone_pun/);
  assert.match(prompt, /humanize_plan/);

  const names = tools.map((t) => t.name).sort();
  assert.deepEqual(names, ['homophone_pun', 'humanize_plan']);
  const plan = tools.find((t) => t.name === 'humanize_plan');
  assert.equal(typeof plan.execute, 'function');
  const result = plan.execute({ text: '因为中心真正重要。', seed_key: 'native-test' }, {});
  assert.ok(result instanceof Promise);
  const value = (await result) as { original: string; surface: string; errors: Array<{ target: string; surface: string; reason: string }> };
  assert.equal(value.original, '因为中心真正重要。');
  assert.ok(Array.isArray(value.errors));
  // Same seed_key + same text => deterministic surface.
  const again = (await plan.execute({ text: '因为中心真正重要。', seed_key: 'native-test' }, {})) as typeof value;
  assert.equal(again.surface, value.surface);
  // Rendered text is model-friendly.
  const rendered = plan.output.render({ text: '因为中心真正重要。' }, value) as Array<{ type: string; text: string }>;
  assert.ok(rendered[0].text.includes(value.surface));
});

test('native mode without puns registers only humanize_plan; zero rate leaves text untouched', async () => {
  const { ctx, tools, sections } = mockContext();
  apply(ctx as any, { mode: 'native', puns_enabled: false, error_rate_per_100_chars: 0 });
  assert.deepEqual(tools.map((t) => t.name), ['humanize_plan']);
  assert.equal(sections.length, 1);
  assert.match(String(sections[0].text), /0（不要故意打错字）/);
  const plan = tools[0];
  const value = (await plan.execute({ text: '因为中心真正重要。' }, {})) as { surface: string; errors: unknown[] };
  assert.equal(value.surface, '因为中心真正重要。');
  assert.equal(value.errors.length, 0);
});

test('package declares a web client bundle for the dsh client module system', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(pkg.exports['./client'], './lib/client.js');
  assert.equal(pkg.dsh.client.platform, 'web');
  assert.ok(Array.isArray(pkg.dsh.client.inject));
  const bundle = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8');
  assert.ok(bundle.includes('window.__ModuleLoader__.load'));
  assert.ok(bundle.includes('conversation.chat.node'));
});
