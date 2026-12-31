[← 返回 README](../README.md) · **简体中文** · [English](configuration.en.md) · [日本語](configuration.ja.md) · [한국어](configuration.ko.md)

# 配置项

全部可选。在 profile 的 `cordis.patch.yml` 里覆盖插件这一行：

```yaml
- id: modelgo
  config:
    sites:
      modelgo:
        models:                   # 非空：只提供这里列出的模型
          - id: some-new-model
            contextWindow: 256000
            input: [text, image]
            reasoningLevels: [low, high]        # 不写 off：见下文
```

| 字段 | 默认值 | 含义 |
|---|---|---|
| `sites.modelgo.enabled` | `true` | 是否在模型选择器里显示 |
| `sites.modelgo.apiKeyEnv` | `MODELGO_API_KEY` | 存放密钥的凭据引用 |
| `sites.modelgo.baseURL` | `https://api.modelgo.ai` | 站点地址 |
| `sites.modelgo.displayName` | `ModelGo` | 选择器里的分组标题 |
| `sites.modelgo.headers` | 无 | 额外的 HTTP 头 |
| `sites.modelgo.models` | `[]` | 为空时提供站点列出的全部对话模型；非空时只提供列出的模型 |
| `sites.modelgo.picker` | 显示全部 | 选择器里显示其中哪些模型，以及显示名称；由插件页写入 |
| `imageTool.enabled` | `false` | 是否提供生图工具，每张图都会扣费 |
| `imageTool.model` | 无 | 生图模型；不填则不提供工具 |
| `imageCompare.enabled` | `false` | 是否开启**图像生成**页签里的生图对比；打开期间，每张图旁边会存一份提示词、模型和参数（见[网络与隐私](privacy.zh.md)） |
| `pricing.enabled` | `true` | 是否读取官网价格、估算每次调用的费用并记录用量（关闭后用量统计页签不记录，会话顶部的 ModelGo 页签不显示） |
| `peakHint.enabled` | `true` | 是否在输入框上方显示高峰省钱提示（`pricing.enabled` 关闭时也不显示） |
| `insight.enabled` | `true` | **会话洞察**页签：打开页签后读取本机的会话日志并统计；关闭后不读取（见[网络与隐私](privacy.zh.md#洞察读什么存什么)） |
| `autoUpdate.enabled` | `false` | 是否在空闲时自动更新插件（见[自动更新](updates.zh.md)，包括打开前要知道的两件事）；关掉时有新版本在插件页提示，点**更新**即可 |
| `newModelNotice.enabled` | `true` | 是否在侧栏 ModelGo 旁标出新上线模型的数量，打开模型管理页签后消失；“新”标识和筛选不受影响（`pricing.enabled` 关闭时也不显示） |
| `pickerMarks.enabled` | `true` | 是否在对话的模型选择框和模型按钮上显示厂商图标、“新”和折扣标识；关掉后恢复 DSH 原来的样子，模型管理页签不受影响 |
| `voice.enabled` | `false` | **语音通话**：在 DSH 窗口里用说话操作电脑，可以随时打断；通话时声音会发给 ModelGo 的实时语音模型，按用量计费（见[网络与隐私](privacy.zh.md#语音通话)） |
| `voice.quick` | `true` | 通话时，打开应用和网站、搜索、调音量说完就做，不经过主模型，也不用点允许；只在 DSH 和窗口都在同一台 Mac 上时可用（见[网络与隐私](privacy.zh.md#语音通话)） |
| `voice.bar` | `true` | 通话时切到别的应用，在屏幕右上角显示悬浮条：当前步骤、停止、麦克风开关；只在 DSH 和窗口都在同一台 Mac 上时可用（见[网络与隐私](privacy.zh.md#语音通话)） |
| `voice.idleSeconds` | `90` | 通话中安静多少秒后关闭麦克风并断开，60–300 |
| `answerCompare.enabled` | `false` | **多模型对比回答**：多一个**回答对比**页签，同一个问题让 2 到 3 个模型回答，每个模型按用量各收一次费；最近 20 次存在本机（见[网络与隐私](privacy.zh.md#多模型对比回答)） |
| `vision.enabled` | `false` | **让不会看图的模型也能看图**：贴给这些模型的图，连同你当时那句话，先发给看图模型写成文字；每张新图多一次调用，按用量计费（见[网络与隐私](privacy.zh.md#让不会看图的模型看图)） |
| `vision.model` | 自动 | 看图用的模型；不填时用插件推荐的第一个可用、且没被你隐藏的模型 |
| `vision.perTurn` | `10` | 每轮对话最多看多少张新图，1–50；子智能体各算各的 |
| `vision.instead` | `false` | 检测到另一个插件已经给这些模型加了看图时，是否仍用这里的；由插件页写入 |
| `pricing.catalogURL` | 按站点 | 价格目录地址；不填时按站点地址选择 |
| `catalogTtlMs` | `600000` | 模型列表的缓存时长 |
| `streamIdleTimeoutMs` | `300000` | 流式响应静默超过该时长则中止 |
| `retryPolicy` | DSH 默认 | 模型请求的重试策略 |

模型条目必填 `id`，可选 `name`、`contextWindow`、`maxTokens`、`input`、`reasoningLevels` 和 `api`（`openai-completions`、`anthropic-messages` 或 `openai-responses`）。

## 推理等级（`reasoningLevels`）

列出要在选择器里提供的档位：`off`、`minimal`、`low`、`medium`、`high`、`xhigh`、`max`，只写该模型支持的。不写时用插件内置的档位；写了就完全以你列的为准。

列出某一档，只决定这一档提供不提供：内置就有的档位（`off` 见下文），发出的内容和不写时选它完全一样；内置没有的，按档位名发送。有些模型不区分档位，多列的档位没有额外效果。

下面关于 `off` 的规则只针对你自己写的列表，不写 `reasoningLevels` 时的行为没有变。

`off`（不思考，菜单里显示 Off）只在插件内置数据里有该模型的关闭方式时才有效，例如 deepseek-flash。下面几种情况写了 `off` 也不提供 Off，其他档位照常可用：

- 内置数据写明该模型不能关闭思考，例如 gpt-6.3-astra。
- 插件不知道怎样关闭它的思考，例如刚上架、还没登记的模型，或者用 `api` 改了协议、关闭方式在新协议上不适用的模型。内置数据里用 `none` 关闭的模型（例如 gpt-6-sol）改到 Responses 后仍然提供 Off。
- 只写了 `off` 一档：至少还要再写一个思考档位。

没有提供 Off 时，**模型管理**里该模型下面会写明原因。

提供了 Off，也不保证一定不思考：少数模型（例如 claude-opus-5.5、glm-5.3）选了 Off 也可能照样思考，见[工作方式与支持的协议](protocols.zh.md)。

## 最大输出（`maxTokens`）

ModelGo 在请求发出前，会先按最大输出预留费用，用不完的退回。最大输出接近整个上下文时，一次请求就会占住很多余额，余额不多时容易被拒绝。所以插件发出的最大输出有上限：

| 数值从哪里来 | 最多发送 |
|---|---|
| 没有写 `maxTokens`，或 DSH 自己指定（例如压缩上下文） | 128,000；已知该模型的输出上限时，也不超过它 |
| 你写的 `maxTokens`，已知该模型的输出上限 | 该模型的输出上限；如果这个上限几乎等于整个上下文，则是上下文的一半 |
| 你写的 `maxTokens`，不知道该模型的输出上限 | 128,000 |

已知的输出上限来自 ModelGo 公布的值和插件内置数据。你写的值超过上限时，**模型管理**里该模型下面会写明你写了多少、实际发送多少和原因。写得比上限小，就按你写的发送。
