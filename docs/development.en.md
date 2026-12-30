[← Back to the README](README.en.md) · [简体中文](development.zh.md) · **English** · [日本語](development.ja.md) · [한국어](development.ko.md)

# Development

```sh
npm test                 # unit tests, no network
npm run smoke:e2e        # real dsh + local mock gateway: both chat protocols and the image tool
npm run smoke:voice      # real dsh + a local stand-in for the voice model, in a real Chrome page: voice calls
npm run smoke:bar        # macOS only, by hand: really shows the floating bar of a voice call for a few seconds and checks it
npm run smoke:live       # read-only check against the real site, using the key from the environment
npm run release:check    # before a release: no changelog may still have an "Unreleased" section
node scripts/mock-gateway.mjs   # the mock on its own, to try the key field by hand
node scripts/official-prices.mjs   # check the catalog's pre-promotion prices against vendors' published prices by hand; writes nothing
```

`scripts/official-prices.mjs` is a manual check to run before a release; it is not in CI and nothing runs it on a schedule. It reads vendors' published USD prices from models.dev and LiteLLM, compares them with the ModelGo price catalog and prints the result; `--write` updates `data/official-prices.json`: `catalog_verified` names the models checked and called "official price" on the page, `catalog_overstated` those a person found to have a pre-promotion price above the vendor's, which show no discount (none today). Supplements above the catalog price are not yet confirmed one by one on the vendors' pages, so `--write` keeps them in `scripts/official-prices-pending.json` (never read by the plugin, not in the package); `--with-supplements` writes them into the shipped list once confirmed. If IPv6 hangs, set `NODE_OPTIONS=--network-family-autoselection-attempt-timeout=500` first.

Every run ends with a list that needs checking by hand: official prices typed into `models` (today the two DeepSeek models) have to be compared with the vendor's page, peak hours included, and their `checked_on` updated. The CNY prices in `catalog_verified` (`currency` is `CNY`: GLM, Kimi, MiniMax, StepFun, Qwen) have to be compared one by one with the vendor's mainland-China price page given in `source`; update the price and `checked_on` there, as `--write` never changes them nor counts them as checked that day, and name any price the page does not give in `unconfirmed`: the plugin does not use it as official. Every CNY entry needs its `vendor`, as the exchange rate is read back vendor by vendor. The script says what rate the catalog uses today. When the catalog no longer agrees with a checked price, or gives no single rate, that is listed last (NEEDS ACTION) and the exit status is 3. models.dev's China prices are compared at their own common rate: one more than 1.5% off, or a catalog rate more than 3% from theirs (the only sign, short of the vendors' pages, of a whole catalog wrong by one factor), is listed as worth a look and leaves the exit status alone. When `--out` names a new file, what is kept by hand is read from `data/official-prices.json`. The holiday table `CN_HOLIDAYS` in `lib/official.js` **needs an update every year**: add the next year once China's State Council has announced its public holidays, usually before the year ends. In a year that is missing, DeepSeek calls in peak hours are not compared with the official price.

`smoke:e2e` needs `dsh` on `PATH` (or `DSH_BIN`). It installs the packed tarball into an isolated `DSH_HOME` and uses no real key.

## DSH versions checked

CI runs the plugin on 0.2.1-rc.2, 0.2.2-rc.1, 0.2.2-rc.5, 0.2.3-alpha.4, 0.3.0-rc.2, 0.4.0-alpha.1 and 0.4.1-alpha.1. 0.4.x was checked on 0.4.0-alpha.1, 0.4.0-rc.2 and 0.4.1-alpha.1.

## Redrawing the banner

```sh
node scripts/render-banner.mjs           # read live prices, redraw the still and animated images in both languages
node scripts/banner-prices.mjs           # list the models that can be shown, with prices
node scripts/banner-prices.mjs --check   # fail when the banner no longer matches the price catalog
```

- Needs Chrome and libwebp (`brew install webp`). Layout and wording are in `docs/images/banner-src/banner.html`.
- Prices on the banner are never typed in: the script reads the public price catalog and uses only models whose official price is checked in `data/official-prices.json`. `PICKS` in `scripts/banner-prices-lib.mjs` says which models.
- Keep `docs/images/sponsors/`, the banner of earlier versions: the README of versions already on npm still shows it.
