/**
 * Frontend display layer of the humanizer.
 *
 * Replaces Chat's `assistant-step` node renderer (lower priority shadows the
 * official entry) and renders the assistant Markdown from a *display-only*
 * transformed copy of the text. Session records, conversation history sent to
 * the model, and therefore the KV-cache prefix are never modified — the typo
 * surface exists only in the browser's rendered output.
 *
 * Every message carries a small 原文 / 转化文 toggle so the untransformed text
 * is always one click away (default view comes from the build-time config).
 */
import * as React from 'react';
import { MarkdownText } from '@deepseek-ai/dsh-client-ui-primitives';
import { resolveConfig, type HumanizerConfig } from '../config.js';
import { RUNTIME_CONFIG } from '../generated/data.js';
import { humanizeText } from '../streamer.js';

export const name = 'humanizer-display';
export const inject = ['slots'];

const cfg: HumanizerConfig = resolveConfig(RUNTIME_CONFIG as never);

const MARKDOWN_LABELS = {
  code: { copyLabel: '复制', copiedLabel: '已复制' },
  footnotes: '脚注',
};

type View = 'surface' | 'original';

interface BlockLike {
  kind: string;
  text?: string;
  block?: unknown;
}

function seedKeyFor(node: any): string {
  const data = node?.data ?? {};
  const id = node?.key ?? data.finalNode?.seq ?? data.step ?? data.finalNode?.messageId ?? 'x';
  return `display:${String(id)}`;
}

function chipStyle(active: boolean): React.CSSProperties {
  return {
    font: 'inherit',
    fontSize: '12px',
    lineHeight: '18px',
    padding: '0 8px',
    height: '22px',
    borderRadius: '6px',
    cursor: 'pointer',
    color: active ? 'var(--dsw-alias-label-primary)' : 'var(--dsw-alias-label-tertiary)',
    background: active ? 'var(--dsw-alias-interactive-bg-hover-solid, rgba(127,127,127,0.16))' : 'transparent',
    border: 'none',
  };
}

export function HumanizedAssistantNode(props: any): React.ReactElement | null {
  const { node, groupPart } = props;
  const data = node?.data ?? {};
  const blocks: BlockLike[] = Array.isArray(data.blocks) ? data.blocks : [];
  const streaming = data.status === 'running';
  const interrupted = data.status === 'interrupted';
  const turnProcess = props.turnProcess;

  const [view, setView] = React.useState<View>(cfg.default_view);
  const seedKey = React.useMemo(() => seedKeyFor(node), [node?.key]);

  const showReasoning =
    groupPart !== 'response' &&
    !(turnProcess !== undefined && turnProcess.foldable && !turnProcess.open && groupPart !== 'reasoning');

  const transformed = React.useMemo(() => {
    const map = new Map<number, { surface: string; count: number }>();
    let total = 0;
    blocks.forEach((block, i) => {
      if (block.kind !== 'text' || typeof block.text !== 'string') return;
      const out = humanizeText(block.text, cfg, `${seedKey}#${i}`);
      map.set(i, { surface: out.surface, count: out.errors.length });
      total += out.errors.length;
    });
    return { map, total };
  }, [blocks, seedKey]);

  const hasText = blocks.some((b) => b.kind === 'text' && (b.text ?? '').trim() !== '');
  const showToolbar = hasText && groupPart !== 'reasoning';

  const rendered: React.ReactNode[] = [];
  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i];
    if (!block) continue;
    if (groupPart === 'reasoning' && block.kind !== 'reasoning') continue;
    if (groupPart === 'response' && block.kind === 'reasoning') continue;

    if (block.kind === 'text') {
      const entry = transformed.map.get(i);
      const text = view === 'original' || !entry ? (block.text ?? '') : entry.surface;
      rendered.push(
        <div key={i} data-humanizer-block="text" data-humanizer-view={view}>
          <MarkdownText text={text} streaming={streaming} labels={MARKDOWN_LABELS} />
        </div>,
      );
      continue;
    }

    if (block.kind === 'reasoning') {
      const reasoningText = block.text ?? '';
      if (!showReasoning || reasoningText.trim() === '') continue;
      rendered.push(
        <details key={i} data-humanizer-block="reasoning" style={{ margin: '4px 0', fontSize: '13px' }}>
          <summary style={{ cursor: 'pointer', color: 'var(--dsw-alias-label-tertiary)' }}>思考过程</summary>
          <MarkdownText text={reasoningText} streaming={streaming} labels={MARKDOWN_LABELS} variant="compact" />
        </details>,
      );
      continue;
    }

    // Tool-call blocks are rendered by their own rows; unknown blocks are skipped.
  }

  return (
    <div data-humanizer="assistant" data-humanizer-mode={view}>
      {showToolbar ? (
        <div
          data-humanizer-toolbar=""
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '4px',
            margin: '0 0 2px',
            color: 'var(--dsw-alias-label-tertiary)',
            userSelect: 'none',
          }}
        >
          <button
            type="button"
            data-humanizer-toggle="surface"
            aria-pressed={view === 'surface'}
            style={chipStyle(view === 'surface')}
            title="显示经过概率手误转化后的文本（仅界面展示，会话记录与模型上下文仍是原文）"
            onClick={() => setView('surface')}
          >
            转化文
          </button>
          <button
            type="button"
            data-humanizer-toggle="original"
            aria-pressed={view === 'original'}
            style={chipStyle(view === 'original')}
            title="显示模型生成的原文"
            onClick={() => setView('original')}
          >
            原文
          </button>
          {view === 'surface' && transformed.total > 0 ? (
            <span data-humanizer-count={transformed.total} style={{ fontSize: '12px', marginLeft: '4px' }}>
              界面注入 {transformed.total} 处
            </span>
          ) : null}
        </div>
      ) : null}
      <div data-humanizer-body="">
        {rendered}
        {interrupted ? (
          <span style={{ color: 'var(--dsw-alias-label-tertiary)', fontSize: '13px' }}>（已停止）</span>
        ) : null}
      </div>
    </div>
  );
}

/** Cordis client plugin entry: shadow the assistant node renderer. */
export function apply(ctx: any): void {
  // Native mode: the model writes the slips itself, so the display layer stays
  // out of the way (no second round of typos, official renderer stays in use).
  if (cfg.mode === 'native') return;
  if (!cfg.enabled || cfg.error_rate_per_100_chars <= 0) return;
  if (!ctx || !ctx.slots) return;
  // Priority -100 shadows the official `assistant-step` entry (default 0).
  // We do NOT re-declare its child slots: a child slot may have only one declarer.
  ctx.slots.inject('conversation.chat.node', () =>
    ctx.slots.register(
      {
        name: 'conversation.chat.node',
        key: 'assistant-step',
        priority: -100,
      },
      HumanizedAssistantNode,
    ),
  );
}
