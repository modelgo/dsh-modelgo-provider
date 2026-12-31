[← Back to the README](README.en.md) · [简体中文](configuration.zh.md) · **English** · [日本語](configuration.ja.md) · [한국어](configuration.ko.md)

# Configuration

Everything is optional. Override the plugin row in your profile's `cordis.patch.yml`:

```yaml
- id: modelgo
  config:
    sites:
      modelgo:
        models:                   # non-empty: serve exactly these models
          - id: some-new-model
            contextWindow: 256000
            input: [text, image]
            reasoningLevels: [low, high]        # no off here: see below
```

| Field | Default | Meaning |
|---|---|---|
| `sites.modelgo.enabled` | `true` | Show ModelGo in the model picker |
| `sites.modelgo.apiKeyEnv` | `MODELGO_API_KEY` | Credential reference holding the key |
| `sites.modelgo.baseURL` | `https://api.modelgo.ai` | Site address |
| `sites.modelgo.displayName` | `ModelGo` | Group heading in the picker |
| `sites.modelgo.headers` | none | Extra HTTP headers |
| `sites.modelgo.models` | `[]` | Empty serves every chat model the site lists; a list serves exactly those |
| `sites.modelgo.picker` | show all | Which of those models the picker shows, and their names; written by the plugin page |
| `imageTool.enabled` | `false` | Offer the image tool; every image is charged |
| `imageTool.model` | none | Image model; without one the tool is not offered |
| `imageCompare.enabled` | `false` | Compare image models on the **Images** tab; while on, each image's prompt, model and settings are kept beside it (see [Network and privacy](privacy.en.md)) |
| `pricing.enabled` | `true` | Read ModelGo's published prices, estimate what each call costs and record usage (off records no usage and hides the session's ModelGo tab) |
| `peakHint.enabled` | `true` | Show the peak-hour hint above the message box (also off while `pricing.enabled` is off) |
| `insight.enabled` | `true` | The **Insight** tab: read this computer's session logs once the tab is opened; off, none is read (see [Network and privacy](privacy.en.md#what-insight-reads-and-keeps)) |
| `autoUpdate.enabled` | `false` | Update the plugin by itself while idle (see [Automatic updates](updates.en.md), including the two things to know first); off, a new version is announced on the plugin page with **Update** |
| `newModelNotice.enabled` | `true` | Count newly launched models beside ModelGo in the sidebar until the Models tab is opened; the "New" tags and filter stay either way (also off while `pricing.enabled` is off) |
| `pickerMarks.enabled` | `true` | Show vendor logos and the “New” and discount labels in the chat model picker and on the model button; off, both have DSH’s own look, and the Models tab stays as it is |
| `voice.enabled` | `false` | **Voice call**: operate the computer by talking in the DSH window, and interrupt at any time; during a call your voice goes to ModelGo's realtime voice model, charged by use (see [Network and privacy](privacy.en.md#voice-calls)) |
| `voice.quick` | `true` | During a call, open applications and websites, search and change the volume as soon as you say so, without the main model and without a click; only when DSH and its window are on the same Mac (see [Network and privacy](privacy.en.md#voice-calls)) |
| `voice.bar` | `true` | During a call, while another app is in front, show a floating bar at the top right of the screen: the current step, a stop button and a microphone switch; only when DSH and its window are on the same Mac (see [Network and privacy](privacy.en.md#voice-calls)) |
| `voice.idleSeconds` | `90` | Seconds of silence after which a call turns the microphone off and disconnects, 60–300 |
| `answerCompare.enabled` | `false` | **Compare answers**: an **Answers** tab where two or three models answer one question, each charged once by use; the last 20 are kept on this computer (see [Network and privacy](privacy.en.md#comparing-answers)) |
| `vision.enabled` | `false` | **Pictures for models that cannot see**: a picture given to such a model goes, with your message, to a model that can see and writes down what is in it; one more call per new picture, charged by use (see [Network and privacy](privacy.en.md#pictures-for-models-that-cannot-see)) |
| `vision.model` | automatic | The model that looks; when empty, the first of the plugin's recommended models that your key can use and you have not hidden |
| `vision.perTurn` | `10` | The most new pictures looked at in one turn, 1–50; every sub-agent has its own count |
| `vision.instead` | `false` | Whether to use this one although another plugin already gives these models pictures; written by the plugin page |
| `pricing.catalogURL` | by site | Price catalog address; empty picks the one matching the site address |
| `catalogTtlMs` | `600000` | How long a fetched model list is reused |
| `streamIdleTimeoutMs` | `300000` | Abort a stream that stays silent this long |
| `retryPolicy` | DSH default | Retry policy for model requests |

A model entry takes `id`, and optionally `name`, `contextWindow`, `maxTokens`, `input`, `reasoningLevels` and `api` (`openai-completions`, `anthropic-messages` or `openai-responses`).

## Reasoning levels (`reasoningLevels`)

The levels the picker offers: `off`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`. List only those the model supports. Without the field, the levels shipped with the plugin apply; with it, exactly your list does.

Listing a level only decides whether it is offered. A level the plugin already ships for the model (for `off`, see below) sends exactly what it sends without the list; any other is sent by its own name. Some models do not tell levels apart, and listing more of them has no extra effect.

The rules for `off` below are only about a list you write yourself; without `reasoningLevels` nothing has changed.

`off` (no thinking, shown as Off in the menu) works only where the plugin's own data says how to turn that model's thinking off, as for deepseek-flash. In these cases Off is not offered even if you list `off`; the other levels still work:

- The plugin's data says the model cannot turn thinking off, such as gpt-6.3-astra.
- The plugin does not know how to turn its thinking off: a model too new to be listed in the plugin, say, or one you moved with `api` to a protocol where its way of turning thinking off does not apply. Models the plugin's data turns off with `none`, such as gpt-6-sol, still offer Off on Responses.
- `off` is the only level listed: at least one more is needed.

When Off is not offered, the **Models** tab says why under that model.

Off being offered is no guarantee that the model does not think: a few, such as claude-opus-5.5 and glm-5.3, may still think with Off chosen. See [How it works and supported protocols](protocols.en.md).

## Maximum output (`maxTokens`)

Before a request runs, ModelGo sets aside the cost of its maximum output and returns what is not used. A maximum close to the whole context therefore holds up a lot of your balance for one request, which is then easily refused. So the plugin limits what it sends:

| Where the number comes from | At most |
|---|---|
| No `maxTokens`, or DSH names one itself (to compact the context, say) | 128,000, and no more than the model's output limit where that is known |
| Your `maxTokens`, for a model whose output limit is known | That limit; where it is nearly the whole context, half the context |
| Your `maxTokens`, for a model whose output limit is not known | 128,000 |

Known limits are the ones ModelGo publishes and those shipped with the plugin. When your value is over the limit, the **Models** tab says under that model what you wrote, what is sent and why. A value below the limit is sent as you wrote it.
