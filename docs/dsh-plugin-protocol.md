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

为了不碰现有 profile，用临时 `DSH_HOME`（如 `DSH_HOME=./.tmp/dsh-home`，已在 `.gitignore` 中忽略）从 `headless` 模板创建了一次性 profile：

```bash
DSH_HOME=./.tmp/dsh-home dsh --profile humanizer-test \
  --from-default-profile headless \
  --patch ./examples/humanizer.patch.yml --dump-config
```

观察到组合树末尾出现：

```yaml
# == <repo>/examples/humanizer.patch.yml
- id: humanizer
  name: file:///<repo>/lib/index.js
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

## 6. v0.2 起：前端展示层协议（dsh-client-modules / ui-chat）

**为什么不再用 `llm/stream`**：改写流文本会让持久化到会话日志的 `assistant/message` 也变成错字，下一轮请求组装时前缀与模型原始输出不同，直接破坏 KV Cache 的 prefix 命中；而且改写后的文本会成为历史的一部分。展示层替换则完全不改会话日志与模型上下文。

要点（实测自 `@deepseek-ai/dsh@0.2.2-rc.1` 随包发布的客户端 bundle）：

- **客户端插件声明**：`package.json` 中
  ```json
  "exports": { "./client": "./lib/client.js" },
  "dsh": { "manifestVersion": 1, "client": { "platform": "web", "inject": ["@deepseek-ai/dsh-client-ui-chat"] } }
  ```
  宿主半侧（`lib/index.js`）照常由 profile entry 挂载；`dsh-client-modules` 的宿主半侧扫描活动 Loader entry 的包，把 `dsh.client` 变成 `/plugins` 下的浏览器 bundle。客户端条目的 `inject` 列表要求提供方 row 先加载（这里等 `ui-chat` 注册好插槽）。
- **bundle 格式**：不是普通 ESM，而是宿主注入的惰性 CJS 工厂：
  ```js
  window.__ModuleLoader__.load({
    id: "dsh-plugin-humanizer",            // 必须是包名
    factory: (require) => { var module = { exports: {} }; /* CJS 代码 */ return module.exports; }
  });
  ```
  `require` 只能解析共享基座表（`react`、`react/jsx-runtime`、`@deepseek-ai/dsh-client-ui-primitives` 等）或显式声明的 external；其他代码（引擎、词库、pinyin-pro）必须打进 bundle。导出 `apply(ctx)` 与 `inject = ['slots']`（不必导出 `name`，导出也无害）。
- **客户端条目拿不到宿主行配置**：`ClientEntries` 用 `{ name: id }` 创建条目，`apply(ctx)` 没有第二个 config 参数；需要配置的前端插件要么通过宿主 Remote 传递，要么像本插件一样在构建期内联（`scripts/build-client.mjs` 读 `config.json` 生成 `src/generated/data.ts`）。
- **展示层扩展点**：Chat 的助手节点是 keyed slot `conversation.chat.node` 的 `assistant-step` 格位（官方 `AssistantNodeView` 以默认 priority 0 注册）。`ui-slots` 的遮蔽规则是“同格位、不同 priority 共存，**数值最小者**渲染；同 priority 再注册会抛错”。因此插件以 `priority: -100` 注册同 key 条目即可接管该节点的渲染。
- **子插槽只能有一个声明者**：官方的 `assistant-step` 条目已声明 `conversation.chat.reasoning.body` 与 `conversation.chat.message.images` 两个子插槽，遮蔽条目**不能再次声明**（加载时会抛“already declared”）。同理，替换条目无法拿到官方 `inject`（`presentation` 策略、文件提及解析、右键菜单等），也没有 `renderSlot` 访问上述两个子插槽——这是当前替换方案丢图片/文件提及交互的根本原因。
- **槽位注册写法**：
  ```js
  ctx.slots.inject("conversation.chat.node", () =>
    ctx.slots.register({ name: "conversation.chat.node", key: "assistant-step", priority: -100 }, Component)
  );
  ```
  组件收到的 props 由渲染器按 slot 契约组合：`node`（`node.data.blocks`、`node.data.status`、`node.key`…）、`groupPart`（`response`/`reasoning` 分组时传片段）、`turnProcess`、`loadImage`、`openFile`、`renderSlot` 等，具体见 `dsh-client-ui-chat/lib/types/client/contract/slots.d.ts`（`ChatNodeOwnerProps`、`ChatNodeViewProps`）。
- **参考实现**：官方 `@deepseek-ai/dsh-experimental-client-ui-cot-translation` 同样在展示层做“只改显示、保留原文”，但它替换的是单选插槽 `conversation.chat.reasoning.body`（官方 priority 100，可被更小值替换）并保留原文切换视图；本插件沿用同一思路，只是目标换成了助手正文的节点渲染器。
