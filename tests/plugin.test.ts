import test from 'node:test';
import assert from 'node:assert/strict';
import * as plugin from '../src/index.js';
import { apply, humanizeChunkStream } from '../src/index.js';
import type { StreamChunk } from '@deepseek-ai/dsh-llm';

// Minimal harness matching the dsh plugin contract: ctx.on(event, listener) + ctx.tools.register(def).
function mockContext() {
  const listeners = new Map<string, Array<(...args: any[]) => any>>();
  const tools: any[] = [];
  const ctx = {
    on(event: string, listener: (...args: any[]) => any) {
      const arr = listeners.get(event) ?? [];
      arr.push(listener);
      listeners.set(event, arr);
    },
    tools: {
      register(def: any) {
        tools.push(def);
        return () => {};
      },
    },
  };
  return { ctx, listeners, tools };
}

async function collect(stream: AsyncIterable<StreamChunk>): Promise<StreamChunk[]> {
  const out: StreamChunk[] = [];
  for await (const chunk of stream) out.push(chunk);
  return out;
}

const cfg = {
  seed: 42,
  error_rate_per_100_chars: 100,
  self_correction_prob: 0,
  habit_word_prob: 0,
  nasal_confusion_prob: 0,
  flat_retroflex_prob: 0,
  fuzzy_sound_prob: 0,
  candidate_click_prob: 1,
  hand_slip_prob: 0,
  homophone_prob: 0,
  punctuation_prob: 0,
};

test('plugin exports the dsh namespace shape and no default export', () => {
  assert.equal(plugin.name, 'humanizer');
  assert.deepEqual(plugin.inject, ['tools']);
  assert.equal(typeof plugin.apply, 'function');
  assert.ok(plugin.Config);
  assert.equal('default' in plugin, false, 'default export would make the loader drop inject/name');
});

test('apply registers llm/stream listener and homophone_pun tool', async () => {
  const { ctx, listeners, tools } = mockContext();
  apply(ctx as any, cfg);
  assert.equal(listeners.get('llm/stream')?.length, 1);
  assert.equal(tools.length, 1);
  assert.equal(tools[0].name, 'homophone_pun');
  assert.ok(tools[0].parameters.schema !== undefined || tools[0].parameters.properties !== undefined || typeof tools[0].parameters === 'object');

  // The tool is read-only and returns pun suggestions with explanations.
  const result = tools[0].execute({ text: '因为中心真正重要。', max_puns: 3 }, {});
  assert.ok(result instanceof Promise);
  const toolResult = (await result) as { puns: Array<{ original: string; pun: string; explanation: string }> };
  assert.equal(toolResult.puns.length > 0, true);
  assert.ok(toolResult.puns.some((p) => p.original === '因为'));
  assert.ok(toolResult.puns.every((p) => typeof p.explanation === 'string' && p.explanation.length > 0));
});

test('apply with enabled=false registers nothing', () => {
  const { ctx, listeners, tools } = mockContext();
  apply(ctx as any, { enabled: false });
  assert.equal(listeners.size, 0);
  assert.equal(tools.length, 0);
});

test('llm/stream listener skips auxiliary requests (purpose set)', async () => {
  const { ctx, listeners } = mockContext();
  apply(ctx as any, cfg);
  const listener = listeners.get('llm/stream')![0];
  let called = 0;
  const source = (async function* () {
    yield { type: 'text-delta', index: 0, text: '因为' } as StreamChunk;
  })();
  const returned = listener({ purpose: 'session-title', sessionId: 's1' }, () => {
    called++;
    return source;
  });
  assert.equal(called, 1);
  assert.equal(returned, source);
});

test('llm/stream transforms text-delta, rewrites block-end text, leaves tool/reasoning chunks alone', async () => {
  const { ctx, listeners } = mockContext();
  apply(ctx as any, cfg);
  const listener = listeners.get('llm/stream')![0];
  const originalText = '因为中心真正重要。';
  const toolChunk: StreamChunk = {
    type: 'tool-call-delta',
    index: 1,
    id: 'call_1' as any,
    name: 'bash',
    argumentsDelta: '{"cmd":"因为"}',
  };
  const reasoningChunk: StreamChunk = { type: 'reasoning-delta', index: 2, text: '因为中心' };
  const sourceChunks: StreamChunk[] = [
    { type: 'block-start', index: 0, blockType: 'text' },
    { type: 'text-delta', index: 0, text: '因为中心' },
    { type: 'text-delta', index: 0, text: '真正重要。' },
    { type: 'block-end', index: 0, block: { type: 'text', text: originalText } },
    reasoningChunk,
    { type: 'block-start', index: 1, blockType: 'tool-call' },
    toolChunk,
    {
      type: 'block-end',
      index: 1,
      block: { type: 'tool-call', id: 'call_1' as any, name: 'bash', arguments: '{"cmd":"因为"}' },
    },
    { type: 'finish', reason: { kind: 'stop' } },
  ];
  const out = await collect(
    listener({ sessionId: 'sess-1' }, () =>
      (async function* () {
        for (const c of sourceChunks) yield c;
      })(),
    ),
  );

  const textDeltas = out.filter((c) => c.type === 'text-delta' && c.index === 0) as Array<{ text: string }>;
  const streamedText = textDeltas.map((c) => c.text).join('');
  const blockEnd = out.find((c) => c.type === 'block-end' && c.index === 0) as any;
  assert.ok(streamedText.includes('音位'), `expected a typo in ${streamedText}`);
  assert.equal(blockEnd.block.text, streamedText, 'block-end must equal the concatenated emitted deltas');
  assert.notEqual(streamedText, originalText, 'error_rate=100 with candidate clicks should change the text');

  // Non-text chunks are passed through unchanged.
  assert.deepEqual(out.find((c) => c.type === 'reasoning-delta'), reasoningChunk);
  assert.deepEqual(out.find((c) => c.type === 'tool-call-delta'), toolChunk);
  const toolEnd = out.find((c) => c.type === 'block-end' && c.index === 1) as any;
  assert.equal(toolEnd.block.arguments, '{"cmd":"因为"}');
  assert.equal(out[out.length - 1].type, 'finish');
});

test('delta-only stream (no block-end) is flushed before finish', async () => {
  const out = await collect(
    humanizeChunkStream(
      (async function* () {
        yield { type: 'text-delta', index: 0, text: '因为中心' } as StreamChunk;
        yield { type: 'text-delta', index: 0, text: '真正重要。' } as StreamChunk;
        yield { type: 'finish', reason: { kind: 'stop' } } as StreamChunk;
      })(),
      cfg,
      'delta-only',
    ),
  );
  const text = out.filter((c) => c.type === 'text-delta').map((c) => (c as any).text).join('');
  assert.ok(text.includes('音位'));
  assert.equal(out[out.length - 1].type, 'finish');
});

test('stream transform is deterministic for the same seedKey and input chunks', async () => {
  const make = () =>
    collect(
      humanizeChunkStream(
        (async function* () {
          yield { type: 'text-delta', index: 0, text: '因为中心真正重要。' } as StreamChunk;
          yield { type: 'block-end', index: 0, block: { type: 'text', text: '因为中心真正重要。' } } as StreamChunk;
          yield { type: 'finish', reason: { kind: 'stop' } } as StreamChunk;
        })(),
        cfg,
        'same-key',
      ),
    );
  assert.deepEqual(await make(), await make());
});
