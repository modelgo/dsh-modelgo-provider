[← README に戻る](README.ja.md) · [简体中文](development.zh.md) · [English](development.en.md) · **日本語** · [한국어](development.ko.md)

# 開発

```sh
npm test                 # ユニットテスト（ネットワーク不要）
npm run smoke:e2e        # 実際の dsh + ローカルのモックゲートウェイ：2 つのチャットプロトコルと画像ツール
npm run smoke:voice      # 実際の dsh + ローカルの模擬音声サービス + 実際の Chrome：音声通話
npm run smoke:bar        # macOS のみ、手動：音声通話のバーを数秒間実際に表示して確認
npm run smoke:live       # 環境変数のキーを使い、実際のサイトを読み取り専用で確認
npm run release:check    # リリース前の確認：変更履歴に「未リリース」の節が残っていないこと
node scripts/mock-gateway.mjs   # モックだけを起動し、キー入力欄を手動で試す
node scripts/official-prices.mjs   # カタログの割引前価格をベンダーの公開価格と手動で照合（書き込みなし）
```

`scripts/official-prices.mjs` は、リリース前に手動で実行する確認ツールです。CI には含まれず、定期実行もしません。models.dev と LiteLLM からベンダーの米ドル建て公開価格を読み取り、ModelGo の価格カタログと比較して結果を表示します。`--write` を付けると `data/official-prices.json` を更新します。`catalog_verified` は確認済みでページに「Official price」と表示するモデル、`catalog_overstated` は割引前価格がベンダーの公式価格より高いと人が確認し、割引を表示しないモデルです（現在は該当なし）。カタログ価格を上回る補足価格は、ベンダーのページでまだ 1 件ずつ確認していないため、`--write` では `scripts/official-prices-pending.json` に置きます（プラグインは読み取らず、パッケージにも含まれません）。確認後に `--with-supplements` で同梱のリストに書き込みます。IPv6 で応答が止まる場合は、先に `NODE_OPTIONS=--network-family-autoselection-attempt-timeout=500` を設定してください。

実行するたびに、手作業で確認する項目を最後に表示します。`models` に手入力した公式価格（現在は DeepSeek の 2 モデル）は、ピーク時間帯も含めてベンダーのページと照合し、`checked_on` を更新します。`catalog_verified` のうち `currency` が `CNY` の人民元価格（GLM、Kimi、MiniMax、StepFun、Qwen）は、`source` にあるベンダーの中国本土向け価格ページと 1 件ずつ照合し、価格と `checked_on` を更新します。`--write` はこれらを変更せず、当日に確認したものとしても扱いません。ページに載っていない単価は `unconfirmed` に書きます。プラグインはそれを公式価格として使いません。為替レートはベンダー単位で逆算するため、人民元価格の各項目には `vendor` が必要です。スクリプトは、カタログの現在の為替レートも表示します。カタログが確認済みの価格と合わない場合や、レートを逆算できない場合は、出力の最後（NEEDS ACTION）にまとめ、終了コード 3 を返します。models.dev の中国本土向け価格は、共通レートを求めてから 1 件ずつ比較します。1.5% を超えてずれた価格と、カタログのレートとの差が 3% を超えた場合（カタログ全体が同じ比率でずれたときは、これかベンダーのページでしか気付けません）は、確認を勧める項目として表示し、終了コードは変えません。`--out` に新しいファイルを指定した場合、手作業で管理する内容は `data/official-prices.json` から読み取ります。`lib/official.js` の祝日表 `CN_HOLIDAYS` は**毎年更新が必要**です。中国国務院が翌年の祝日を発表したら（通常は年内）、その年を追加してください。登録のない年は、ピーク時間帯の DeepSeek の呼び出しを公式価格と比較しません。

`smoke:e2e` には `PATH` 上の `dsh`（または `DSH_BIN`）が必要です。パッケージ化した tarball を隔離した `DSH_HOME` にインストールし、実際のキーは使いません。

## 確認済みの DSH バージョン

CI では 0.2.1-rc.2、0.2.2-rc.1、0.2.2-rc.5、0.2.3-alpha.4、0.3.0-rc.2、0.4.0-alpha.1、0.4.1-alpha.2 で本プラグインを実行しています。0.4.x は 0.4.0-alpha.1、0.4.0-rc.2、0.4.1-alpha.2 で確認しています。

## バナーの再作成

```sh
node scripts/render-banner.mjs           # 最新の価格を読み取り、2 言語の静止画と動画を描き直す
node scripts/banner-prices.mjs           # 例に使えるモデルと価格を一覧表示
node scripts/banner-prices.mjs --check   # バナーの数字が価格カタログと合わなければエラー
```

- Chrome と libwebp（`brew install webp`）が必要です。レイアウトと文言は `docs/images/banner-src/banner.html` にあります。
- バナーの価格は手入力しません。スクリプトが公開価格カタログを読み取り、`data/official-prices.json` で公式価格を確認済みのモデルだけを使います。どのモデルを載せるかは `scripts/banner-prices-lib.mjs` の `PICKS` で決めます。
- `docs/images/sponsors/` は以前のバナーです。npm に公開済みのバージョンの README が今も表示しているため、削除しないでください。
