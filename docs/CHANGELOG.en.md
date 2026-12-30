[← Back to the README](README.en.md) · [简体中文](../CHANGELOG.md) · **English** · [日本語](CHANGELOG.ja.md) · [한국어](CHANGELOG.ko.md)

# Changelog

🆕 New · ⚡ Changed · 🐞 Fixed · 👉 For you to do after updating

## Unreleased

- 🆕 **Compare answers** (off by default; **Models** tab): 2–3 models answer one question side by side; go on with the one you like. Text only. Each is charged, with the price shown first. [The last 20 stay on this computer](privacy.en.md#comparing-answers).
- 🆕 Compare image models on the **Images** tab: one prompt, 2–3 models, results side by side with time and estimated cost. The button shows the price first; you can cancel, and failures are never retried. Off by default; every image is charged.
- 🆕 While that is on, every image, those made in chat too, keeps its prompt, model and settings on this computer. In **History** you can read or copy the prompt, or **Draw again** with the price shown. Older images still show.
- 🆕 Images can be deleted in **History**, along with their record.
- ⚡ 20 example prompts instead of 4, with **Next** to move through them. The **Images** tab is now in Japanese and Korean too.
- ⚡ FLUX in chat: a size in pixels such as `1024x1024` is now stopped before it is sent, at no charge, and the model is told which aspect ratios, resolutions and qualities it can use instead. Ratio and resolution could not be set for FLUX before.
- 🆕 **Pictures for models that cannot see** (off by default, **Models** tab): paste screenshots to text-only models like DeepSeek V4 Pro. A ModelGo model gets and describes each new picture of the turn: one more call each, its cost under the reply.
- 🆕 With a key saved, one click on **Chat with …** opens a session with a model selected; **Choose another model** is beside it. A default of yours that works is used. If no recommended model does, **Choose models** says how to pick one.
- 🆕 If you never chose a default and no other provider is added or set up, a recommended ModelGo model becomes the default for new sessions: after you save a key, open DSH’s page or top up, once per profile. In **New session**, send once the model name shows.
- ⚡ The key field is now at the top of the page, in view without scrolling. The result or the error appears right under it, and screen readers announce it.
- ⚡ When a key cannot be saved, the page says so and why: incomplete or deleted, no permission, a server problem, or no connection. Saved on two pages of one DSH, the later key holds. If the model list fails, see **Details**.
- 🆕 When the key stops working in a conversation, a note under the reply says why and takes you to **Replace key**.
- ⚡ With no usage recorded yet, the **Voice call** card is below the button that starts a conversation.
- 🆕 The page tells you early when your balance may not cover one request, and Pick by use lists the models it covers first. Requests are never stopped. Nothing is shown where the balance cannot be seen.
- 🆕 When a request needs more than your balance, the note gives both amounts, and **Continue with …** retries with a model you can afford. A used-up balance, money on hold, a limit and a billing outage are each explained.
- 🆕 When you come back from **Top up**, the plugin checks your available balance for up to 5 minutes and says when it has gone up, and that you can try again only where it is certain to be enough.
- 🐞 Voice calls now work in a new, empty session. With a default model that works, **Start call** works with no session open: it opens a new one, where you may have to click once more.
- 🐞 Calls that failed without any usage, for example for lack of balance, no longer count among the calls compared with official prices or those without a price. Amounts are unchanged.
- 🆕 Voice calls (still off by default) have a microphone switch. Once it says "Not listening", only silence is sent; until then, words from before your click may still go out. Not on within 5 seconds, it is off again: [Privacy](privacy.en.md#voice-calls).
- 🐞 Voice calls: the floating bar's stop stays usable longer as an answer ends; restarted, the bar leaves other windows of an app it had recognised; stop without a voice task leaves typed work alone; network errors no longer show a wrong microphone state.
- 👉 After the update, reload open DSH pages before you start a voice call. An old page cannot start one and asks you to reload.

## 0.15.1

`2026-12-30`

- 🆕 The logos, “New” and discount labels in the chat model picker and on the model button can be turned off, for DSH’s own look: **Logos and discounts in the model picker**, at the foot of the **Models** tab. It works at once; still shown by default.
- 🐞 Images made in DSH’s Agent mode (the default from 0.4.1-alpha.1) now show under the reply too. Before, they were made and saved but not shown in the conversation.
- 🐞 In Agent mode the model is told to allow 10 minutes for an image and, if cut short, ask you before retrying: DSH stops after 2 minutes by default; you may already have been charged. Voice calls show the actual step (“Run command”), not just “Run program”.
- 🐞 For about 12 weeks after clocks go forward for daylight saving time, **Token Activity** on the **Usage** tab is no longer a day out: weeks run Monday to Sunday again and Sunday’s usage is included. This shift did not affect total usage or cost.
- 🐞 On the day clocks change, hourly charts on the **Usage** and **Insight** tabs no longer miss the last hour or show the next day’s midnight. Where they change at midnight (such as Chile), daily charts and totals by day are right too.
- 🐞 After moving to a time zone such as India’s or Nepal’s, not whole hours away, **Insight** no longer fails for some dates or puts a call and its cost on different days. **All** on the **Usage** tab includes the earliest day still kept.
- ⚡ The Balanced pick for **Everyday questions** is now gemini-4-neon (by the scores and prices of 2026-12-30).
- ⚡ Accepts the dependency version DSH 0.4.1-alpha.1 uses, so installing both with npm no longer reports a version conflict.

## 0.15.0

`2026-12-29`

- 🆕 **Voice call** (off by default; Usage page): operate the computer by voice; interrupt any time, Esc stops. Commands, file changes and clicks wait for your OK, not reading or one-line typing. Your voice goes to ModelGo's voice model, billed by use: [Privacy](privacy.en.md#voice-calls).
- 🆕 On a Mac, one click can allow voice work in an app with a known identifier until the call ends. Sending, deleting, paying and nameless buttons are still asked about; not all can be recognised. Chat, payment and browsers are left out.
- 🆕 On a Mac, opening apps and websites, searching and changing the volume during a call are done at once, without a click; with a time in the sentence you are asked first. The voice call card has a switch for it.
- 🆕 On a Mac, a small floating bar appears when you leave DSH during a call: see the current step and stop the task. To confirm something you still go back to DSH. The voice call card has a switch for it.
- ⚡ The picks by use follow the scores and prices of 2026-12-28: under **Everyday questions**, Top score is now gpt-6.3-astra and Balanced is gemini-4-carbon.

## 0.14.2

`2026-12-28`

- 🐞 With `off` in `reasoningLevels`, chats, titles and context compaction no longer fail over a value the model does not take; Off is no longer offered on models whose thinking the plugin cannot turn off, and the **Models** tab says why. See [Configuration](configuration.en.md#reasoning-levels-reasoninglevels).
- 🐞 With `minimal` in `reasoningLevels`, Minimal on Claude models that have it by default now sends `low`, as without the list, not the word `minimal`; claude-haiku-4.5, claude-opus-4.5 and claude-sonnet-4.5 never sent that word and are unchanged.
- 🐞 Models the marketplace does not show but you still use or have switched on (such as deepseek-v4.1-flash) now show their discount too; it is against ModelGo's list price and is not counted in **Saved vs. official**.
- ⚡ When no new price for these models could be read for over 24 hours, a **Models** tab left open and the model picker drop the old price and discount too; the tab shows “no price”, with the reason on hover, until a new price is read.
- 👉 On models that no longer offer Off, choose a level again after updating in sessions where Off was chosen; if DSH's default level is Off, change it, or every new session says the level is not supported.

## 0.14.1

`2026-12-28`

- 🐞 A request's maximum output no longer comes near the whole context: ModelGo sets aside its cost first, which held up a lot of balance. It is now at most 128,000, or the model's limit if you set `maxTokens`; defaults stay.
- 🐞 On the Kimi K3 series, DSH's auto-review and other plugins' calls are no longer refused for carrying a `temperature`: sampling parameters the vendor fixes are not sent, nor for K2.6 and K2.7-code.
- 🐞 Claude models no longer show a block of raw JSON when a call is refused over the balance or a budget.
- 🐞 On models that use the OpenAI protocol, cache writes are estimated at their own price, so the cost of amazon.ergo-1.0 and others no longer reads too low; reasoning tokens are recorded too.
- 🐞 On a Models page left open, the peak tag and peak price now follow the start and end of peak hours, and the peak hint above the message box no longer comes minutes late; billing is not affected.
- 🐞 Official prices of GLM, Kimi, MiniMax, StepFun and Qwen are now the vendors' yuan prices for mainland China at the ModelGo catalog's exchange rate, so they can still be compared after that rate changes; qwen4-max shows its discount again.
- ⚡ The notice on a refused call tells apart a balance too low or too small for this request, one held by calls still running, and too little budget. **Top up** shows only where it helps.
- ⚡ Calls without a verified official price are left out of **Saved vs. official**: minimax-m2.7 (its discount now says “List price”), Qwen calls that read the cache, and calls with cache writes on OpenAI-protocol models that price them above input.
- ⚡ At common panel widths the **Models** tab shows one model per line, with prices, discounts and switches lined up; on the pick cards the price, the discount and **New chat** share one line too.
- ⚡ **Insight**: sessions start as a compact list that you can switch to cards; an open session is split into **Usage**, **Context** and **Activity log**, plus **Fleet** when it used subagents.
- ⚡ The Token Activity squares are laid out over 12 months, with records still for the last 13 weeks; narrow panels show only those 13 weeks.
- ⚡ The facts at the top of the page are now one line of small gray text, and the foot of the **Models** tab gives the earliest day any official price was checked on.
- 🆕 The **Insight** home page adds **Usage mix** by provider, model or project, where choosing a model or project filters the sessions below; **Usage over time** can show ModelGo and other providers separately, and **Avg. first token latency** is new.
- 🆕 deepseek-flash and deepseek-v4-pro are compared with the official prices and peak hours DeepSeek itself publishes.
- 👉 If you set `maxTokens`: what goes over the model's output limit is no longer sent, and the **Models** tab says under that model what is sent and why. See [Configuration](configuration.en.md#maximum-output-maxtokens).
- 👉 The first time you open **Insight** after updating, it reads the session logs again, which takes a while when there are many; existing usage records stay as they are.

## 0.14.0

`2026-12-25`

- ⚡ The ModelGo page and the session usage are now white cards with thin lines, without gradients. The balance, what the key can still spend and the top-up link share one line that opens for details.
- ⚡ **Self-check** is no longer a tab of its own: it is now **Self-check and updates**, at the foot of the **Usage** tab, and checks when you open it.
- ⚡ The estimated cost of each turn moved next to **Usage** in the toolbar under the reply; open it for the details of the turn and the session total.
- ⚡ The **Models** tab is more compact: a renamed model has its original ID right after the name, icons show whether it can read images (hover over them for the words), and prices line up in a column in wide windows.
- ⚡ The model list, the picks and the image model list show only ModelGo's price, without a struck-out one. The price it is compared with, and where that comes from, are in the tip of the discount badge: hover over it or tap it.
- ⚡ In wide windows the rename pencil and **New chat** appear when you point at a row; in narrow windows and on touch screens they are always there.
- ⚡ In the **Usage** tab, the usage trend and the model mix are side by side, and the latest calls start with 15 rows and open to 30.
- 🆕 An icon next to what the key can still spend explains which budgets affect it.
- 🆕 In the model picker, every ModelGo model has its vendor's logo in front, and ModelGo in the sidebar now has its own logo.
- 🆕 New **Insight** tab for every DSH session on this computer, whatever the provider: tokens, estimated cost, cache hits and active time, with rankings of projects, skills, tools and commands.
- 🆕 Open a session in **Insight** to see what each call was sent, how it differs from the one before, the context events, the files touched and the commands run. Sessions that used subagents also have a **Fleet** page.
- 🆕 At the top, **Insight** estimates what calls to other providers would save on ModelGo. It compares only models whose official price has been checked, at the prices of the time of the call.
- 🆕 The text of messages, prompts and commands in **Insight** is read from the logs on this computer when you look at it; it is never uploaded or written to a file. At the foot of the page you can choose **Clear Insight figures** or **Turn Insight off**.
- 🆕 Image generation works with Gemini image models. The **Images** tab lets you search models, start from example prompts and see the images kept on this computer.
- 🆕 You can choose a **reasoning level** for gpt-6.3-astra, claude-opus-5.6, claude-sonnet-5.6, step-5, minimax-m4, glm-5.4 and qwen4-35b-a3b.
- 🆕 You can choose a **reasoning level** for the newly listed kimi-k3.2-flash: low, medium, high, xhigh or max. Until you choose one, it runs at its vendor's default.
- 🐞 In peak hours a model's price is no longer covered by the notice under it, and in narrower windows names and prices no longer run into each other.
- 🐞 Models without a discount also show their regular price in peak hours; the price right now is in the notice under it.
- 🐞 The peak-hour hint appears as soon as you switch to a model in peak hours, before you send a message, and for each such model you try.
- 🐞 Closing the peak-hour hint with × covers the current period only: with the page left open, it appears again in the next one.
- 🐞 The peak-hour hint no longer suggests models with an output price of 0, and has no switch button when you may not switch models.
- 🐞 If you renamed the credential with `apiKeyEnv`, saving and removing the key on the page now use that name; until now a key saved there was not used.
- 🐞 The first two calls after a new install now get an estimated cost too.
- 🐞 After you save a key, the page no longer moves down and jumps back a few seconds later.
- 🐞 The **Usage** tab says that the comparison with official prices has been recorded since 0.10.0; it does not start again with every update.
- 👉 After updating, reload DSH pages that are already open; the logos in the model picker appear only then.
- 👉 To see what you would save, open **Insight** once. Prices to compare with are noted only from the first time the site's prices are read after the update; earlier calls get no amount.
- 👉 **Insight** shows commands and their output as they are, including any key in them. Mind that before you take a screenshot or share your screen.
- 👉 The first time you open **Insight** after updating, it reads the session logs once; with many logs this takes a while, and the page shows how far it is. If you tried a preview build, they are read again.

## 0.13.0

`2026-12-24`

- ⚡ When you have not chosen a reasoning level, a model runs on its vendor's default and the menu shows Default; until now that was treated as Off.
- ⚡ Models that think by default now do so: Claude Opus 5, Claude Sonnet 5, GPT-5.5, GPT-6 Sol, and most Qwen, GLM and DeepSeek models, for example.
- ⚡ Models that now think usually answer better, but take longer and cost more.
- 👉 The menu says Default and you do not want the model to think: choose Off once. The old menu showed Off to begin with, and clicking it again was not saved.
- 👉 The menu still says Off and you want it to think: choose Default. This happens if you picked the model with the `/model` command, for example: DSH saved Off along with it.
- ⚡ Requests DSH makes on its own (compacting the context, auto-review, titles and the like) are not affected.

## 0.12.1

`2026-12-24`

- 🆕 You can pick how hard `deepseek-flash` thinks: Low, High or Max as the **reasoning level** in the model menu, or Off to turn thinking off.
- ⚡ If you choose nothing, it thinks by DeepSeek's own default, as before.
- ⚡ It works as soon as you update, with no need to save the key again.

## 0.12.0

`2026-12-24`

- 🆕 The ModelGo page shows the key's name, the account balance, what this key can still spend, and its limit and budgets, all approximate.
- 🆕 A balance that is too low, or an amount overdue, is said there, with **Top up**.
- 🆕 When ModelGo refuses a call in a conversation because the balance is too low, the reason appears under that turn, with **Top up** and **Try again** (which sends "Continue" in the conversation).
- 🆕 When the key's limit or a budget is used up there is **Try again** only; when an image fails because the balance is too low, **Top up** only.
- ⚡ The notice shows only under the latest turn that failed, and is gone once a new turn starts or DSH restarts.
- ⚡ A team key sees neither the account balance nor any budget amount, only what this key can still spend, its own limit, and whether the budget the team shares is used up ("Unknown" when that cannot be read).
- ⚡ **Try again** needs DSH 0.2.2-rc.2 or later.
- ⚡ **Top up** follows the gateway address: `api.modelgo.com` opens the console of the mainland China site; an address other than `api.modelgo.ai` and `api.modelgo.com` has no such link.
- ⚡ The balance needs support from the ModelGo gateway: when it cannot be read it is not shown; when the gateway says to try later, the last figures stay, greyed out.

## 0.11.0

`2026-12-24`

- 🆕 **Pick by use** on the **Models** tab recommends by priority, with up to three cards for each use: **Top score**, **Balanced** and **Budget**.
- 🆕 Each card gives the ranking score and a cost; **Balanced** and **Budget** add how much less that is than the top scorer's.
- ⚡ For Coding, Long documents and Images and photos the cost is per task in the ranking; for Everyday questions and High volume, low cost it is a blended price (per million tokens, 3 parts input to 1 part output).
- ⚡ The top score for Coding is claude-fable-5.2; Everyday questions puts Balanced first.
- ⚡ The "Recommended" label, the "Recommended" filter and **Recommended only** follow the new list.
- ⚡ GLM models carry the Z.ai mark; `jev-*` models (where your list has them) get a TypeSafe group of their own.
- 🆕 When you update by hand, a panel at the bottom right shows the step, the time so far and the result.
- ⚡ A version published less than an hour ago is not announced yet; the **Self-check** tab says it was just published.
- ⚡ Automatic updates (off by default) only install a version that has been out for 24 hours.
- ⚡ When the same version keeps failing, the wait before the next try doubles each time, from 24 hours up to 8 days.
- ⚡ These update changes start with 0.11.0 and do not apply to the update to 0.11.0 itself.
- 🆕 The plugin can be installed on DSH 0.4.x, checked on 0.4.0-alpha.1.

For earlier versions, see the [version list on npm](https://www.npmjs.com/package/@model-go/dsh-modelgo-provider?activeTab=versions).
