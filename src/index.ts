/**
 * dsh-plugin-humanizer — DeepSeek Harness plugin entry (host half).
 *
 * Since v0.2 the typo humanization lives in the **frontend display layer**
 * (`src/client/index.tsx`, bundled to `lib/client.js`): the browser renders a
 * transformed copy of assistant text and offers an 原文 / 转化文 toggle.
 * Session records, the model prompt, and therefore the KV-cache prefix stay
 * byte-identical — this host half never intercepts `llm/stream`.
 *
 * What remains on the host:
 * - Config schema shared with dsh (`Config`); the same JSON shape drives the
 *   CLI (`typo-humanizer`) and the build-time runtime config inlined into the
 *   client bundle (`config.json` -> `src/generated/data.ts`).
 * - `homophone_pun` tool: read-only homophone / near-homophone pun suggestions
 *   with explanations, usable for role-play banter or comprehension.
 *
 * Protocol notes (verified against @deepseek-ai/dsh 0.2.2-rc.1):
 * - ESM namespace plugin: export `name`, `inject`, `Config`, `apply`; no default export.
 * - Tools are registered through `ctx.tools.register(defineTool({...}))`.
 */
import z from '@deepseek-ai/schemastery';
import { defineTool } from '@deepseek-ai/dsh-tools';
import type { Context } from '@deepseek-ai/cordis';
import { DEFAULT_WHITELIST_PATTERNS, defaultConfig, resolveConfig, type HumanizerConfigInput } from './config.js';
import { suggestPuns } from './pun/index.js';

export const name = 'humanizer';
export const inject = ['tools'];

const defaults = defaultConfig();

const ReplacementPreferenceSchema = z.object({
  target: z.string().description('Correct word/character the preference applies to.'),
  surface: z.string().description('Surface form shown instead.'),
  prob: z.number().default(1).description('Selection probability at an error site (0..1).'),
  types: z.array(z.string()).default([]).description('Optional explicit error type labels.'),
});

/** Schemastery schema for the plugin's config row. */
export const Config = z.object({
  enabled: z.boolean().default(defaults.enabled).description('Enable humanization.'),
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
  idiom_typo_prob: z
    .number()
    .default(defaults.idiom_typo_prob)
    .description('Gate for context-triggered idiom typos; only applies when a complete idiom appears.'),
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
  replacement_preferences: z
    .array(ReplacementPreferenceSchema)
    .default([])
    .description('Probabilistic replacement preferences checked before generic strategies.'),
  default_view: z
    .string()
    .default(defaults.default_view)
    .description('Initial browser view: "surface" (transformed) or "original".'),
  puns_enabled: z.boolean().default(defaults.puns_enabled),
});

/** Register the homophone-pun tool on a dsh context. Display humanization happens in the browser. */
export function apply(ctx: Context, input: HumanizerConfigInput = {}): void {
  const cfg = resolveConfig(input);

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
