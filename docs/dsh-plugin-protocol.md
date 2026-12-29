# dsh 插件协议速览（DeepSeek Harness 0.2.2-rc.1）

本文件是动手前对**本机已安装**的 `dsh`（`@deepseek-ai/dsh@0.2.2-rc.1`）做源码/文档/命令行探查的结论，只列与本插件相关的部分。

## 1. dsh 是什么

- `dsh` = DeepSeek Harness 启动器：“boot a DeepSeek Harness profile — an ordered stack of plugin-bundle patch layers under your own overrides.”
- 一个 **profile** 由这些层按顺序叠加：
  1. `package.json` 的 `dsh.profile.bundles`（如 `@deepseek-ai/dsh-base`、`@deepseek-ai/dsh-headless`）各自的 `cordis.patch.yml`
  2. profile 自己的 `cordis.patch.yml`
  3. `$DSH_HOME/cordis.patch.yml`
  4. 命令行 `--patch <file>`（可重复）
- 配置树的每一行是一个插件 entry：`{ id, name, config, disabled, inject, group }`。`name` 是 ESM 模块说明符（包名、相对路径或 `file://` URL），`id` 用于后续 patch 定位。
- `cordis` 是插件运行时；事件有 `waterfall` 模式，服务通过 `inject` 声明依赖。

常用命令：

```bash
dsh --help
dsh --version                       # 0.2.2-rc.1
dsh --profile <name> --dump-config         # 打印组合后的插件树（不启动）
dsh --profile <name> --dump-config-schema  # 真正导入插件模块并读取 Config schema，打印 entry/patch 的 JSON Schema
dsh plugin --profile <name> add <pkg>      # 通过 pnpm 往 profile 安装插件包
```

## 2. 插件包长什么样

以官方最小插件 `@deepseek-ai/dsh-tool-todo` 为例（`lib/index.js` 尾部）：

```js
import z from "@deepseek-ai/schemastery";
import { defineTool } from "@deepseek-ai/dsh-tools";

const name = "tool-todo";
const inject = ["tools", "sessionProjections"];
const Config = z.object({ allowParallelInProgress: z.boolean().required() });

async function apply(ctx, config) {
  ctx.tools.register(defineTool({ name: "todo_write", /* ... */ }));
}

export { Config, apply, inject, name };
```

要点：

- **命名空间插件**：导出 `name`、`inject`、`Config`（Schemastery）、`apply(ctx, config)`。
- **不要 `export default`**。官方 README 明确警告：`export default` 会让 Loader 的 `unwrapExports` 折叠模块并丢掉 `inject`。`src/index.ts` 里有一条测试专门断言 `'default' in plugin === false`。
- `inject` 列出需要的服务；服务不可用时插件不会激活。
- `Config` 用 `@deepseek-ai/schemastery` 定义（`z.object({...})`、`.default()`、`z.dict()`、`z.array()` 等）。没有 schema 时直接拿到原始 config 对象。
- `package.json`：`"type": "module"`，`main`/`exports` 指向 `lib/index.js`；可选 `dsh.manifestVersion: 1`、`engines.dsh`；bundle 包另有 `dsh.bundle.patch` 指向自己的 patch 文件。

## 3. 我们用的两个扩展点

### 3.1 `llm/stream` waterfall —— 输出侧后处理

定义在 `@deepseek-ai/dsh-llm` 的类型里：

```ts
'llm/stream'(
  this: LlmRuntime,
  options: GenerateOptions,
  next: () => AsyncIterable<StreamChunk>,
): AsyncIterable<StreamChunk>;
```

- 每次流式模型调用都会经过；调用 `next()` 拿到下游（适配器）的分片流，也可以直接 yield 自己的分片短路。
- **`options` 对 loop 构建的请求是深度冻结的**：只能读，不能改（官方注释：“its content is a pure function of the session log … listeners read it, never rewrite it”）。
- `options.purpose`：辅助调用（会话标题、压缩等）会带值；普通对话不带。我们据此跳过，避免改写标题生成等调用。
- `options.sessionId`：主对话请求带会话 id，可用于派生稳定的随机种子。
- 事件监听写法参考官方 `dsh-session-checkpoint-policy`：

```js
ctx.on("llm/stream", (options, next) => {
  if (options.purpose) return next();
  return (async function* () {
    for await (const chunk of next()) yield transform(chunk);
  })();
});
```

`StreamChunk` 联合类型（`dsh-llm/lib/types/types.d.ts`）：

```ts
| { type: 'block-start'; index; blockType }
| { type: 'text-delta'; index; text }
| { type: 'reasoning-delta'; index; text }
| { type: 'tool-call-delta'; index; id; name?; argumentsDelta }
| { type: 'block-end'; index; block: ContentBlock }
| { type: 'usage'; usage }
| { type: 'finish'; reason; replayState? }
```

关键约束与做法：

- 文本块既有逐段 `text-delta`，也有收尾 `block-end`（`block.type === 'text'`）。`BlockAssembler` 在 `block-end` 之后会忽略同一 index 的后续 delta，**所以改写正文时必须同时改写 `block-end.block.text`**，并让它等于已发出 delta 的拼接。
- 保持顺序：`text-delta（原文/追加尾部）→ block-end（改写后）→ … → usage → finish`。
- `reasoning-delta`、`tool-call-delta`、`usage`、`finish` 原样透传（直接 `yield chunk`）。
- delta-only 适配器可能不发 `block-end`：在 `finish` 之前把缓冲尾部 flush 成 `text-delta`。
- `dsh-llm` 不强制校验“文本块一定有 block-end”，但 `block-end` 存在时必须一致，否则落盘的 `assistant/message` 与读者看到的不同。

`options.purpose` 在 `GenerateOptions` 中的定义（同文件）：

```ts
/** Session identity stamped by the loop for request routing. */
sessionId?: Branded<'SessionId'>;
/** … Ordinary conversation requests leave it unset. */
purpose?: Purpose;
```

### 3.2 `ctx.tools.register(defineTool(...))` —— 注册模型可见工具

`@deepseek-ai/dsh-tools` 的 `defineTool` 选项（`lib/types/schema.d.ts`）：

```ts
defineTool({
  name, description,
  parameters: { text: { type: 'string', required: true, description: '…' },
                max_puns: { type: 'integer' } },
  output: {
    schema: { type: 'object', additionalProperties: false, properties: { … } },
    render(args, value) { return [{ type: 'text', text: '…' }] },
  },
  execute(args, exec) { return Promise.resolve(value) },
  presentCall(args) { return { card: 'generic', title: '…', kind: 'other', rawInput: args } },
})
```

- `register` 返回 disposer；调用即让工具出现在系统提示词的工具 schema 中、进入执行流水线。
- execute 的返回值必须符合 `output.schema`；`render` 生成给模型/UI 看的内容块。
- 官方工具实现示例：`@deepseek-ai/dsh-tool-todo/lib/index.js`。

## 4. 协议验证记录（临时 `DSH_HOME`）

为了不碰现有 profile，用 `DSH_HOME=F:/CODE/cuobiezi/.tmp/dsh-home` 从 `headless` 模板创建了一次性 profile：

```bash
DSH_HOME=./.tmp/dsh-home dsh --profile humanizer-test \
  --from-default-profile headless \
  --patch ./examples/humanizer.patch.yml --dump-config
```

观察到组合树末尾出现：

```yaml
# == F:\CODE\cuobiezi\examples\humanizer.patch.yml
- id: humanizer
  name: file:///F:/CODE/cuobiezi/lib/index.js
  config:
    enabled: true
    seed: 42
    error_rate_per_100_chars: 1.2
```

再执行 schema dump：

```bash
DSH_HOME=./.tmp/dsh-home dsh --profile humanizer-test \
  --patch ./examples/humanizer.patch.yml --dump-config-schema
```

`--dump-config-schema` 会真正 `import()` 组合树中的插件并读取其 `Config`。结果 JSON 中能查到 `error_rate_per_100_chars`、`habit_words`、`puns_enabled`、`use_default_habits` 等本插件字段，说明模块导入、`Config` schema 解析、patch 组合均正常。

未自动执行的部分：`dsh plugin add file:...` 与真实模型调用（会消耗模型额度，且需要你的确认）。

## 5. 参考文件

- `~/.dsh/profiles/node_modules/@deepseek-ai/dsh/README.zh.md` — profile / 插件管理
- `.../dsh-llm/lib/types/index.d.ts`、`types.d.ts`、`assembler.d.ts` — `llm/stream`、`StreamChunk`、`BlockAssembler`
- `.../dsh-llm/README.zh.md` — 流式分发、`llm/stream` waterfall 说明
- `.../dsh-tool-todo/lib/index.js`、`lib/types/index.d.ts` — 工具插件完整样板
- `.../dsh-session-checkpoint-policy/lib/index.js` — `llm/stream` 监听器写法
- `.../dsh-repeat-tool-reminder/README.zh.md` — 插件配置 schema、快速失败校验（注意其校验在自定义 `apply` 中执行）
- `.../dsh-package-manifest/README.zh.md` — `dsh.manifestVersion`、`engines.dsh`、`dsh.bundle.patch`
