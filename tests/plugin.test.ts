import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as plugin from '../src/index.js';
import { apply } from '../src/index.js';

function mockContext() {
  const events: string[] = [];
  const tools: any[] = [];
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
  };
  return { ctx, events, tools };
}

test('plugin exports the dsh namespace shape and no default export', () => {
  assert.equal(plugin.name, 'humanizer');
  assert.deepEqual(plugin.inject, ['tools']);
  assert.equal(typeof plugin.apply, 'function');
  assert.ok(plugin.Config);
  assert.equal('default' in plugin, false, 'default export would make the loader drop inject/name');
});

test('host half never hooks llm/stream (output stays untouched for KV cache)', () => {
  const { ctx, events, tools } = mockContext();
  apply(ctx as any, { seed: 42 });
  assert.deepEqual(events, [], 'no Cordis events such as llm/stream may be subscribed on the host');
  assert.equal(tools.length, 1);
  assert.equal(tools[0].name, 'homophone_pun');
  assert.equal(typeof tools[0].execute, 'function');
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

test('package declares a web client bundle for the dsh client module system', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(pkg.exports['./client'], './lib/client.js');
  assert.equal(pkg.dsh.client.platform, 'web');
  assert.ok(Array.isArray(pkg.dsh.client.inject));
  const bundle = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8');
  assert.ok(bundle.includes('window.__ModuleLoader__.load'));
  assert.ok(bundle.includes('conversation.chat.node'));
});
