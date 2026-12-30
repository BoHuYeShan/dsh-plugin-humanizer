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
 * - Native mode (`mode: "native"`, opt-in): registers a system-prompt persona
 *   section (`ctx.systemPrompt.section`) plus the `humanize_plan` tool, so the
 *   model itself writes with human-like slips instead of the display layer
 *   faking them afterwards. Native mode writes typos into session history.
 *
 * Protocol notes (verified against @deepseek-ai/dsh 0.2.2-rc.1):
 * - ESM namespace plugin: export `name`, `inject`, `Config`, `apply`; no default export.
 * - Tools are registered through `ctx.tools.register(defineTool({...}))`.
 * - Prompt sections are registered through `ctx.systemPrompt.section({ name, order, text })`.
 */
import z from '@deepseek-ai/schemastery';
import { defineTool } from '@deepseek-ai/dsh-tools';
import type { Context } from '@deepseek-ai/cordis';
import { DEFAULT_WHITELIST_PATTERNS, defaultConfig, resolveConfig, type HumanizerConfigInput } from './config.js';
import { suggestPuns } from './pun/index.js';
import { humanizeText } from './streamer.js';
import {
  buildNativePrompt,
  NATIVE_SECTION_NAME,
  NATIVE_SECTION_ORDER,
  PLAN_TOOL_NAME,
} from './native.js';

export const name = 'humanizer';
export const inject = ['tools', 'systemPrompt'];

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
  mode: z
    .string()
    .default(defaults.mode)
    .description('"display": browser display-layer replacement (default, history stays clean); "native": model-native prompt/tool mode.'),
  native_prompt: z
    .string()
    .default(defaults.native_prompt)
    .description('Extra persona instructions appended to the native-mode system prompt section.'),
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

  // Native mode: let the model itself do the "human typing" via a system
  // prompt persona + an optional planner tool. Opt-in only — typos written
  // this way land in session history and change the KV-cache prefix.
  if (cfg.enabled && cfg.mode === 'native') {
    if (ctx.systemPrompt && typeof ctx.systemPrompt.section === 'function') {
      ctx.systemPrompt.section({
        name: NATIVE_SECTION_NAME,
        order: NATIVE_SECTION_ORDER,
        text: buildNativePrompt(cfg),
        interpolate: false,
      });
    }
    if (ctx.tools) {
      ctx.tools.register(
        defineTool({
          name: PLAN_TOOL_NAME,
          description:
            'Turn a draft Chinese reply into a deterministic "human typing slip" reference version (occasional IME/homophone typos, ' +
            'idiom misspellings, punctuation slips) according to the configured humanizer settings. Returns the original, the ' +
            'slipped surface text and an explainable error list; the model decides what to adopt. Only available in native mode.',
          parameters: {
            text: { type: 'string', required: true, description: 'Draft reply text to humanize.' },
            seed_key: {
              type: 'string',
              description: 'Optional deterministic seed scope (defaults to "native-plan"); same key + same text => same surface.',
            },
          },
          output: {
            schema: {
              type: 'object',
              additionalProperties: false,
              properties: {
                original: { type: 'string', required: true },
                surface: { type: 'string', required: true },
                errors: {
                  type: 'array',
                  required: true,
                  items: {
                    type: 'object',
                    additionalProperties: false,
                    properties: {
                      target: { type: 'string', required: true },
                      surface: { type: 'string', required: true },
                      types: { type: 'array', required: true, items: { type: 'string' } },
                      pinyin: { type: 'string', required: true },
                      theoretical_rank: { type: 'integer', required: true },
                      click_rank: { type: 'integer', required: true },
                      reason: { type: 'string', required: true },
                      confidence: { type: 'number', required: true },
                    },
                  },
                },
              },
            },
            render: (_args, value) => {
              const surface = String(value.surface ?? '');
              const errors = Array.isArray(value.errors) ? (value.errors as Array<{ target: string; surface: string; reason: string }>) : [];
              const notes = errors.map((e) => `  - ${e.target} → ${e.surface}（${e.reason}）`).join('\n');
              return [
                {
                  type: 'text',
                  text: errors.length > 0
                    ? `带手滑的参考版本（${errors.length} 处）：\n${surface}\n${notes}`
                    : `没有需要手滑的地方，保持原文：\n${surface}`,
                },
              ];
            },
          },
          execute(args) {
            const out = humanizeText(args.text, cfg, args.seed_key ?? 'native-plan');
            return Promise.resolve({ original: args.text, surface: out.surface, errors: out.errors });
          },
          presentCall: (args) => ({
            card: 'generic',
            title: 'Humanize draft (native plan)',
            kind: 'other',
            rawInput: { text: args.text, seed_key: args.seed_key ?? 'native-plan' },
          }),
        }),
      );
    }
  }
}
