# dsh-plugin-humanizer

> 给 DeepSeek Harness（`dsh`）的回复加一点「人味儿」的插件：模型照常说它的话，你看到的却是像人打出来的字——偶尔打错、偶尔同音字点歪、偶尔把成语写成同音别字。再附赠一个只读的谐音梗工具。
>
> 有两种做法：默认的 **display 模式**在浏览器展示层事后替换（不碰历史，可切回原文）；可选开启的 **native 模式**让模型自己读到提示词、调用工具，主观地写出带手滑的回复（会写进会话历史，需显式开启）。

## 为什么叫 humanizer

这名字是冲着 `tokenizer` 来的。

- **tokenizer** 是「切词的」：把一句话切成 token 喂给模型；
- **humanizer** 是「装人的」：把模型吐出来的 token 重新装回一个人打字的样子。

一个负责拆，一个负责装回去，刚好凑成一对。中文里也可以叫它「人味儿器」：不生产内容，只负责在你看它的最后一步，把已经生成好的文字稍微「手滑」一下。

所以默认的 display 模式守着一句话：**不动模型，只动你眼前看到的那一层。** 而 native 模式反过来——直接教模型自己演。

**display 模式（默认）的流程：**

```
模型输出（原文）──▶ 浏览器渲染层 humanizer ──▶ 你看到的「转化文」
      │                    │
      │                    └─ 只在界面副本上替换，可随时切回「原文」对照
      └─ 会话历史 / KV Cache / 下一轮请求：始终是干净原文
```

**display 模式不碰模型，也不碰会话记录。** 提示词、模型请求、流式输出、`session` 事件、历史消息全部保持模型原文；错字只存在于浏览器渲染层——通过替换 Chat 的助手消息渲染器，在**界面副本**上做有界、可复现、低概率的表面替换。因此：

- 会话历史与模型上下文仍是干净原文 → **不会破坏上一轮回复的 KV Cache 前缀命中率**；
- 每条回复上方有 **`转化文` / `原文`** 切换按钮，随时对照、复制或验证原文；
- 错误由插件受控注入，固定 seed 同输入同输出，全部可解释（types / 拼音 / 候选排名 / 原因 / confidence）。

另外保留 `homophone_pun` 工具：给出同音 / 近音谐音梗候选与解释，用于玩梗或辅助理解，只读不改任何消息。

## 两种模式：display 与 native

| 模式 | 谁在写错字 | 会话历史 / KV Cache | 原文对照 | 适合 |
| --- | --- | --- | --- | --- |
| `display`（默认） | 浏览器展示层替换界面副本 | 干净原文，前缀命中率不受影响 | 每条回复顶部 `转化文 / 原文` | 角色扮演、怕污染上下文 |
| `native`（显式开启） | 模型自己按系统提示词 + 工具写 | 错字会写进会话历史，KV Cache 会变 | 没有展示层替换，看到的就是模型原文 | 想让模型真正「自己说人话」 |

开启 native 模式：

```bash
node scripts/install.mjs --profile web --mode native --rate 2.5 --puns on
# 或手动在 config.json 写 "mode": "native" 后 npm run build
```

native 模式做了三件事：

- **系统提示词人设**：宿主注册 section `humanizer:native-persona`（order 300，`interpolate: false`），按当前配置生成——错字率、常见手滑类型、口语感、成语门槛、保护词、是否可调 `homophone_pun` / `humanize_plan`；`native_prompt` 可追加自定义人设。
- **`humanize_plan` 工具**：模型可以把草稿交给确定性规划器，拿到带手滑的参考版本 + manifest，再自行取舍后输出。
- **展示层让位**：native 模式下浏览器端不再替换渲染器、不二次注入，避免双重错字。

> native 模式会真的改动模型输出与会话历史（这是它「不假装」的代价），所以默认关闭；`mode` 仍是 `display` 时行为与之前完全一致。

> 仅用于测试、教学、输入法模拟与错别字检测评测；不得用于伪造证据、诈骗、冒充他人或绕过审核。

**目录**：[为什么叫 humanizer](#为什么叫-humanizer) · [两种模式](#两种模式display-与-native) · [一键安装](#一键安装--交给-agent-部署) · [两个目标](#两个目标) · [目录结构](#目录结构) · [安装与构建](#安装与构建) · [在 dsh 中启用](#在-dsh-中启用) · [前端展示层行为](#前端展示层行为) · [配置](#配置) · [词库扩充](#词库扩充) · [CLI 用法](#cli-用法) · [错误类型覆盖](#错误类型覆盖) · [路线图](#路线图接下来怎么让它更像人) · [测试结果](#测试结果) · [设计约束与限制](#设计约束与限制) · [许可证](#许可证)

---

## 一键安装 / 交给 Agent 部署

### 复制给 Agent（推荐）

把下面这段话丢给你的 AI Agent（WorkBuddy / Claude Code / 任意能执行命令的 Agent），它自己会去读仓库里的部署指南：

```text
帮我装一下 dsh-plugin-humanizer 这个 DeepSeek Harness 插件，仓库在 https://github.com/BoHuYeShan/dsh-plugin-humanizer 。
先看仓库根目录的 AGENTS.md，按里面的步骤来；动手之前先问我两件事：每 100 字想打错几个字（错字概率），以及要不要开谐音判断（homophone_pun）。
装完告诉我怎么生效、怎么回滚。
```

Agent 读完 [`AGENTS.md`](./AGENTS.md) 会照做：检查 node / dsh 环境和可用 profile、判断有没有装过、用提问工具问你那两个问题，然后跑 `scripts/install.mjs` 完成配置、构建、写入 profile 并校验，最后按模板汇报结果和回滚命令。

### 自己一条命令

```bash
git clone https://github.com/BoHuYeShan/dsh-plugin-humanizer.git
cd dsh-plugin-humanizer
npm install
node scripts/install.mjs --profile web --rate 2.5 --puns on
```

脚本会：更新 `config.json` → 重新构建（配置内联进 `lib/client.js`）→ 往 `$DSH_HOME/profiles/<profile>/cordis.patch.yml` 写入带注释标记的受管块（幂等，保留其它插件）→ 用 `dsh --profile <profile> --dump-config` 校验。完成后重启 `dsh web` 并刷新页面即可。

交互模式（终端里依次询问错字概率、谐音判断、谐音占比）：

```bash
node scripts/install.mjs --profile web --interactive
```

常用参数：

| 参数 | 说明 |
| --- | --- |
| `--profile <name>` | 目标 dsh profile，默认 `web` |
| `--rate <n>` | 每 100 字错字概率 `error_rate_per_100_chars`（0 关闭 / 1.2 轻度 / 2.5 标准 / 5 明显） |
| `--puns on\|off` | 是否启用谐音判断 `homophone_pun`（关闭时同时把 `homophone_prob` 置 0） |
| `--homophone-prob <0~1>` | 谐音/近音类错误占比，默认 `0.18` |
| `--idiom-prob <0~1>` | 完整成语出现时的错字门槛，默认 `0.35` |
| `--view surface\|original` | 浏览器默认视图（转化文 / 原文） |
| `--seed <n>` | 随机种子，默认 `42` |
| `--dry-run` / `--json` | 只预览不落盘 / 输出机器可读汇总 |
| `--uninstall` | 从 profile 移除受管块（回滚） |

> 也可以手动挂载：`dsh --profile my-profile --patch ./examples/humanizer.patch.yml`（见下方「在 dsh 中启用」）。

---

## 两个目标

| 目标 | 做法 | 入口 |
| --- | --- | --- |
| 角色扮演更像真人 | 浏览器展示层对助手正文做概率化表面替换；默认每 100 字约 2.5 个错误点，可配置 | `lib/client.js`（dsh Web Client 插件） |
| 谐音梗辅助理解 | 找同音 / 近音替代并生成解释，只读不改原文 | `homophone_pun` 工具 / CLI `--puns` |

## 目录结构

```
.
├─ AGENTS.md                   # 给 AI Agent 的部署/配置指南（提问清单、一键命令、验证与汇报模板）
├─ CHANGELOG.md                # 版本变更记录（0.1 → 0.3）
├─ LICENSE                     # MIT 许可证
├─ ROADMAP.md                  # 路线图：后续版本要加哪些「更像人」的功能
├─ config.json                 # 运行时配置（内联进前端 bundle；CLI 也直接可用）
├─ data/
│  ├─ lexicon.json             # 词库：1314 个常用词/干扰词 + 1492 个常用字（运行时 pinyin-pro 算拼音）
│  ├─ idioms.json              # 成语语境表：正确成语 -> 误写形式（仅完整成语出现时触发）
│  └─ habits.json              # 默认习惯字偏置表（因为→应位、中心→中兴…）
├─ docs/
│  └─ dsh-plugin-protocol.md   # 实测 dsh 0.2.2-rc.1 插件 / 前端协议摘录
├─ examples/
│  ├─ humanizer.patch.yml      # 挂载到 dsh profile 的 patch 示例
│  ├─ preferences-config.json  # 复现“因为→应位 / 中心→中兴”的偏好配置
│  ├─ idiom-config.json        # 只启用成语语境触发的演示配置
│  └─ demo-config.json         # 旧的演示配置（兼容保留）
├─ scripts/
│  ├─ install.mjs              # 一键部署：改配置 + 构建 + 写入 dsh profile + 校验（--interactive 问答概率/谐音）
│  ├─ gen-data.mjs             # data/*.json + config.json -> src/generated/data.ts（浏览器安全）
│  ├─ expand-lexicon.mjs       # 幂等扩充词库（可重复运行）
│  └─ build-client.mjs         # esbuild 打包 lib/client.js（__ModuleLoader__ 格式）
├─ src/
│  ├─ index.ts                 # dsh 宿主入口：name / inject / Config / apply（谐音工具；native 模式注册系统提示词与 humanize_plan，不监听 llm/stream）
│  ├─ native.ts                # native 模式提示词构造（系统提示词 section 文案）
│  ├─ client/index.tsx         # 前端展示层：替换 assistant-step 渲染器 + 原文/转化文切换（native 模式自动让位）
│  ├─ generated/data.ts        # 自动生成：LEXICON_DATA / DEFAULT_HABITS / IDIOM_DATA / RUNTIME_CONFIG
│  ├─ cli.ts                   # 命令行（--view surface|original|both）
│  ├─ config.ts                # 配置默认值、校验（含 replacement_preferences / default_view）
│  ├─ config-node.ts           # Node 专用：loadConfigFile
│  ├─ ime.ts                   # 词库、拼音、混淆音变体、IME 候选与点击模型
│  ├─ handslip.ts              # 邻键/重复/漏键/交换、标点、形近字表
│  ├─ planner.ts               # ErrorPlanner：错误计划 + 概率替换偏好 + 成语语境触发
│  ├─ streamer.ts              # TypoStreamer：feed()/flush()，前瞻缓冲，白名单，成语整词匹配；humanizeForDisplay
│  ├─ manifest.ts              # ErrorManifest 数据结构
│  ├─ pun/index.ts             # 谐音梗推荐
│  └─ core/index.ts            # 纯库出口（浏览器安全）
├─ tests/
│  ├─ humanizer.test.ts        # 核心行为 15 项
│  ├─ plugin.test.ts           # 宿主契约 7 项（含 native 提示词与 humanize_plan）
│  ├─ display.test.ts          # 偏好/词库/候选顺序/前端 bundle 15 项（含 mode 解析与 native 让位）
│  ├─ idiom.test.ts            # 成语语境触发 7 项
│  └─ install.test.ts          # 一键部署脚本（幂等/参数/交互/卸载/dry-run）与 AGENTS.md 文档检查
├─ package.json
└─ tsconfig.json
```

## 安装与构建

要求 Node.js ≥ 22（实测 v22.23.4）。

```bash
npm install
npm run build      # gen-data -> tsc (lib/*.js) -> esbuild (lib/client.js)
npm test           # gen-data -> tsx --test tests/*.test.ts（54 项）
```

`npm run build` 会做三件事：

1. 读取 `data/lexicon.json`、`data/habits.json` 与根目录 `config.json`，生成 `src/generated/data.ts`（核心引擎不再依赖 `node:fs`，可整体跑在浏览器里）；
2. 用 `tsc` 输出宿主侧 `lib/index.js`、CLI 等；
3. 用 `esbuild` 把 `src/client/index.tsx` + 引擎 + 词库 + 配置 + pinyin-pro 打成 `lib/client.js`（`window.__ModuleLoader__.load({ id, factory })` 格式；`react`、`react/jsx-runtime`、`@deepseek-ai/dsh-client-ui-primitives` 作为共享基座保持 external）。

> **前端配置是构建期内联的**：改 `config.json`（或指定 `node scripts/build-client.mjs --config my-config.json`）后要重新 `npm run build` / `npm run build:client`，再刷新 dsh Web 页面才会生效。

## 在 dsh 中启用

推荐直接用 `scripts/install.mjs`（见上文「一键安装」），它会自动改配置、重建并写入 profile 的 `cordis.patch.yml`。想手动来也可以：

```bash
# 1) 临时挂载（不改 profile 文件；先把示例 patch 里的 <REPO> 换成本仓库的绝对路径）
dsh --profile my-profile --patch ./examples/humanizer.patch.yml
# 2) 或安装进 profile 后在 profile 的 cordis.patch.yml 里引用包名 dsh-plugin-humanizer
# 3) 回滚一键部署：node scripts/install.mjs --profile <name> --uninstall
```

- **宿主端**提供配置 schema 与 `homophone_pun` 工具，**不订阅 `llm/stream`**；`mode: "native"` 时额外注册系统提示词 section `humanizer:native-persona` 与 `humanize_plan` 工具。display 模式下模型输出和会话日志原样保存。
- **浏览器端**由 dsh 的客户端模块系统按 `package.json` 的 `dsh.client`（`platform: "web"`）自动扫描并加载 `lib/client.js`；它向 `conversation.chat.node` 插槽注册 `key: "assistant-step"`、`priority: -100`，遮蔽官方的助手节点渲染器。
- 打开 dsh Web GUI 后，每条助手回复顶部会出现 `转化文 | 原文` 小切换条；默认视图由 `config.json` 的 `default_view` 决定（`surface` 或 `original`）。

## 前端展示层行为

- **只改显示**：渲染时对每个文本块调用 `humanizeText(block.text, cfg, '<节点key>#<块index>')`，得到界面副本；会话事件、复制到会话历史的文本、下一轮发给模型的消息都还是原文。
- **原文可对照**：`转化文` / `原文` 按钮本地切换，`转化文` 模式下显示“界面注入 N 处”；对话内代码块、行内代码、URL、ASCII、数字、`protected_words` 不参与替换。
- **稳定复现**：每条消息的 seedKey 由节点 key 派生，重渲染 / 切换视图 / 流式增量不会改变已显示的错字位置（规划只依赖 `(seed, 文本单元序号)`）。
- **推理内容**：思考块始终显示原文（不注入错字），折叠时不额外展开。

## 配置

`config.json` 示例（节选）：

```json
{
  "enabled": true,
  "seed": 42,
  "error_rate_per_100_chars": 2.5,
  "nasal_confusion_prob": 0.15,
  "flat_retroflex_prob": 0.08,
  "fuzzy_sound_prob": 0.05,
  "habit_word_prob": 0.10,
  "candidate_click_prob": 0.20,
  "hand_slip_prob": 0.08,
  "homophone_prob": 0.18,
  "punctuation_prob": 0.05,
  "idiom_typo_prob": 0.35,
  "self_correction_prob": 0.05,
  "lookahead_chars": 6,
  "lookahead_words": 2,
  "click_tau": 1.2,
  "first_candidate_weight": 1.25,
  "habit_boost": 4,
  "use_default_habits": true,
  "default_view": "surface",
  "mode": "display",
  "native_prompt": "",
  "protected_words": [],
  "replacement_preferences": [
    { "target": "因为", "surface": "应位", "prob": 0.35, "types": ["habit", "nasal", "candidate_click"] },
    { "target": "中心", "surface": "中兴", "prob": 0.25, "types": ["nasal", "candidate_click"] },
    { "target": "已经", "surface": "以经", "prob": 0.5, "types": ["homophone", "habit"] }
  ]
}
```

### 概率替换偏好 `replacement_preferences`

- `target`：命中的正确词/字；`surface`：要替换成的表面形式；`prob`（0..1，默认 1）：该偏好在错误点被选中的概率；`types`（可选）：显式错误类型标签，缺省时自动推断为 `preference` + 拼音差异类型（nasal / flat_retroflex / fuzzy / homophone）。
- 同一 `target` 配多条时按 `prob` 加权抽取；`prob` 之和小于 1 的剩余概率留给常规策略（混淆音、候选误点、手误等）。
- 偏好只在“错误点”触发——仍受 `error_rate_per_100_chars`、`self_correction_prob` 与白名单约束，不会把每处都改掉。
- 例：`examples/preferences-config.json` 把错误率拉满并只启用偏好，可稳定复现规格示例：

```bash
node lib/cli.js --text "因为中心真正重要。" --config examples/preferences-config.json --view both
# original: 因为中心真正重要。
# surface: 应位中兴真正重要。
# 1. 因为 -> 应位 [habit+nasal+candidate_click] yinwei->yingwei rank 1 -> 3 | 习惯字偏置+前后鼻音混淆+候选误点
# 2. 中心 -> 中兴 [nasal+candidate_click] zhongxin->zhongxing rank 1 -> 1 | 前后鼻音混淆+候选误点
```

### 成语语境触发 `idiom_typo_prob`

- 词表在 `data/idioms.json`：`正确成语 -> [误写形式…]`（如 `"按部就班": ["按步就班"]`），当前 53 条，全部误写形式同时在词库中作为低频率候选。
- 流式器在中文文本处**先做整词成语匹配**：只有完整成语（如“按部就班”）出现时才把它作为一个整体单元交给 `ErrorPlanner.planIdiom`，按 `error_rate_per_100_chars` × `idiom_typo_prob` 决定是否注入；注入时整条成语一次性替换，manifest 的 `target`/`surface` 是完整成语，`types` 含 `idiom` + `homophone`，原因显示“成语语境误用+同音字误用”。
- **不完整不触发**：“按部就”“按部就学”“按步就班”都不会命中成语规则；成语未命中时整词原样输出，不会再被通用单字/词策略拆开注入。流式前瞻会等成语收齐（`feed` 可能先不输出），`flush` 时若仍不完整则按普通文本处理。
- 仍受 `error_rate_per_100_chars`、`self_correction_prob`、`protected_words`、代码块/行内代码白名单约束；`idiom_typo_prob: 0` 可关闭。
- 示例：

```bash
node lib/cli.js --text "做事要按部就班，不能急于求成。" --config examples/idiom-config.json --view both
# original: 做事要按部就班，不能急于求成。
# surface:  做事要按步就班，不能急于求成。
# 1. 按部就班 -> 按步就班 [idiom+homophone] anbujiuban->anbujiuban rank 1 -> 2 | 成语语境误用+同音字误用
node lib/cli.js --text "按部就" --config examples/idiom-config.json --view both   # 不完整：原样输出，0 错误
```

## 词库扩充

`data/lexicon.json` 现有 **1314 个词**（249 → 575 → 1062 → 1314）+ **1492 个常用字**，新增内容包括：

- 日常/角色扮演词汇：想念、撒娇、外卖、奶茶、耳机、加班、健身房、失眠、彩虹、围巾、追剧、弹幕、演唱会等；
- 前后鼻音/平翘舌/边鼻音对比词对（可被混淆音变体命中）：跟随→更随、真实→正式、分子→疯子、信服→幸福、金鱼→鲸鱼、尽头→镜头、出身→出生、印象→映象、临时→零时、女客→旅客、资源→支援、私人→诗人、木材→木柴、按部就班→按步就班、再接再厉→再接再励等；
- 成语与常见同音误用（源自公开错别字清单）：黯然失色、别出心裁、变本加厉、不假思索、沧海桑田、汗流浃背、金碧辉煌、老奸巨猾、伶牙俐齿、寥寥无几、流芳百世、一筹莫展、自暴自弃、甘拜下风、精粹/精萃、度假/渡假等；
- 街头招牌与书面易错词：安装/按装、盒饭/合饭、鸡蛋/鸡旦、大排档/大排挡、番茄/蕃茄、鱼丸/鱼园、装潢/装璜、家具/家俱、打蜡/打腊、零售/另售、充气/冲气、部署/布署、坐落/座落、即使/既使、既然/即然、迅速/讯速、具备/俱备、辩论/辨论等；
- 刻意加入的同音/近音/形近干扰项：朋友/盆友、视频/视屏、包子/抱子、薯片/数片、健身房/健身防、熬夜/傲夜、快递/快弟、屏幕/平幕、键盘/建盘、停车场/停车厂、火车站/火车战等。
- 补充 281 个生活类常用单字（食物、身体、动物、动作、语气词），只追加在字表末尾，不影响原有单字候选顺序。

候选按频率排序，目标词通常排第一，干扰项排其后，因此候选误点、前后鼻音等统计更接近真实输入法。所有扩充都写在 `scripts/expand-lexicon.mjs`（幂等），改后执行 `node scripts/expand-lexicon.mjs && npm run build` 即可同步词库、生成数据并重打前端 bundle。

```bash
node scripts/expand-lexicon.mjs   # 幂等合并新增词表（改脚本里的 additions 即可继续加词）
npm run gen                       # 同步 src/generated/data.ts
```

## CLI 用法

```bash
node lib/cli.js --text "因为中心真正重要，我们一起去公园散步吧。" --config config.json
node lib/cli.js --text "因为中心真正重要。" --config examples/preferences-config.json --view both
node lib/cli.js --text "因为中心真正重要。" --view original
node lib/cli.js --text "因为中心真正重要。" --view original --json   # {original, surface, view, errors}
node lib/cli.js --text "因为中心真正重要，我们一起去公园散步吧。" --puns
node lib/cli.js --text "做事要按部就班，不能急于求成。" --config examples/idiom-config.json --view both
```

默认配置 `seed=1` 的角色扮演示例（`error_rate_per_100_chars=2.5`）：

```
surface: 笨蛋，今天心苦啦。因为中心真正重要，所以我一直在这里陪着你，别忘了早点休息哦。明天也要开开心心的，我们一起去公园散步吧，晚安。
```

（`辛苦→心苦`、`重要→中药` 等，均为界面/CLI 的表面输出。）

## 错误类型覆盖

| 类型 | 示例 |
| --- | --- |
| 传统错别字 / 同音字 | 重要→中药、零食→零时、辛苦→心苦 |
| 形近与教学对 | 的/得/地、在/再、己/已、未/末 |
| 前后鼻音 | 因为 yinwei→yingwei、中心 zhongxin→zhongxing、担心→当心、朋友→盆友 |
| 平翘舌 | 真正 zhēnzhèng 平翘舌候选、z/zh c/ch s/sh |
| 模糊音 | 你 ni→li、放松 fangsong↔hangsong 等 n/l、f/h |
| 输入法候选误选 / 点击顺序 | 正确拼音下点错第 k 个候选，`P(click=k) ∝ exp(-|k-anchor|/tau) * habit_weight` |
| 习惯字偏置 | habit_words + `habit_boost` 提升候选权重 |
| 概率替换偏好 | `replacement_preferences`（新增） |
| 手误 | 邻键、重复、漏键、相邻交换、中英文切换 |
| 标点 / 中英文切换 | 全角→半角、错标点 |
| 成语语境误用 | 仅完整成语出现时触发（`data/idioms.json` + `idiom_typo_prob`），如 按部就班→按步就班 |
| 谐音梗 | `homophone_pun` / `--puns` 输出同音、近音候选 + 解释 |

## 路线图：接下来怎么让它更像人

完整路线图在 [`ROADMAP.md`](./ROADMAP.md)，这里放一页速览。分两条路线：**展示层「事后替换」**（现在的主力，确定性、可复现、不碰历史）和 **模型原生「主观演绎」**（让模型自己带着人设提示词或调用工具去演，更自然但会写进历史、影响 KV Cache，必须显式开启）。

- ✅ **v0.3 已有**：展示层注入、原文/转化文切换、混淆音/候选误点/习惯字/手误、概率替换偏好、成语语境触发、谐音梗工具、一键部署。
- 🗓 **v0.4 输入法化 UI**：点错字弹候选气泡、一键纠正/还原、复制原文；输入侧镜像（默认关闭、仅本地）。
- 🗓 **v0.5 外部设置面板**：Web 设置页里可视化调参、实时预览、预设方案，探索保存即生效。
- 🗓 **v0.6 谐音梗 + 梗指南 + 梗百科**：`homophone_pun` 升级，新增 `meme_guide` / `meme_wiki` 工具与词条，只读不改原文。
- 🗓 **v0.7 导入导出配置**：导出/导入 JSON 或分享码、版本迁移、导入前预览 diff。
- 🚧 **v0.8 模型原生「主观演绎」**：提示词人设 + `humanize_plan` 工具已实现（`--mode native` 开启）；native/display 混合模式与对比评测待做，默认仍关闭。
- 🗓 **v0.9 像人说话**：打字节奏、口语层、角色打字指纹、语境调节、方言口音、更像真实输入法的错误。
- 💡 **v1.0 工程与生态**：更细的渲染接入、独立核心库、评测体系、安全保护、性能与国际化。

> 路线图是愿望清单，不是承诺。细节、两条路线的取舍和「明确不做的事」见 [`ROADMAP.md`](./ROADMAP.md)。

## 测试结果

```
npm test
# tests 54
# pass 54
# fail 0
```

覆盖：前后鼻音、平翘舌、模糊音、的/得/地、在/再、己/已、未/末、习惯字、候选点击分布、邻键/重复/漏键/交换、标点切换、白名单（代码块/行内代码/URL/ASCII/数字/人名）、seed 复现与分块无关、前瞻流式不撤回、长文本错误率、谐音梗、**替换偏好（类型推断、概率命中率、与常规策略竞争、错误点与白名单约束）**、**default_view 校验**、**mode 解析（display/native）与 native 模式下展示层让位**、**词库/生成数据同步与扩充项存在性**、**扩充词与干扰项的候选排序**、**成语语境触发（完整成语替换与 manifest、不完整/近似不触发、句中多成语、概率与自纠门控、保护词与行内代码、流式等待与分块一致、命中率）**、**客户端 bundle 加载（假 `__ModuleLoader__` + React SSR）：注册 `assistant-step`、priority<0、不重复声明子插槽、默认渲染转化文并输出原文/转化文按钮、`groupPart` 分组**、**一键部署脚本 `scripts/install.mjs`（配置更新、受管块写入、幂等去重、保留其它插件条目、卸载还原 `[]`、dry-run 不落盘、交互问答概率/谐音、缺 profile 报错）与 `AGENTS.md`/README 文档检查**、**native 模式（系统提示词 section 内容、humanize_plan 工具输出与确定性、puns 关闭时只注册 planner、rate=0 不改文本）**。

另用临时 `DSH_HOME` 验证过真实 `dsh --dump-config-schema` 能导入宿主插件并读取 `replacement_preferences`、`default_view`、`mode`、`native_prompt` 等字段。

## 设计约束与限制

- **native 模式会改动模型输出与会话历史**：这是「不假装」的代价——错字由模型自己写出来，会进入 `session` 事件、改变 KV Cache 前缀，结果也不像展示层那样逐字可复现；默认关闭，配置里显式写 `"mode": "native"`（或 `install.mjs --mode native`）才生效，展示层在该模式下自动让位。
- **display 模式仅处展示层**：如果用户复制的是渲染后的文字，复制到的是转化文；需要原文时切到 `原文` 或从会话记录/导出日志取（会话记录始终是原文）。
- **有意不提供 `edit_events`（回退修正）**：展示层只做确定性替换；`self_correction_prob` 在前瞻阶段拦截错误，不输出再撤回。
- **遮蔽整个 `assistant-step` 节点渲染器**：dsh 的 slot 机制只允许同 key 低优先级替换、不允许“包装”，且子插槽只能由官方条目声明。因此替换后的消息不再渲染图片附件块、文件提及链接菜单与选区手势交互；推理块以简易 `<details>` 呈现。文本正文、流式输出、分组（`groupPart`）与错误注入均正常。
- **前端配置为构建期内联**：dsh 客户端插件加载器不向客户端条目传入宿主行配置，所以改配置后要重新构建前端 bundle（宿主 schema 仍保留全部字段，CLI 与 schema 校验使用同一份 JSON）。
- 词库 1314 词 + 1492 字，生僻词、专业术语、人名地名仍建议放进 `protected_words` 或补充进 `scripts/expand-lexicon.mjs`。
- 仅处展示层：如果用户复制的是渲染后的文字，复制到的是转化文；需要原文时切到 `原文` 或从会话记录/导出日志取（会话记录始终是原文）。
- 之前的 Python 版本尝试与本插件无关；当前实现不依赖 pypinyin，若环境里残留可执行 `pip uninstall pypinyin` 清理。

## 许可证

[MIT](./LICENSE) © 2026 BOHUYESHAN-APB

版本变更见 [CHANGELOG.md](./CHANGELOG.md)。
