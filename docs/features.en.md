[← Back to the README](README.en.md) · [简体中文](features.zh.md) · **English** · [日本語](features.ja.md) · [한국어](features.ko.md)

# Features in detail

The plugin interface is in Chinese and English; the **Images** tab, the bar of a voice call and the **Answers** tab are in Japanese and Korean too, following the language of DSH.

## Key and connection

The top of the **ModelGo** page in the left sidebar always shows the key in use (only its first and last few characters, such as `mgk_ab…a3f9`), the connection, **Replace key** and **Console**, whichever tab is open. Without a key, the page opens on the **Get started** tab. When the key stops working in a conversation, a note under the reply says why and offers **Replace key**.

The same field is in the [ModelGo](https://modelgo.ai/?utm_source=dsh-market&utm_medium=sponsorship&utm_content=market_first_plugin&campaign_id=dsh-market&ad_group_id=market_first_plugin) row of **Settings → Models**. Saved keys are masked. Select **Replace key** to enter a new key.

The key is checked against the site before it is saved, so a mistyped key is refused on the spot. It is kept in the DSH credential store, never written to a config file and never shown again.

## Balance and limits

For personal accounts, the dashboard shows the account balance and available key quota. Hover over or focus the info icon next to the quota to see how Guardrails budgets affect it; a quota with no limit has no icon. Open **Quota details** for the key name, limits, budget usage and reset times. Team keys show only the available quota, key limits and shared budget status. If a call fails due to insufficient funds, the conversation offers **Top up** and **Try again** (requires DSH 0.2.2-rc.2 or later). The panel stays hidden on unsupported gateways. If the gateway requests a retry, the panel shows the last available data and its timestamp.

ModelGo sets money aside before a request goes out, and returns what is not used. When the balance, or what the key can still spend, may not cover one request, the plugin says so and never stops the request:

- In Pick by use on the **Models** tab, the models it covers come first. The others are marked **Your balance may not cover one request**.
- When it may not cover one request to the default model for new sessions, a line at the top of the page says so. Each model is remembered for itself: once closed, the line stays away for that model until the balance has covered it again.
- When a request in a conversation is refused for this reason, the note gives the balance and about how much is set aside, and offers a recommended model that the balance covers. **Continue with …** switches to it and tries again (requires DSH 0.2.2-rc.2 or later); it also becomes the default for new sessions. The choice is checked once more at the click; if the session has gone on by the time the model is switched, nothing is sent again and the note only says that the model changed. A used-up balance, money held by requests still running, a key or budget limit, and billing being unavailable each have their own explanation.
- When you come back from **Top up**, the balance is checked at once, then about every 30 seconds for up to 5 minutes; it stops when you leave that session or page. If you come back after that, it is checked once more. More available balance is reported as such, and **You can try again** only where it is certain to cover the request. Where the key's limit is in the way, the note points to the limit.

The amount set aside is an estimate from the prices and the size of the request, so it is always given as “about”. Where the balance cannot be seen, as with a team's key, none of this is shown, and a refused request only says that the balance or a limit does not cover it; with a team's key, ask your admin. After you change the key or the address, the amounts of an earlier refusal are no longer shown.

## Choose which models to show

On the **Models** tab of **Plugins → ModelGo**, models are grouped by vendor. Switch them on or off one by one or a whole group at once, search, filter by Recommended, Image input or Discounted (hidden models are under **More filters**), sort by discount, rename them, or keep only the recommended ones. To rename a model, point at its row and select the pencil beside its name; an empty name brings the default back. In a narrow window and on a touch screen the pencil always shows, and Tab reaches it too. Every change takes effect and is stored as soon as you make it, **Restore defaults** included. Models the site adds later appear by themselves, or wait until you switch them on.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/screenshot-models-en-dark.png">
  <img alt="The Models tab of the ModelGo page: the connection, the masked key, Replace key and Console at the top; one small line says voice calls can be turned on; two cards, Pictures for models that cannot see and Compare answers, both switched off; the next line names the price source, currency, how many models are priced and when they were read; Pick by use lists three models for Coding, each with its score, cost per task, price and New chat; then a search box, the filters and By discount; the Claude group is open, each row showing the model, icons for what it takes and gives, the ModelGo price and a switch, and a discounted one also the discount badge" src="images/screenshot-models-en-light.png" width="100%">
</picture>

## Pick by use

**Pick by use** on the **Models** tab lists up to three models each for **Coding**, **Everyday questions**, **Long documents**, **High volume, low cost** and **Images and photos**, each labelled for what it is picked for: **Top score** (highest in the matching ranking on modelgo.ai among the models that qualify, whatever it costs), **Balanced** (the highest score among those with at least 80% of that score for at least a third less, and above the budget one) or **Budget** (the most score per dollar among those with at least 70% of that score for at least a third less). Each comes with its score, its cost and the price (**Balanced** and **Budget** also say how much less they cost than the top scorer), and **New chat** to start with one (where DSH supports it). Each model is compared only at its top-scoring reasoning level; a new chat does not set that level. A model is dropped first when another that qualifies costs no more (or has no higher blended price), scores no lower, and is better on at least one of the two; then different vendors come first, and a label nothing qualifies for is left out. Coding goes by the coding ranking, the rest by the chat ranking; cost is the cost per task in the ranking, or the blended price (3 parts input to 1 part output) for Everyday questions and High volume, low cost. Everyday questions compares only results that ranking timed within 30 seconds; the site ranks neither long documents nor images, so those two first keep only models that fit (context and price rules, or image input and the model description) and then go by the chat score. Each use states what it goes by. The list ships with the plugin, with the date it was checked. A model that is withdrawn, not available to your key, without a price or more than 25% dearer is left out, and a list not checked for more than 90 days is not shown at all. The Recommended label and **Recommended only** follow the same list.

## Compare answers

Two or three models answer the same question at once, side by side, with their speed and cost. Off by default: turn on **Compare answers** on the **Models** tab and an **Answers** tab appears. Turning it on costs nothing.

- **Text answers only.** No tools, no reading or writing of files, and nothing from any conversation is sent: each model gets only the question you write. The model in a conversation cannot start a comparison; only your click on the send button does.
- **Before you send.** A few models you often use are chosen for you, a cheap one among them. A question can have up to 4,000 characters. Each model and the send button show about how much it will cost. **Each model writes at most** 2,000, 4,000 (the default) or 8,000 tokens, thinking included; a model stops at the limit, so its answer may be incomplete.
- **While they answer.** Text appears as it is written. Under each answer are the time to the first text, the total time, the length and the cost. Stop one, or all of them. One that fails does not affect the others, and nothing is sent again by itself.
- **Continue with this** opens a new conversation with that model selected and the question and answer in it, at no cost. That model also becomes the default for new conversations. If the answer cannot be taken along, an empty conversation opens with the model selected and the question filled in, and says so; the question is also copied to the clipboard. Without a workspace, DSH is asked to make its default one; if it cannot, you are asked to create one first.
- **Recent comparisons.** The last 20 are kept on this computer, to look at again or clear. One that another DSH is still writing can be seen here but not stopped. See [Network and privacy](privacy.en.md#comparing-answers). For what is charged, see [Cost estimates](costs.en.md#what-comparing-answers-costs).
- Answers are shown as plain text: no web code in them runs and no picture is loaded. Once an answer is taken into a conversation, DSH displays it and may load pictures.
- With cost estimates off (`pricing.enabled: false`) answers cannot be compared, because the price could not be shown first. Models without a public price are not listed.

## Insight

The **Insight** tab adds up every DSH session on this computer, whatever the provider. The first time you open it, it reads the session logs in the background and shows what it has so far; after that it reads only what is new. Until you open it, nothing is read.

- **Session overview:** tokens, model calls, cache hits, sessions, turns, tool calls, active time and first token latency. Select a day in the last 13 weeks of activity to filter sessions. Explore usage trends by provider, input and output, or cost, and token distribution by provider, model or project. Missing usage and failed attempts are listed separately. Choose today, the last 7 or 30 days, all time or a custom range.
- **Cost comparison:** the tokens of calls to other providers, priced at the vendor's official price and at ModelGo's price as they were at the time of the call, and the difference. When ModelGo would be dearer it says so. Only models whose official price has been checked are compared, and currencies are listed apart. The other calls are counted with the reason and get no amount. Calls through ModelGo's gateway count as ModelGo's own, and models running on this computer or a private network (Ollama or LM Studio, say) get no amount; both are told by the provider's name and the address DSH has for it now. Prices to compare with are noted whenever the plugin reads the site's prices, and from time to time once you have opened Insight; calls without a price of their time are left out. What you actually paid the other provider may differ.
- **Estimated cost:** calls through ModelGo use the estimate in the usage record, except those of sessions whose log is gone or could not be read; records with a cost that match no call in a log (a title being made, for example) are left out too, and the page says how many; calls to other providers use the vendor's official price at the time of the call, and only for models whose official price has been checked. Calls without a price count tokens only, and the page says how many there are. Currencies are drawn and written apart.
- **Token and time breakdown:** the share of the system prompt, tool definitions, your messages, injected context, skills, tool calls, thinking and replies; and how long went to waiting for the model, thinking, replying, writing tool arguments and running tools. Time spent waiting for you is given apart.
- **Projects, skills, tools and commands:** counted over all time, whatever period is chosen. Choose a name to list only the sessions that used it.
- **Sessions:** a compact list by default, one line each with its latest activity, tokens, estimated cost and the difference with ModelGo. Switch to cards to see the current context, turns and last message as well. Search, sort, or narrow them to a project.
- **One session:** split into tabs. **Usage** has its tokens, estimated cost, time, token and time breakdown and cost comparison. In **Context**, the timeline draws what each call was sent, with a curve of duration, output speed or cache hits over it; the context browser lists everything a call was sent, compares it with the one before, and opens each item's text, and for the system prompt it also gives the share of each section, prefix and suffix included. **Activity log** has context events, file activity and commands. A session that used subagents also has **Fleet**. The session's **ModelGo** tab has the same context view under **Context insight**.
- **Fleet:** when a session used subagents, see who started whom, when each was at work, what they told each other, their tasks, and the files each one touched.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/screenshot-insight-en-dark.png">
  <img alt="The session overview of the Insight tab (last 30 days, sample data): at the top, Estimated savings with ModelGo gives the total and lists three models with their calls, official price, ModelGo price and the difference, says how many calls are excluded, and has Try ModelGo at the right; then eight figures for tokens, model calls, cache hits, sessions, turns, tool calls, total duration and average first token latency; below, activity cells over 12 months, usage over time and the usage mix, and rings for the token and time breakdown" src="images/screenshot-insight-en-light.png" width="100%">
</picture>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/screenshot-insight-session-en-dark.png">
  <img alt="One session in Insight (sample data), with the tabs Usage, Context and Activity log under its title and Context chosen: on the left the current context, 42% used, and the context timeline with turn 4, step 3 chosen, giving that call's usage, duration and messages; on the right the context browser lists what the call was sent, with the system prompt opened into prefix, rules and suffix and the share of each" src="images/screenshot-insight-session-en-light.png" width="100%">
</picture>

The shares of each class are estimated from the size of the content; the totals are the token counts the provider reported. For what is read and kept, see [Network and privacy](privacy.en.md#what-insight-reads-and-keeps).

## Self-check

On the **Usage** tab, open **Self-check and updates** at its foot. It checks by itself the first time you open it, and **Run again** repeats it: it goes through the DSH version, network, key, model list, protocols and image tool, and says what to do next. It calls no model and costs nothing.

**Plugin updates** is in the same place: the version you have, a check for a newer one, and the **Update automatically** switch, off by default. **Copy diagnostics** gives you versions, counts and error codes to paste into an issue, without your key.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/screenshot-self-check-en-dark.png">
  <img alt="Self-check and updates, open at the foot of the Usage tab: everything works; DSH version, connection to ModelGo, API key, model list, model protocols and image tool, all six passed; below, Plugin updates with the version, Check now, and the Update automatically switch, off" src="images/screenshot-self-check-en-light.png" width="100%">
</picture>

## Generate images

1. Enable **Images in chat** under **ModelGo → Images**. Search by model or vendor and select a model.
2. Describe an image in a chat with tools, or select an example and choose **New chat** to edit and send the prompt. Preview, download or delete local images in **History**. Each of the four kinds has five examples; **Next** moves through them.

> [!WARNING]
> 💳 Every image is charged to your account at ModelGo prices. While the tool is on, the model calls it without asking you each time.

An image can take from several seconds to several minutes, depending on the model and quality. Images are kept in `plugin-data/dsh-modelgo-provider/images` inside your DSH directory and are never deleted automatically.

### Compare image models

Off by default. Turn on **Compare image models** under **ModelGo → Images**, and then:

- **Compare.** Write one prompt and choose 2–3 models and a size (square, landscape or portrait). The button says how many images it makes and about what they cost; nothing starts until you click it. The model in a conversation cannot start a comparison.
- **Results.** The images stand side by side, each with its model, time, size and estimated cost. One failure leaves the others alone, says why, and is never retried by itself.
- **Cancel.** **Cancel the rest** stops waiting. When you cancel, the connection drops or DSH stops partway, requests already sent may have been charged; your ModelGo bill is what counts.
- **History.** While it is on, every image, those made in chat too, keeps its prompt, model, settings and time beside it. Click an image in **History** to read or copy the prompt, or **Draw again**, with the price on the button. Older images still show, without a prompt.
- **Delete.** **Delete** in an image's details removes the image and its record together. You can still read and delete them after turning this off.

It needs prices: with `pricing.enabled` off, or for a model without a published price, there is no comparison.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/screenshot-image-en-dark.png">
  <img alt="A conversation asking for a drawing of an orange cat on a windowsill, with the generated picture, its file name, size and a Download link under it" src="images/screenshot-image-en-light.png" width="100%">
</picture>

## Pictures for models that cannot see

Models that take text only, such as DeepSeek V4 Pro and GLM-5.3, normally turn pictures away. Turn on **Pictures for models that cannot see** in the **Models** tab and you can paste a screenshot and ask, and the `read_image` tool works too: the plugin first sends the picture and your message to a ModelGo model that can see, which copies the text and describes the rest, and then gives those notes to the current model.

- **Who it is for.** Only chat models that take no pictures. Models that can see still look for themselves, and turning the switch off puts everything back at once: a picture not sent yet is not sent any more, one already on its way is still used and charged. The same goes for choosing another model that looks: the earlier one gets nothing further.
- **Which model looks.** `deepseek-flash` by default. On 2026-12-30 we tried 10 pictures of our own (errors, code, a table, mixed Chinese and English, charts, a form, a log in small print), twice each: it copied most exactly, in about 6 seconds and for about $0.0002 a picture outside peak hours. As long as you have not chosen one, `qwen4-35b-a3b` and then `glm-5.3-flash` take its place when your key cannot use it or you hid it from the model list. You can choose any model that can see; if that one is not available, no other takes its place unasked: new pictures are turned away until you choose again, and the descriptions you have are still used.
- **What it costs.** One more call per new picture; the card gives the rough cost at the price now. Within one DSH, the same picture with the same message is charged once, also after a restart; with another message it is looked at again. At most 10 pictures per turn (`vision.perTurn`), counted for each session; every sub-agent has its own count.
- **Only this turn's pictures.** Those you just sent, and those a tool read in this turn; a message you put in while the model works does not start a new turn. An older one without a description is neither looked at nor charged, for example after you switch from a model that can see, or after you stopped a turn (also when a notice from a background task wakes the conversation later): the current model learns that there is a picture nobody looked at, and asks you to send it again if it is needed. Older descriptions are still used.
- **Where you see it.** Under the reply: which model looked at how many pictures and for about how much, included in the turn's cost. **Usage** lists the calls under the model that looked, as “reading a picture”.
- **When it fails.** The conversation goes on, and the line under the reply says why and what to do, and about how much it cost if the failed call was charged. A paid request is never retried by itself; send the picture again to have it looked at again.
- **Which pictures.** PNG, JPEG, WebP and GIF, as DSH takes them; DSH shrinks large ones first. Other formats such as BMP are attached by DSH as ordinary files and are not looked at.
- **When another plugin already does this.** This one holds back and asks you on the card which of the two to use. If that plugin cannot list its models at the moment, this one also waits and checks again later.
- **Known limits.** With two DSH processes running, a picture both look at in the same moment is charged once in each; and when you clear the descriptions in one, a picture the other is looking at is still saved afterwards. If you type `[File "` yourself, the text from there on does not go to the model that looks at pictures, because DSH marks attachments the same way; the current model still gets all of it. If the plugin is installed or turned back on while a turn is running, pictures from before a message you put into that turn may not be looked at: the current model then says so and asks you to send them again.

The current model gets a description. Details can be missing, so it is no good for comparing pixels or counting tiny things. Text in a picture is passed on as material, marked as not being instructions. Who gets the picture and what stays on your computer: [Network and privacy](privacy.en.md#pictures-for-models-that-cannot-see).

## Logos and discounts in the model picker

In a conversation’s model picker and on its model button, every ModelGo model has its vendor’s logo beside its name; “New” and discount labels appear only while cost estimates are on and the catalog has the data for them (DSH 0.2.2 or later). “New” and the discount follow the same rules as on the Models tab.

To do without them, turn off **Logos and discounts in the model picker** at the bottom of the Models tab, or set `pickerMarks.enabled` to `false`. Logos and labels go and the picker has DSH’s own look again, without a restart: at once with the switch, and once DSH has read the file if you edit the configuration. The Models tab keeps its logos, “New” tags and discounts, and which models the picker lists and what they are called does not change.

## Newly launched models

When ModelGo launches models, the plugin puts no notice on the page; the top of the page holds only four short facts in small gray text. New models show quietly instead:

- ModelGo in the sidebar shows a count, "N new", or a dot on the collapsed rail (on DSH builds whose sidebar rows take extra content). **Opening the Models tab** counts as having seen them: the batch, image models included, goes into the list kept on this computer and the count goes away.
- On the Models and Images tabs, newly launched models carry a "New" tag, and the Models tab's **New** filter lists the chat models that carry it. Image models with the tag are not in the chat list, so under the filter a line above the list names them, with **Images tab**.

<img alt="Two screenshots side by side. Left: with new models, ModelGo in the sidebar shows 12 new; the top of the page holds only four short facts in small gray text, with no notice. Right: after opening the Models tab the count is gone, and the New filter lists the chat models tagged New" src="images/screenshot-new-models-en.png" width="100%">

What counts as new: only models your key can use and the website's price catalog lists. The "New" tag follows the catalog: a model it flags as new (`is_new`), or one not yet in the list kept on this computer. The sidebar counts only the latter. The first time (a new install, or the first start after upgrading to a version with this feature) there is no list yet. Rather than calling every model new, the plugin goes by the catalog's `is_new` flag, and for a model the catalog gives no flag, by a `released_at` within the last 30 days. Every other model goes straight onto the list. While the model list or the price catalog cannot be read, or the catalog lists none of the models your key can use, nothing is counted and the list is left as it is. A list file that is damaged or in a format the plugin does not know is kept as it is: nothing is counted, and nothing is written over it.

The **New model notifications** switch at the bottom of the Models tab, or `newModelNotice.enabled: false`, turns the sidebar count off; the "New" tags and the **New** filter stay. The feature reads the price catalog, so it is also off while `pricing.enabled` is off. Whether a new model appears in the model picker by itself is still up to **Default visibility for new models** on the Models tab (shown automatically by default).

## The floating bar of a voice call

On a Mac, a small bar appears at the top right of the screen when you switch to another app during a call. You can drag it elsewhere.

- It says what is going on, for example "Using the computer, step 3". When something needs your click it turns orange: go back to DSH.
- **Stop** ends the task under way, like Esc in DSH, and cuts off an answer being spoken. The call goes on.
- The microphone switch, also on the call bar in the DSH window: once the call bar says "Not listening", none of your voice is sent; until then, what you said before the click may still go out. Click again to turn it on: until it really is, the bar says "Microphone starting", and a click then turns it off. If it was off before a pause, it is still off when you go on talking. A sentence that had not been sent whole has to be said again.

The bar goes when you return to DSH, stop the task or the call ends. Switching to another window of the same app normally does not bring it up (it may while the bar has just started and does not know yet which app DSH is in). DSH and its window have to be on the same Mac. To do without it, turn off "Show a floating bar in other apps" in the voice call card of the **Usage** tab.
