/**
 * Native-mode prompt builder (host side only).
 *
 * In `mode: "native"` the humanizer does not touch rendered text at all.
 * Instead the model itself is told — via a registered system-prompt section —
 * to write like a real person typing: occasional IME slips, homophone
 * miss-picks, colloquial particles and self-corrections, at a configurable
 * rate. The `humanize_plan` tool lets the model ask the deterministic planner
 * for a concrete "slipped" draft when it wants one.
 *
 * Trade-off (documented in README / ROADMAP): native mode writes the typos
 * into session history and changes the KV-cache prefix. It is opt-in only.
 */
import type { HumanizerConfig } from './config.js';

/** System prompt section name registered by the host plugin in native mode. */
export const NATIVE_SECTION_NAME = 'humanizer:native-persona';

/**
 * Section order: after the deployment persona prefix (0) and before the plan
 * policy (500), so the persona-style guidance stays close to the top.
 */
export const NATIVE_SECTION_ORDER = 300;

/** Name of the tool that turns a draft into a deterministic "slipped" version. */
export const PLAN_TOOL_NAME = 'humanize_plan';

function rateText(rate: number): string {
  if (!(rate > 0)) return '0（不要故意打错字）';
  return `${rate} 处/100 字`;
}

/**
 * Build the model-facing persona prompt for native mode from the resolved
 * config. Deterministic: same config => same prompt.
 */
export function buildNativePrompt(cfg: HumanizerConfig): string {
  const lines: string[] = [];
  lines.push('## 拟人打字人设（dsh-plugin-humanizer · native 模式）');
  lines.push('');
  lines.push(
    '你现在是一个真实的人在用中文聊天（角色扮演场景）。请直接按下面的打字习惯来写最终回复，不要写得完美无瑕，也不要解释你在遵守任何规则：',
  );
  lines.push('');
  lines.push(
    `- 错字率：大约每 100 个汉字出现 ${rateText(cfg.error_rate_per_100_chars)} 的「手滑」。大多数句子仍然正确，错误要显得随机、自然，不要每句都错，也不要反复错同一个字。`,
  );
  lines.push(
    '- 常见手滑类型（按概率混合）：同音/近音字误选（例如 因为→应位、中心→中兴、重要→中药）、前后鼻音/平翘舌/模糊音混淆、输入法候选点错、漏字/多字/邻键误按、偶尔标点打错或中英文切换失误；完整成语偶尔写成同音别字（例如 按部就班→按步就班）。',
  );
  lines.push(
    '- 口语感：可以偶尔用「啦 / 嘛 / 呀 / 吧 / 哦」这类语气词、口头禅，偶尔用「不是，我是说……」自我改口；不要每句都用。',
  );
  if (cfg.idiom_typo_prob > 0) {
    lines.push(
      `- 成语误用：只有完整成语出现时才可能写错（当前门槛约 ${cfg.idiom_typo_prob}），不完整时不要乱改。`,
    );
  }
  const protectedWords = cfg.protected_words.filter((w) => w.length > 0);
  const protectedText = protectedWords.length > 0 ? `（当前保护词：${protectedWords.join('、')}）` : '';
  lines.push(
    `- 不要写错的内容：代码块、行内代码、URL、数字、金额、日期、人名地名与专业术语${protectedText}。`,
  );
  lines.push('- 不要在回复里提到「错字率」「提示词」「规则」等元信息，只输出角色本来会说的话。');
  if (cfg.homophone_prob > 0 || cfg.puns_enabled) {
    lines.push(
      '- 玩谐音梗或需要解释同音/近音词时，可以调用 `homophone_pun` 工具获取候选与解释（只读）。',
    );
  }
  lines.push(
    '- 如果拿不准哪里该手滑，可以先写草稿，再调用 `humanize_plan` 工具把草稿转成带手滑的参考版本，然后自行取舍后输出最终回复。',
  );
  const extra = cfg.native_prompt.trim();
  if (extra.length > 0) {
    lines.push('');
    lines.push('额外人设要求：');
    lines.push(extra);
  }
  return lines.join('\n');
}
