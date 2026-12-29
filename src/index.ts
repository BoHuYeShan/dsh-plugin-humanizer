/**
 * dsh-plugin-humanizer — DeepSeek Harness plugin entry.
 *
 * Two output-side capabilities, neither of which touches the model prompt or
 * asks the model to write mistakes:
 *
 * 1. `llm/stream` waterfall: post-process assistant text deltas with a bounded
 *    lookahead and a low error rate, so role-play replies read like a human typist.
 *    Tool-call and reasoning chunks are passed through untouched; aux requests
 *    (session title, compaction, …) are skipped via `options.purpose`.
 * 2. `homophone_pun` tool: read-only homophone / near-homophone pun suggestions
 *    with explanations, usable for role-play banter or as a comprehension aid.
 *
 * Protocol notes (verified against @deepseek-ai/dsh 0.2.2-rc.1):
 * - ESM namespace plugin: export `name`, `inject`, `Config`, `apply`; no default export.
 * - Tools are registered through `ctx.tools.register(defineTool({...}))`.
 * - Config is a Schemastery schema; missing fields fall back to our defaults.
 */
import z from '@deepseek-ai/schemastery';
import { defineTool } from '@deepseek-ai/dsh-tools';
import type { Context } from '@deepseek-ai/cordis';
import type { StreamChunk } from '@deepseek-ai/dsh-llm';
import { DEFAULT_WHITELIST_PATTERNS, defaultConfig, resolveConfig, type HumanizerConfigInput } from './config.js';
import { TypoStreamer } from './streamer.js';
import { suggestPuns } from './pun/index.js';

export const name = 'humanizer';
export const inject = ['tools'];

const defaults = defaultConfig();

/** Schemastery schema for the plugin's config row. */
export const Config = z.object({
  enabled: z.boolean().default(defaults.enabled).description('Enable output-side humanization.'),
  seed: z.number().default(defaults.seed).description('Deterministic seed.'),
  error_rate_per_100_chars: z
    .number()
    .default(defaults.error_rate_per_100_chars)
    .description('Error sites per 100 transformable characters (role-play default 1.2; benchmark 2.5).'),
  nasal_confusion_prob: z.number().default(defaults.nasal_confusion_prob),
  flat_retroflex_prob: z.number().default(defaults.flat_retroflex_prob),
  fuzzy_sound_prob: z.number().default(defaults.fuzzy_sound_prob),
  habit_word_prob: z.number().default(defaults.habit_word_prob),
  candidate_click_prob: z.number().default(defaults.candidate_click_prob),
  hand_slip_prob: z.number().default(defaults.hand_slip_prob),
  homophone_prob: z.number().default(defaults.homophone_prob),
  punctuation_prob: z.number().default(defaults.punctuation_prob),
  self_correction_prob: z.number().default(defaults.self_correction_prob),
  lookahead_chars: z.number().default(defaults.lookahead_chars),
  lookahead_words: z.number().default(defaults.lookahead_words),
  click_tau: z.number().default(defaults.click_tau),
  first_candidate_weight: z.number().default(defaults.first_candidate_weight),
  habit_boost: z.number().default(defaults.habit_boost),
  whitelist_patterns: z.array(z.string()).default([...DEFAULT_WHITELIST_PATTERNS]),
  protected_words: z.array(z.string()).default([]),
  habit_words: z.dict(z.string()).default({}),
  use_default_habits: z.boolean().default(true),
  puns_enabled: z.boolean().default(defaults.puns_enabled),
});

interface StreamState {
  streamer: TypoStreamer;
  out: string;
}

/**
 * Wrap a downstream chunk stream: transform only assistant text blocks.
 * Text deltas are re-emitted with bounded lookahead; the matching `block-end`
 * text is rewritten to the exact concatenation of emitted deltas so the
 * assembled/persisted message equals what the reader saw.
 */
export async function* humanizeChunkStream(
  chunks: AsyncIterable<StreamChunk>,
  config: HumanizerConfigInput,
  seedKey = '',
): AsyncGenerator<StreamChunk> {
  const cfg = resolveConfig(config);
  const states = new Map<number, StreamState>();

  const flushState = (index: number, state: StreamState): string => {
    const tail = state.streamer.flush();
    state.out += tail;
    return tail;
  };

  for await (const chunk of chunks) {
    if (chunk.type === 'text-delta') {
      let state = states.get(chunk.index);
      if (!state) {
        state = { streamer: new TypoStreamer(cfg, seedKey ? `${seedKey}#${chunk.index}` : ''), out: '' };
        states.set(chunk.index, state);
      }
      const delta = state.streamer.feed(chunk.text);
      state.out += delta;
      if (delta) yield { type: 'text-delta', index: chunk.index, text: delta };
      continue;
    }

    if (chunk.type === 'block-end') {
      const state = states.get(chunk.index);
      if (state && chunk.block.type === 'text') {
        const tail = flushState(chunk.index, state);
        if (tail) yield { type: 'text-delta', index: chunk.index, text: tail };
        states.delete(chunk.index);
        yield { ...chunk, block: { ...chunk.block, text: state.out } };
      } else {
        yield chunk;
      }
      continue;
    }

    if (chunk.type === 'finish') {
      // Delta-only adapters may never emit block-end; flush their open text blocks first.
      for (const [index, state] of states) {
        const tail = flushState(index, state);
        if (tail) yield { type: 'text-delta', index, text: tail };
      }
      states.clear();
      yield chunk;
      continue;
    }

    yield chunk;
  }

  // Downstream ended without a finish chunk: still flush so no buffered text is lost.
  for (const [index, state] of states) {
    const tail = flushState(index, state);
    if (tail) yield { type: 'text-delta', index, text: tail };
  }
  states.clear();
}

/** Register the stream humanizer and the homophone-pun tool on a dsh context. */
export function apply(ctx: Context, input: HumanizerConfigInput = {}): void {
  const cfg = resolveConfig(input);
  if (!cfg.enabled) return;

  let requestSeq = 0;
  // Cordis event augmentation comes from dsh-llm at runtime; the structural cast
  // keeps this package compilable without depending on internal event typings.
  const on = (ctx as unknown as { on: (event: string, listener: (...args: any[]) => any) => void }).on.bind(ctx);
  on('llm/stream', (options: unknown, next: () => AsyncIterable<StreamChunk>) => {
    const opts = options as { purpose?: string; sessionId?: string };
    if (opts.purpose !== undefined) return next();
    const seedKey = `${opts.sessionId ?? 'anon'}#${requestSeq++}`;
    return humanizeChunkStream(next(), cfg, seedKey);
  });

  if (cfg.puns_enabled && ctx.tools) {
    ctx.tools.register(
      defineTool({
        name: 'homophone_pun',
        description:
          'Find Chinese homophone or near-homophone pun candidates for the given text, with pinyin and a short explanation. ' +
          'Read-only helper for wordplay, role-play banter, or explaining a pun; it does not edit any message.',
        parameters: {
          text: { type: 'string', required: true, description: 'Chinese text to mine for pun candidates.' },
          max_puns: { type: 'integer', description: 'Maximum suggestions to return (default 6).' },
        },
        output: {
          schema: {
            type: 'object',
            additionalProperties: false,
            properties: {
              puns: {
                type: 'array',
                required: true,
                items: {
                  type: 'object',
                  additionalProperties: false,
                  properties: {
                    original: { type: 'string', required: true },
                    pun: { type: 'string', required: true },
                    pinyin: { type: 'string', required: true },
                    kind: { type: 'string', required: true, enum: ['homophone', 'near_homophone'] },
                    explanation: { type: 'string', required: true },
                  },
                },
              },
            },
          },
          render: (_args, value) => {
            const puns = value.puns as Array<{ explanation: string }>;
            return [
              {
                type: 'text',
                text: puns.length > 0 ? puns.map((p) => `- ${p.explanation}`).join('\n') : '没有找到合适的谐音梗候选。',
              },
            ];
          },
        },
        execute(args) {
          const puns = suggestPuns(args.text, { maxPuns: args.max_puns ?? 6 });
          return Promise.resolve({ puns });
        },
        presentCall: (args) => ({
          card: 'generic',
          title: 'Homophone pun helper',
          kind: 'other',
          rawInput: { text: args.text, max_puns: args.max_puns ?? 6 },
        }),
      }),
    );
  }
}
