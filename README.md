# dsh-plugin-humanizer

DeepSeek Harness（`dsh`）的输出侧“人类打字感”插件 + 可独立运行的 TypeScript 库 / CLI。

**它不碰模型。** 提示词、模型请求、推理块、工具调用都不修改；只在助手回复的文本流经过 `llm/stream` waterfall 之后，做**有界的、可复现的、低概率的表面替换**，让角色扮演回复带一点像真人打字的错字 / 漏字 / 标点手滑。同时提供 `homophone_pun` 工具，给出同音/近音谐音梗候选和解释，作为玩梗或辅助理解的小助手。

> 仅用于测试、教学、输入法模拟与错别字检测评测；不得用于伪造证据、诈骗、冒充他人或绕过审核。

---

## 两个目标

| 目标 | 做法 | 界面 |
| --- | --- | --- |
| 角色扮演更像真人 | 输出侧后处理，每秒 100 字约 1.2 个“错误点”，可在配置里调高到 2.5（评测基准）或更高 | `llm/stream` waterfall，文本自动生效 |
| 谐音梗辅助理解 | 根据文本里的词/字找同音、近音替代并生成解释，只读不改原文 | `homophone_pun` 工具 / CLI `--puns` |

## 目录结构

```
.
├─ data/
│  ├─ lexicon.json          # 内置词库：常用词 + 常用字（运行时用 pinyin-pro 算拼音）
│  └─ habits.json           # 默认习惯字偏置表（因为→应位、中心→中兴…）
├─ docs/
│  └─ dsh-plugin-protocol.md  # 实测 dsh 0.2.2-rc.1 插件协议摘录
├─ examples/
│  ├─ humanizer.patch.yml   # 挂载到 dsh profile 的 patch 示例
│  └─ demo-config.json      # 复现“因为→应位 / 中心→中兴”的演示配置
├─ src/
│  ├─ index.ts              # dsh 插件入口：name / inject / Config / apply
│  ├─ cli.ts                # 命令行
│  ├─ config.ts             # 配置默认值、校验、JSON 载入
│  ├─ ime.ts                # 词库、拼音、混淆音变体、IME 候选与点击模型
│  ├─ handslip.ts           # 邻键/重复/漏键/交换、标点、形近字表
│  ├─ planner.ts            # ErrorPlanner：为词/字/标点生成错误计划
│  ├─ streamer.ts           # TypoStreamer：feed()/flush()，前瞻缓冲，白名单
│  ├─ manifest.ts           # ErrorManifest 数据结构
│  ├─ pun/index.ts          # 谐音梗推荐
│  └─ core/index.ts         # 纯库出口
├─ tests/
│  ├─ humanizer.test.ts     # 核心 15 项
│  └─ plugin.test.ts        # dsh 插件契约 / 流转换 7 项
├─ package.json
└─ tsconfig.json
```

## 安装与构建

要求 Node.js ≥ 22（实测 v22.23.4，TypeScript 5.9.3，pinyin-pro 3.x）。

```bash
npm install
npm run build      # tsc -> lib/
npm test           # tsx --test tests/*.test.ts
```

## CLI 用法

```bash
# 1) 直接用默认配置（lookahead 前瞻、seed=42、错误率 1.2/100 字）
node lib/cli.js --text "因为中心真正重要。"

# 2) 自定义参数 / 配置文件 / JSON 输出
node lib/cli.js --text "因为中心真正重要。" --seed 42 --rate 2.5 --json
node lib/cli.js --file reply.txt --config my-config.json

# 3) 复现规格示例：因为→应位，中心→中兴
node lib/cli.js --text "因为中心真正重要。" --config examples/demo-config.json

# 4) 谐音梗建议
node lib/cli.js --text "因为中心真正重要，我们一起去公园散步吧。" --puns --max-puns 6
```

也可以 `npm link` 后使用 `typo-humanizer ...`，或 `npm run sim -- --text "..."`。

### 实际示例输出

**A. 角色扮演（`--seed 7 --rate 2.5`，约 65 字里 2 处手滑）**

```
surface: 笨蛋，今天辛苦啦。因为中心真正重要，所以我一直再这里陪着你，别忘了早点休息哦。明天也药开开心心的，我们一起去公园散步吧，晚安。
errors (2):
1. 在 -> 再 [candidate_click+click_order] zai->zai rank 1 -> 2 conf 0.78 | 候选误点+候选点击顺序误选
2. 要 -> 药 [homophone] yao->yao rank 1 -> 2 conf 0.69 | 同音字误用
```

**B. 规格目标（`--config examples/demo-config.json`，seed=2）**

```
surface: 应位中兴真正重要。
errors (2):
1. 因为 -> 应位 [habit+nasal+candidate_click] yinwei->yingwei rank 1 -> 3 conf 0.87 | 习惯字偏置+前后鼻音混淆+候选误点
2. 中心 -> 中兴 [nasal+candidate_click] zhongxin->zhongxing rank 1 -> 1 conf 0.78 | 前后鼻音混淆+候选误点
```

JSON 形式：

```json
{
  "surface": "应位中兴真正重要。",
  "errors": [
    {
      "target": "因为",
      "surface": "应位",
      "types": ["habit", "nasal", "candidate_click"],
      "pinyin": "yinwei->yingwei",
      "theoretical_rank": 1,
      "click_rank": 3,
      "reason": "习惯字偏置+前后鼻音混淆+候选误点",
      "confidence": 0.87
    },
    {
      "target": "中心",
      "surface": "中兴",
      "types": ["nasal", "candidate_click"],
      "pinyin": "zhongxin->zhongxing",
      "theoretical_rank": 1,
      "click_rank": 1,
      "reason": "前后鼻音混淆+候选误点",
      "confidence": 0.78
    }
  ]
}
```

**C. 谐音梗建议**

```
- [homophone] “因为”（yīn wèi）与“音位”（yīn wèi）同音，可作谐音双关。
- [homophone] “中心”（zhōng xīn）与“重心”（zhòng xīn）同音，可作谐音双关。
- [homophone] “中心”（zhōng xīn）与“忠心”（zhōng xīn）同音，可作谐音双关。
- [homophone] “真正”（zhēn zhèng）与“真证”（zhēn zhèng）同音，可作谐音双关。
- [homophone] “重要”（zhòng yào）与“中药”（zhòng yào）同音，可作谐音双关。
```

## 配置

默认值见 `src/config.ts` 的 `defaultConfig()`，JSON 覆盖示例：

```json
{
  "enabled": true,
  "seed": 42,
  "error_rate_per_100_chars": 1.2,
  "nasal_confusion_prob": 0.14,
  "flat_retroflex_prob": 0.08,
  "fuzzy_sound_prob": 0.05,
  "habit_word_prob": 0.10,
  "candidate_click_prob": 0.22,
  "hand_slip_prob": 0.08,
  "homophone_prob": 0.18,
  "punctuation_prob": 0.05,
  "self_correction_prob": 0.15,
  "lookahead_chars": 6,
  "lookahead_words": 2,
  "click_tau": 1.2,
  "first_candidate_weight": 1.25,
  "habit_boost": 4,
  "whitelist_patterns": ["https?://\\S+", "[A-Za-z0-9_]+", "\\d+"],
  "protected_words": ["张三丰"],
  "habit_words": { "因为": "应位" },
  "use_default_habits": true,
  "puns_enabled": true
}
```

| 字段 | 说明 |
| --- | --- |
| `error_rate_per_100_chars` | 每个“可变换字符”成为错误点的概率（`p = 1-(1-rate/100)^len`）。角色扮演默认 `1.2`，偏评测可用 `2.5`。`self_correction_prob` 会让一部分错误点不落地（前瞻拦截）。 |
| `*_prob` | 错误点命中后各策略的相对权重；为 0 即禁用。`punctuation_prob` 对标点是独立门控。 |
| `lookahead_chars` | 流式前瞻保留字符数（最小按 4 处理，保证 4 字词完整匹配）。 |
| `click_tau` / `first_candidate_weight` / `habit_boost` | 点击模型 `P(click=k) ∝ exp(-|k-anchor|/tau) * habit_weight[k]`；第一候选加权，习惯错词加权。 |
| `whitelist_patterns` | 正则白名单，命中内容原样透传。代码块（```/~~~）、行内代码、URL、ASCII、数字、`protected_words` 另有内建保护。 |
| `habit_words` | 长期固定误用表；默认合并 `data/habits.json`，`use_default_habits:false` 可关闭默认表。 |
| `puns_enabled` | 是否注册 `homophone_pun` 工具。 |

## 错误类型与 manifest

| `types` 取值 | 含义 |
| --- | --- |
| `nasal` | 前后鼻音混淆：in/ing、en/eng、an/ang、ian/iang、uan/uang |
| `flat_retroflex` | 平翘舌：z/zh、c/ch、s/sh |
| `fuzzy` | 模糊音：n/l、f/h |
| `candidate_click` | IME 候选误点（拼音对，点错候选） |
| `click_order` | 理论候选顺序与实际点击顺序不同 |
| `habit` | 习惯字偏置（长期固定错法） |
| `homophone` / `grammar_de` / `zai_zai` / `ji_yi` / `wei_mo` / `shape_similar` | 同音字、的/得/地、在/再、己/已、未/末、形近字 |
| `hand_slip_adjacent` / `hand_slip_repeat` / `hand_slip_missing` / `hand_slip_swap` | 邻键、重复按键、漏键、相邻交换 |
| `punctuation` / `cn_en_switch` | 标点全半角、中英文输入法未切换 |

每条 `ErrorEntry` 字段：`target, surface, types, pinyin, theoretical_rank, click_rank, reason, confidence`。

- `theoretical_rank`：正确词在**正确拼音**候选表中的 1-based 排名。
- `click_rank`：实际点击的词在**屏幕实际候选表**中的 1-based 排名；`0` 表示原始按键/标点（未走候选）。
- `confidence`：按 `types` 数量计算的确定性启发式值，仅用于排序/过滤参考，不是统计置信度。

## 作为 dsh 插件使用

插件入口 `lib/index.js`（源 `src/index.ts`）按 dsh 0.2.2-rc.1 的命名空间插件协议导出 `name / inject / Config / apply`，**没有 default export**。

### 挂载方式一：`--patch`（已验证）

```bash
dsh --profile headless --patch ./examples/humanizer.patch.yml --dump-config
```

`examples/humanizer.patch.yml`：

```yaml
- insert:
    - id: humanizer
      name: 'file:///F:/CODE/cuobiezi/lib/index.js'
      config:
        enabled: true
        seed: 42
        error_rate_per_100_chars: 1.2
```

### 挂载方式二：装进 profile（推荐日常使用）

```bash
# 1) 把本地包加入 profile（dsh 内部转调 pnpm）
dsh plugin --profile <你的profile> add file:F:/CODE/cuobiezi
# 2) 在该 profile 的 cordis.patch.yml 或 --patch 文件中加入一行
```

```yaml
- insert:
    - id: humanizer
      name: dsh-plugin-humanizer
      config:
        error_rate_per_100_chars: 1.2
        seed: 42
```

> 上文的 `file:` 安装与真实模型对话未在本机自动执行（避免消耗你的模型额度 / 改动现有 profile）；已用临时 `DSH_HOME` 验证了 `--dump-config` 组合与 `--dump-config-schema` 实际导入插件并读取 `Config`。

### 插件运行时行为

- **只拦截主对话请求**：`ctx.on('llm/stream', ...)` 中 `options.purpose !== undefined` 的辅助调用（会话标题、压缩等）直接 `next()` 透传。
- **只改文本块**：`text-delta` 经 `TypoStreamer.feed()` 输出新 delta；对应 `block-end` 的 `text` 被改写为“已发出 delta 的精确拼接”，保证流式显示、落盘消息和后续历史一致。`tool-call-delta`、`reasoning-delta` 及其他块原样透传。
- **delta-only 适配器**：没有 `block-end` 时，在 `finish` 之前 `flush()` 并补发剩余 `text-delta`。
- **seed**：配置 seed 与会话 id / 请求序号做一次 FNV 混合，同一会话内同一请求可复现，不同回合约有变化。
- **工具**：`homophone_pun` 只读，参数 `{ text, max_puns? }`，返回 `{ puns: [{original, pun, pinyin, kind, explanation}] }`。

## 流式与确定性设计

- `TypoStreamer.feed(chunk)` 返回当前可安全追加的文本增量，`flush()` 返回尾部；**只有 append，不撤回**。
- 前瞻：中文处理前要求后面还留有 `max(4, lookahead_chars)` 个字符，否则等待下一块；短回复在 `flush()` 时一次性吐出（dsh 中即 `block-end`/`finish` 时）。
- 所有随机性由 `deriveRng(seed, 'u', unitIndex, purpose)` 派生：同一输入无论怎样切 chunk，分词、错误位置、候选选择、manifest 都完全一致（测试覆盖）。
- 白名单原子原样透传；围栏代码块（``` 或 ~~~）在行首识别，整块复制；行内代码、URL、ASCII 词、数字、`protected_words` 同样跳过。
- `self_correction_prob` 在纯文本输出侧的含义是：**前瞻阶段把这次错误拦截掉，直接输出正确文本**，不会出现“先错后删”。

## 已知限制

- 这是**输出侧**方案：模型自身生成的 token 未被约束，后处理后的文本会成为会话历史的一部分；若需完全不影响历史，请在 UI 展示层做二次处理。
- 内置词库约 250 词 + 常用汉字，覆盖日常对话；非常用词退回单字级错误，生僻词/专业术语建议加 `protected_words`。
- 行内代码按反引号配对识别；不成对的代码样文本会被当作普通字符。
- `edit_events`（append/backspace/replace/commit）没有实现：`llm/stream` 协议是只追加的，撤回式的编辑事件与“不干扰模型输出”的目标冲突，因此改为前瞻拦截。
- 未做真实模型端到端调用验证；插件加载、流转换、工具执行由单测 + `dsh --dump-config-schema` 验证。

## dsh 插件协议速览

详见 [`docs/dsh-plugin-protocol.md`](docs/dsh-plugin-protocol.md)（基于本机 dsh 0.2.2-rc.1 的包与源码实测）。

## 测试覆盖

`npm test`：22 项全部通过。覆盖前后鼻音、平翘舌、模糊音、同音/形近字与的得地/在再/己已/未末、习惯字、候选点击与点击分布、邻键/重复/漏键/交换手误、标点与中英文切换、白名单、seed 复现与分块无关、前瞻流式不撤回、长文本错误率、谐音梗、插件导出形态、`llm/stream` 过滤与 `block-end` 重写、delta-only 流。
