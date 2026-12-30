# AGENTS.md — dsh-plugin-humanizer 部署与配置指南（给 AI Agent 阅读）

本文件面向执行部署的 AI Agent。人类用户也可以照着命令直接复制运行。

**一句话**：这是一个 DeepSeek Harness（`dsh`）插件——在**浏览器展示层**给助手回复注入概率化错别字（更像真人打字），并附赠只读的**谐音梗判断**工具；还提供可选的 **native 模式**，让模型自己读系统提示词、调用 `humanize_plan` 工具来写带手滑的回复（会写进会话历史）。display 模式**不碰模型、不碰提示词、不碰会话记录、不碰 `llm/stream`**，因此不会污染 KV Cache 前缀。

---

## 0. 你的任务

把本仓库（`<REPO>`，即本文件所在目录）安装进用户的 `dsh` profile，并且**先向用户确认两件事**：

1. **错字概率**：`error_rate_per_100_chars`（每 100 个可改字符注入多少错误点）
2. **谐音判断**：是否启用 `homophone_pun`（谐音/近音梗辅助与解释），以及谐音类错误占比 `homophone_prob`

确认之后用一条命令完成：写配置 → 重新构建（配置会内联进前端 bundle）→ 往 profile 写入受管 patch 块 → 用 `dsh --dump-config` 校验。

## 1. 硬约束（必须遵守）

- **只改展示层**。不要为了让错字“真的出现在历史里”而新增 `llm/stream` 监听或改写流式输出——`src/index.ts` 的宿主半侧只允许注册配置 schema 和 `homophone_pun` 工具。
- 不要手改 `src/generated/data.ts`、`lib/`（都是构建产物，由 `npm run build` 生成）。
- 不要把配置只写进 `config.json` 而不重建：浏览器端配置是**构建期内联**的，必须执行 `npm run build`（`scripts/install.mjs` 默认会做）。
- 不要修改 `data/lexicon.json` 里 `因为 / 应位 / 中心 / 中兴 / 真正 / 重要` 等关键候选的频率，否则示例与测试会漂移。
- 写用户目录（`~/.dsh/profiles/<profile>/cordis.patch.yml`）前，默认先 `--dry-run` 预览；不要删除该文件里其他插件的条目。
- 不推送 GitHub、不改 git remote，除非用户明确要求。
- 仅用于测试、教学、输入法模拟与错别字检测评测；不得用于伪造证据、诈骗、冒充他人或绕过审核。

## 2. 环境检查

```bash
# 在仓库根目录执行
node --version            # 需要 >= 22
dsh --version             # 需要 0.2.2-rc.1 系列
ls "$DSH_HOME/profiles" 2>/dev/null || ls ~/.dsh/profiles   # 找可用的 profile（通常有 web / desktop / dsh-tui）
test -f lib/index.js && test -f lib/client.js && echo built || echo need-build
```

- 若 `node_modules/` 不存在：`npm install`。
- 若没有可用的 Web profile：先用 `DSH_HOME="$HOME/.dsh" dsh --profile web --dump-config` 让官方 `web` profile 在 `$DSH_HOME/profiles/web/` 初始化（`web` 才有浏览器展示层；`headless` / `tui` 看不到前端注入效果）；自定义 profile 用 `dsh --profile <name> --from-default-profile web --dump-config`（注意：`--profile web --from-default-profile web` 会被 dsh 拒绝，因为 `web` 是内置模板名）。
- profile 目录位置：`$DSH_HOME/profiles/<name>/`，`DSH_HOME` 未设置时默认 `~/.dsh`。
- **检查是否已装过**：在目标 profile 的 `cordis.patch.yml` 里搜 `dsh-plugin-humanizer` 或 `id: humanizer`。脚本写入的块有固定注释标记 `# >>> dsh-plugin-humanizer ... >>>` / `# <<< dsh-plugin-humanizer <<<`，重复执行是幂等的。

## 3. 必须向用户提问

**先问再做。** 用你的提问工具（或直接对话）一次问清下面两项，不要替用户随便选：

> 部署 dsh-plugin-humanizer 前想确认两点：
> 1）**错字概率**：每 100 个字注入多少处错字？
>    - 轻度 1.2（偶尔打错，接近真人）
>    - 标准 2.5（默认推荐）
>    - 明显 5（错误较多，适合测试检测器）
>    - 关闭 0 / 自定义（0~10 任意数字）
> 2）**谐音判断**：是否启用 `homophone_pun` 谐音梗辅助（同音/近音梗候选 + 解释）？
>    - 开启（默认）：谐音类错误占错误点比例默认 0.18，可另给 0~1 的自定义值
>    - 关闭：不注册该工具，且 `homophone_prob = 0`
> （可选）3）**运行模式** `mode`：默认 `display`（展示层事后替换，不写历史、可切原文）；`native`（模型按系统提示词自己写，会写进会话历史并改变 KV Cache）——用户没提就保持 `display`。
> （可选）4）默认显示「转化文」还是「原文」？默认 `转化文`（仅 display 模式有效）。

如果用户没有明确回答其中某项，用默认值并**在汇报里写明用了默认值**。

## 4. 一键部署

把用户答案映射成参数，运行：

```bash
cd <REPO>
node scripts/install.mjs --profile <profile> --rate <错字概率> --puns <on|off>
# 想开启模型原生模式（会写进会话历史）：     --mode native
# 谐音占比不是默认 0.18 时追加：            --homophone-prob <0~1>
# 想默认显示原文：                          --view original
# 想改成语错误门槛（默认 0.35）：            --idiom-prob <0~1>
# 想固定随机种子（默认 42）：                --seed <整数>
```

示例：

```bash
node scripts/install.mjs --profile web --rate 2.5 --puns on
node scripts/install.mjs --profile web --rate 1.2 --puns off
node scripts/install.mjs --profile web --rate 2.5 --puns on --mode native   # 模型自己写错字
node scripts/install.mjs --profile web --interactive      # 终端里交互问答这两项
```

脚本会依次：① 更新 `config.json` → ② `npm run build`（gen-data + tsc + 打包 `lib/client.js`）→ ③ 把受管 `- insert: [{ id: humanizer, name: file:///.../lib/index.js, config: {...} }]` 块写进 `$DSH_HOME/profiles/<profile>/cordis.patch.yml`（自动替换旧的 `[]` 占位，保留其它插件条目）→ ④ 跑 `dsh --profile <profile> --dump-config` 校验。

常用开关：`--dry-run`（只预览不落盘）、`--no-build`、`--no-verify`、`--json`（机器可读汇总，进度打到 stderr）、`--uninstall`（移除受管块）。

## 5. 验证（缺一不可）

```bash
# 1) profile 组合树里出现 humanizer，且 rate / puns 与用户选择一致
DSH_HOME="$HOME/.dsh" dsh --profile <profile> --dump-config | grep -A12 "id: humanizer"

# 2) 宿主配置 schema 能识别字段
dsh --profile <profile> --dump-config-schema | grep -o "error_rate_per_100_chars\|puns_enabled\|homophone_prob" | sort -u

# 3) 行为回归（可选但推荐；约数秒）
npm test                      # 期望 40+ 项全部通过

# 4) 直接看 CLI 效果（不依赖 dsh 启动）
node lib/cli.js --text "因为中心真正重要。" --config config.json --view both
node lib/cli.js --text "因为中心真正重要，我们一起去公园散步吧。" --puns
```

通过标准：第 1 步输出含 `humanizer` 且 `error_rate_per_100_chars`、`puns_enabled` 与用户选择一致；第 2 步字段存在；第 4 步能输出原文/转化文。

最后告诉用户：**启动 `dsh web`（或 `dsh --profile <profile>`）→ 刷新浏览器页面**。display 模式下每条助手回复顶部会出现 `转化文 | 原文` 切换条；native 模式下没有切换条，界面就是模型按提示词自己写的带错字原文（系统提示词 section `humanizer:native-persona` 与 `humanize_plan` 工具已注册）。

## 6. 向用户汇报（模板）

- 已部署到 profile：`<profile>`（patch 文件路径）
- 错字概率：`error_rate_per_100_chars = <值>`（每 100 字约 <值> 处；0 为关闭）
- 谐音判断：`puns_enabled = <true|false>`，`homophone_prob = <值>`；工具 `homophone_pun` 已注册 / 未注册
- 默认视图：`转化文` / `原文`
- 运行模式：`mode = display`（展示层替换，不写历史）/ `native`（模型按提示词自己写，写进会话历史、改变 KV Cache）
- 校验结果：`dsh --dump-config` 已包含 humanizer 且 `mode` 与选择一致 ✅；`npm test` 结果
- 生效方式：需要重启 `dsh` 并刷新 Web 页面；若已在运行且只改了配置，`install.mjs` 已自动重建 bundle
- 限制：display 模式替换的是整个助手消息渲染器（`assistant-step`），因此图片附件块、文件提及菜单、选区手势不会显示；native 模式不替换渲染器、没有「转化文 / 原文」切换条，界面显示的就是模型原文（含模型自己写的错字）；会话历史与模型上下文在 display 模式下始终是原文
- 回滚命令：`node scripts/install.mjs --profile <profile> --uninstall`（还原 patch；`config.json` 可手动还原）

## 7. 配置字段速查（`config.json` = 宿主 schema = 前端内联配置）

| 字段 | 含义 | 默认 |
| --- | --- | --- |
| `enabled` | 总开关 | `true` |
| `seed` | 随机种子，同 seed 同输入同输出 | `42` |
| `error_rate_per_100_chars` | 每 100 个可改字符的错误点数 | `2.5`（`src/config.ts` 内部默认 1.2，`config.json` 写的是 2.5） |
| `puns_enabled` | 是否注册 `homophone_pun` 工具 | `true` |
| `homophone_prob` | 错误点里走同音/近音策略的比例（0~1） | `0.18` |
| `idiom_typo_prob` | 完整成语出现时注入成语错字的概率门槛 | `0.35` |
| `default_view` | 浏览器默认视图：`surface`（转化文）/ `original`（原文） | `surface` |
| `mode` | `display`：展示层事后替换；`native`：模型按系统提示词 + `humanize_plan` 工具自己写（写入会话历史） | `display` |
| `native_prompt` | native 模式追加的自定义人设提示词 | `""` |
| `replacement_preferences` | 指定 `target → surface` 的偏好与概率 `prob`（0~1） | `[]` |
| `protected_words` | 永不修改的词（人名、术语等） | `[]` |
| `self_correction_prob` | 前瞻阶段“自我纠正”而放弃注入的概率 | `0.05` |
| `nasal_confusion_prob` / `flat_retroflex_prob` / `fuzzy_sound_prob` | 前后鼻音 / 平翘舌 / 模糊音策略权重 | `0.15` / `0.08` / `0.05` |
| `habit_word_prob` / `candidate_click_prob` / `hand_slip_prob` | 习惯字 / 候选误点 / 手误策略权重 | `0.10` / `0.20` / `0.08` |

改完 `config.json` 后必须 `npm run build`（或直接再跑一次 `scripts/install.mjs --profile <profile> --rate ...`）。

## 8. 排障

| 现象 | 处理 |
| --- | --- |
| `dsh profile "<name>" not found` | 官方 profile 先 `dsh --profile web --dump-config` 初始化；自定义用 `dsh --profile <name> --from-default-profile web --dump-config`；或列目录 `$DSH_HOME/profiles` |
| 页面没有「转化文 / 原文」切换条 | 确认用的是 Web profile 并刷新页面；确认 `lib/client.js` 存在（`npm run build`）；确认 `dsh --dump-config` 含 `humanizer` |
| 改了概率但界面没变 | 前端配置构建期内联：重新执行 `scripts/install.mjs --profile <profile> --rate <n>`（或 `npm run build`）后刷新页面 |
| `dsh --dump-config` 报 YAML 错 | 打开 `$DSH_HOME/profiles/<profile>/cordis.patch.yml`，检查受管块标记是否成对；或 `--uninstall` 后重跑 |
| `npm test` 失败 | 先 `node scripts/gen-data.mjs` 再跑；不要手改 `src/generated/data.ts` |

## 9. 关键入口

- `scripts/install.mjs` — 配置 + 构建 + 写入 profile + 校验（本指南的主入口）
- `src/index.ts` — 宿主半侧：`name` / `inject` / `Config` / `apply`（谐音工具；native 模式注册系统提示词 section `humanizer:native-persona` 与 `humanize_plan` 工具，**不监听 `llm/stream`**）
- `src/native.ts` — native 模式提示词构造
- `src/client/index.tsx` → `lib/client.js` — 浏览器展示层：拦截 `conversation.chat.node` 的 `assistant-step` 渲染器并加 `转化文 | 原文` 切换
- `src/planner.ts` / `src/streamer.ts` / `src/ime.ts` / `src/handslip.ts` — 核心引擎（规划器、流式器、词库与候选模型、手误层）；目录全貌见 `README.md`
- `docs/dsh-plugin-protocol.md` — 实测 dsh 0.2.2-rc.1 插件 / 前端协议摘录
- `README.md` — 人类可读完整文档（功能、配置、词库、限制）
- `ROADMAP.md` — 后续路线图（让回复更像真人的功能规划）
