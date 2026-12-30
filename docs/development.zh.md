[← 返回 README](../README.md) · **简体中文** · [English](development.en.md) · [日本語](development.ja.md) · [한국어](development.ko.md)

# 开发

```sh
npm test                 # 单元测试，不联网
npm run smoke:e2e        # 真实 dsh + 本地模拟网关：两种对话协议和生图工具
npm run smoke:voice      # 真实 dsh + 本地模拟的语音服务和真实 Chrome 页面：语音通话
npm run smoke:bar        # 只在 macOS 上手动跑：在屏幕角落真的弹出语音通话的悬浮条几秒并自检
npm run smoke:live       # 用环境变量里的密钥对真实站点做只读检查
npm run release:check    # 发版前检查：更新记录里不能还有「未发布」一节
node scripts/mock-gateway.mjs   # 单独启动模拟网关，手动试密钥输入框
node scripts/official-prices.mjs   # 手动核对价格目录的折前价和厂商公开价，只读不写
```

`scripts/official-prices.mjs` 是发版前手动跑的核对工具，不在 CI 里，也没有定时任务。它从 models.dev 和 LiteLLM 读厂商的美元公开价，和 ModelGo 价格目录对比后打印结果；加 `--write` 会更新 `data/official-prices.json`：`catalog_verified` 是核对一致、页面叫“官方价”的模型，`catalog_overstated` 是人工确认折前价高于厂商官方价、页面不显示折扣的模型（目前没有）。比目录高的补充价还没有逐个和厂商官网核实，`--write` 只把它们写进 `scripts/official-prices-pending.json`（插件不读、不进安装包），核实后再用 `--with-supplements` 写进发布的清单。连不上 IPv6 时先设 `NODE_OPTIONS=--network-family-autoselection-attempt-timeout=500`。

每次运行都会在最后列出“需人工核对”的项目：`models` 里手填的官方价（目前是 DeepSeek 的两个模型）要对着厂商页面看价格和高峰时段，核对后改 `checked_on`；`catalog_verified` 里 `currency` 为 `CNY` 的人民币价（GLM、Kimi、MiniMax、阶跃星辰、通义千问），要对着 `source` 指向的厂商中国区价格页逐个复核，改价格和 `checked_on`，`--write` 不会改它们，也不会把它们算成当天核对；官网查不到的单价写进 `unconfirmed`，插件不把它当官方价。每条人民币价都要写 `vendor`，汇率按厂商反推。脚本会写明目录今天的汇率。目录和核对价对不上、或反推不出汇率时，单独列在输出最后（NEEDS ACTION），退出码为 3。models.dev 的中国区价格先求共同汇率再逐个比，差 1.5% 以上的，以及目录汇率和它相差 3% 以上的（整个目录按同一比例写错时只能靠这一条或厂商页面发现），列在“建议复核”里，不影响退出码。`--out` 指向新文件时，人工维护的内容从 `data/official-prices.json` 读。节假日表 `CN_HOLIDAYS`（`lib/official.js`）**每年都要维护**：国务院公布下一年放假安排后（一般在年底前）加上那一年，没加的年份，DeepSeek 高峰时段的调用不和官方价对照。

`smoke:e2e` 需要 `PATH` 里有 `dsh`（或设置 `DSH_BIN`）。它把打包产物装进隔离的 `DSH_HOME`，不使用真实密钥。

## 验证过的 DSH 版本

CI 在 0.2.1-rc.2、0.2.2-rc.1、0.2.2-rc.5、0.2.3-alpha.4、0.3.0-rc.2、0.4.0-alpha.1、0.4.1-alpha.1 上运行本插件；0.4.x 在 0.4.0-alpha.1、0.4.0-rc.2 和 0.4.1-alpha.1 上验证过。

## 重新生成横幅

```sh
node scripts/render-banner.mjs           # 读取实时价格，重画中英两版的静图和动图
node scripts/banner-prices.mjs           # 列出可以用作例子的模型和价格
node scripts/banner-prices.mjs --check   # 横幅上的数字和价格目录对不上时报错
```

- 需要 Chrome 和 libwebp（`brew install webp`）。版面和文案在 `docs/images/banner-src/banner.html`。
- 横幅上的价格不手填：脚本从公开价格目录读取，只用 `data/official-prices.json` 里核对过官方价的模型。选哪几个模型由 `scripts/banner-prices-lib.mjs` 里的 `PICKS` 决定。
- `docs/images/sponsors/` 是旧版横幅，不要删：npm 上已发布版本的 README 还在引用。
