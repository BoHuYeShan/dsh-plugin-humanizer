# Changelog

本项目遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/) 的写法，版本号对应 `package.json`。

## Unreleased

### Added

- **native 模式（模型原生「主观演绎」，v0.8 第一版）**：`mode: "native"` 时宿主不再只做展示层——通过 `ctx.systemPrompt.section` 注册系统提示词 section `humanizer:native-persona`（order 300，`interpolate: false`），按当前配置生成错字率、手滑类型、口语感、成语门槛、保护词与工具指引，`native_prompt` 可追加自定义人设；注册 `humanize_plan` 工具（草稿 → 确定性带手滑参考版本 + manifest，模型自行取舍）；native 模式下浏览器展示层自动让位（不替换渲染器、不二次注入）。`inject` 变为 `['tools', 'systemPrompt']`。
- 配置新增 `mode`（`display` 默认 / `native`）与 `native_prompt`；`scripts/install.mjs` 新增 `--mode display|native`，交互向导与受管 patch 块同步写入 `mode`；`AGENTS.md` 提问清单、字段表、汇报模板同步。
- 新增 `src/native.ts`；测试 49 → 54 项（native 提示词 section、`humanize_plan` 输出与确定性、puns 关闭时只注册 planner、rate=0 不改文本、mode 解析、native 让位）。
- `ROADMAP.md`：独立路线图文档；按新优先级重排为 v0.4 输入法化 UI（气泡/纠正/复制原文/输入侧镜像）、v0.5 外部设置面板、v0.6 谐音梗 + 梗指南/梗百科、v0.7 导入导出配置、v0.8 模型原生「主观演绎」（已落地提示词人设 + `humanize_plan`，混合模式与对比评测待做）、v0.9 像人说话/角色语境、v1.0 工程与生态；开头说明展示层「事后替换」与模型原生「主观演绎」两条路线的取舍。README 路线图章节改为对应速览；`package.json` 的 `files` 加入 `ROADMAP.md`。

### Changed

- README 重写：新增「为什么叫 humanizer」（tokenizer 负责切词、humanizer 负责把 token 装回人样）与「路线图」（打字节奏、口语层、角色打字指纹、语境调节、设置面板、谐音梗 2.0 等）；「复制给 Agent」的 prompt 改成一段口语化的话。
- 文档去本机路径：README 改用 GitHub 链接与 `git clone`，`examples/humanizer.patch.yml` 的 `name` 改为 `file:///<REPO>/lib/index.js` 占位符，`docs/dsh-plugin-protocol.md` 验证记录改用临时 `DSH_HOME` 与 `<repo>` 占位。
- `package.json` 补 `repository` / `homepage` / `bugs`。

## 0.3.0 - 2026-12-30

### Added

- `AGENTS.md`：给 AI Agent 的部署/配置指南——硬约束、环境检查、必须向用户提问的两项（每 100 字错字概率 `error_rate_per_100_chars`、是否启用谐音判断 `homophone_pun` / `homophone_prob`）、一键部署、验证、汇报模板、字段速查、回滚与排障。
- `scripts/install.mjs`：零依赖一键部署脚本。改 `config.json` → 重建（配置内联进 `lib/client.js`）→ 向 `$DSH_HOME/profiles/<profile>/cordis.patch.yml` 写入带注释标记的受管 `- insert:` 块（幂等、保留其它插件、替换新建 profile 的 `[]` 占位）→ `dsh --dump-config` 校验。支持 `--rate`、`--puns on|off`、`--homophone-prob`、`--idiom-prob`、`--view`、`--seed`、`--config`、`--dsh-home`、`--interactive`、`--dry-run`、`--json`、`--uninstall`、`--no-build`、`--no-verify`。
- `README.md` 顶部新增「一键安装 / 交给 Agent 部署」：可复制给 Agent 的 prompt、单条命令、交互模式与参数表。
- `tests/install.test.ts`：9 项测试覆盖配置与补丁写入、幂等、保留其它条目、卸载还原、dry-run、交互问答、缺少 profile 报错、文档检查。
- `LICENSE`（MIT）与 `CHANGELOG.md`；`package.json` 增加 `install:dsh` 脚本、`author`、`keywords`。

### Changed

- 一键部署 / 初始化 profile 说明：官方 `web` 等 shipped profile 用 `dsh --profile web --dump-config` 首次自动初始化；自定义 profile 用 `--from-default-profile web`。
- 测试总数 40 → 49。

## 0.2.x - 2026-12-30

### Changed

- **改为前端展示层注入**：移除宿主对 `llm/stream` 的监听，模型输出、会话记录与 KV Cache 前缀不再被改写；`src/client/index.tsx` 打包为 `lib/client.js`，在 `conversation.chat.node` 插槽以 `assistant-step`（`priority: -100`）渲染转化文，并提供 `转化文 | 原文` 切换。
- 配置新增 `replacement_preferences`（`target → surface` 概率偏好）与 `default_view`；配置在构建期内联进前端 bundle。
- 核心引擎去除 `node:fs` 依赖，`loadConfigFile` 移至 `src/config-node.ts`。
- CLI 新增 `--view surface|original|both`，`--json` 输出 `{original, surface, view, errors}`。

### Added

- 词库三轮扩充：249 → 575 → 1062 → **1314 词**、**1492 常用字**，含角色扮演日常词、成语与易混词、同音/近音/形近干扰项（跟随→更随、包子→抱子、按部就班→按步就班等）。
- 成语语境触发：`data/idioms.json`（53 条）+ `idiom_typo_prob`（默认 0.35），仅当完整成语出现时整条替换，不完整前缀不触发。
- `tests/display.test.ts`、`tests/idiom.test.ts`，以及 `examples/{preferences,idiom}-config.json`。

## 0.1.0 - 2026-12-30

### Added

- 初版 dsh 插件：`llm/stream` 输出侧后处理（前瞻缓冲、低概率表面替换、白名单保护）+ 只读 `homophone_pun` 谐音梗工具。
- 核心模块：`config.ts`、`ime.ts`（词库/拼音/混淆音/IME 候选与点击模型）、`handslip.ts`、`planner.ts`、`streamer.ts`、`manifest.ts`、`pun/index.ts`、`cli.ts`。
- 文档：`README.md`、`docs/dsh-plugin-protocol.md`（实测 dsh 0.2.2-rc.1 插件协议）。
- 测试：`tests/humanizer.test.ts`、`tests/plugin.test.ts`。
