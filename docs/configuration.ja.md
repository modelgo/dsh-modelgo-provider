[← README に戻る](README.ja.md) · [简体中文](configuration.zh.md) · [English](configuration.en.md) · **日本語** · [한국어](configuration.ko.md)

# 設定

すべて任意です。プロファイルの `cordis.patch.yml` でプラグインの行を上書きします。

```yaml
- id: modelgo
  config:
    sites:
      modelgo:
        models:                   # 空でない場合：ここに挙げたモデルだけを提供
          - id: some-new-model
            contextWindow: 256000
            input: [text, image]
            reasoningLevels: [low, high]        # off は書かない：下記参照
```

| フィールド | 既定値 | 意味 |
|---|---|---|
| `sites.modelgo.enabled` | `true` | モデルピッカーに ModelGo を表示する |
| `sites.modelgo.apiKeyEnv` | `MODELGO_API_KEY` | キーを保持する資格情報の参照名 |
| `sites.modelgo.baseURL` | `https://api.modelgo.ai` | サイトのアドレス |
| `sites.modelgo.displayName` | `ModelGo` | ピッカーでのグループ名 |
| `sites.modelgo.headers` | なし | 追加の HTTP ヘッダー |
| `sites.modelgo.models` | `[]` | 空ならサイトにあるすべてのチャットモデルを、一覧があればそのモデルだけを提供 |
| `sites.modelgo.picker` | すべて表示 | そのうちピッカーに表示するモデルと表示名。プラグインページが書き込みます |
| `imageTool.enabled` | `false` | 画像ツールを提供する。画像 1 枚ごとに課金されます |
| `imageTool.model` | なし | 画像モデル。未指定ならツールを提供しません |
| `imageCompare.enabled` | `false` | **Images** タブの画像モデルの比較。オンの間は、画像ごとにプロンプト、モデル、設定を保存します（[ネットワークとプライバシー](privacy.ja.md)を参照） |
| `pricing.enabled` | `true` | ModelGo の公開価格を読み取り、呼び出しごとの費用を推定して使用量を記録する（オフにすると使用量を記録せず、セッションの ModelGo タブも表示しません） |
| `peakHint.enabled` | `true` | メッセージ入力欄の上にピーク時間帯のヒントを表示する（`pricing.enabled` がオフの間も表示しません） |
| `insight.enabled` | `true` | **Insight** タブ。タブを開くとこのコンピューターのセッションログを読んで集計する。オフのときは読みません（[ネットワークとプライバシー](privacy.ja.md#insight-が読み取る内容と保存する内容)を参照） |
| `autoUpdate.enabled` | `false` | アイドル時にプラグインを自動で更新する（事前に知っておくべき 2 つのことを含め、[自動更新](updates.ja.md)を参照）。オフのときは、新しいバージョンをプラグインページで **Update** とともに案内します |
| `newModelNotice.enabled` | `true` | Models タブを開くまで、サイドバーの ModelGo の横に新しいモデルの件数を表示する。「New」タグとフィルターはどちらの場合も残ります（`pricing.enabled` がオフの間も表示しません） |
| `pickerMarks.enabled` | `true` | 会話のモデル選択とモデルボタンに、ベンダーのアイコンと「New」・割引ラベルを表示する。オフにすると DSH 本来の表示に戻る（Models タブはそのまま） |
| `voice.enabled` | `false` | **Voice call**（音声通話）：DSH のウィンドウ内で話してパソコンを操作し、いつでも割り込める。通話中の音声は ModelGo のリアルタイム音声モデルに送られ、使用量に応じて課金されます（[ネットワークとプライバシー](privacy.ja.md#音声通話)を参照） |
| `voice.quick` | `true` | 通話中、アプリやサイトを開く、検索する、音量を変える操作を、メインモデルもクリックも介さずすぐに行う。DSH とウィンドウが同じ Mac にあるときだけ使えます（[ネットワークとプライバシー](privacy.ja.md#音声通話)を参照） |
| `voice.bar` | `true` | 通話中にほかのアプリが前面にある間、画面右上に小さなバーを表示する。今のステップ、停止ボタン、マイクのスイッチがあります。DSH とウィンドウが同じ Mac にあるときだけ使えます（[ネットワークとプライバシー](privacy.ja.md#音声通話)を参照） |
| `voice.idleSeconds` | `90` | 通話中に無音がこの秒数続くと、マイクをオフにして切断する。60〜300 |
| `answerCompare.enabled` | `false` | **Compare answers**（回答の比較）：1 つの質問に 2〜3 個のモデルが答える **Answers** タブを追加する。モデルごとに使用量に応じて 1 回ずつ課金され、直近 20 回分をこのパソコンに保存する（[ネットワークとプライバシー](privacy.ja.md#回答の比較)を参照） |
| `vision.enabled` | `false` | **Pictures for models that cannot see**：画像を見られないモデルに渡した画像を、メッセージと一緒に、見られるモデルへ先に送って文章にする。新しい画像ごとに呼び出しが 1 回増え、使用量に応じて課金（[ネットワークとプライバシー](privacy.ja.md#画像を見られないモデルのための画像)を参照） |
| `vision.model` | 自動 | 画像を見るモデル。空のときは、プラグインの推奨のうち、キーで使え、自分で隠していない最初のもの |
| `vision.perTurn` | `10` | 1 ターンで見る新しい画像の上限。1〜50。サブエージェントは別に数える |
| `vision.instead` | `false` | 別のプラグインがすでにこれらのモデルに画像対応を加えていても、こちらを使うか。プラグインページが書き込む |
| `pricing.catalogURL` | サイトに応じる | 価格カタログのアドレス。空ならサイトのアドレスに合うものを選びます |
| `catalogTtlMs` | `600000` | 取得したモデル一覧を再利用する時間 |
| `streamIdleTimeoutMs` | `300000` | この時間応答がないストリームを中止する |
| `retryPolicy` | DSH の既定 | モデルへのリクエストの再試行ポリシー |

モデルの項目には `id` が必須で、`name`、`contextWindow`、`maxTokens`、`input`、`reasoningLevels`、`api`（`openai-completions`、`anthropic-messages`、`openai-responses` のいずれか）を任意で指定できます。

## 推論レベル（`reasoningLevels`）

モデル選択に表示するレベルを `off`、`minimal`、`low`、`medium`、`high`、`xhigh`、`max` から指定します。モデルが対応しているものだけを書いてください。指定しない場合はプラグインに同梱したレベルを使い、指定した場合はその一覧だけを使います。

レベルを書くことで決まるのは、そのレベルを表示するかどうかだけです。プラグインに同梱済みのレベルなら（`off` は後述）、送る内容は書かないときに選んだ場合とまったく同じです。同梱していないレベルは、レベル名のまま送ります。レベルを区別しないモデルもあり、その場合はレベルを多く書いても効果は変わりません。

以下の `off` の規則は、自分で書いた一覧だけに適用されます。`reasoningLevels` を書かないときの動作は変わりません。

`off`（推論しない。メニューでは Off）が有効なのは、そのモデルの推論をオフにする方法がプラグインの同梱データにある場合だけです（deepseek-flash など）。次の場合は `off` を書いても Off を表示しません。ほかのレベルはそのまま使えます。

- 推論をオフにできないと同梱データにあるモデル（gpt-6.3-astra など）。
- オフにする方法がプラグインにわからないモデル（公開直後で未登録のモデルや、`api` でプロトコルを変えた結果、オフにする方法が使えなくなったモデルなど）。同梱データで `none` によりオフにするモデル（gpt-6-sol など）は、Responses に変えても Off を表示します。
- `off` だけを書いた場合。ほかのレベルが少なくとも 1 つ必要です。

Off を表示しないときは、**Models** タブのそのモデルの下に理由を表示します。

Off を表示していても、推論しないとは限りません。一部のモデル（claude-opus-5.5、glm-5.3 など）は Off を選んでも推論することがあります。[仕組みと対応プロトコル](protocols.ja.md)を参照してください。

## 最大出力（`maxTokens`）

ModelGo はリクエストの実行前に、最大出力の分の費用を残高から確保し、使わなかった分を戻します。最大出力がコンテキスト全体に近いと、一度のリクエストで多くの残高が確保され、残高が少ないと拒否されやすくなります。そのため、プラグインが送る値には上限があります。

| 値の出どころ | 送信する最大値 |
|---|---|
| `maxTokens` の指定なし、または DSH 自身が指定（コンテキストの圧縮など） | 128,000。モデルの出力上限がわかっている場合は、それも超えません |
| 指定した `maxTokens`（モデルの出力上限がわかっている場合） | そのモデルの出力上限。上限がコンテキスト全体とほぼ同じ場合は、コンテキストの半分 |
| 指定した `maxTokens`（モデルの出力上限がわからない場合） | 128,000 |

わかっている出力上限は、ModelGo が公開している値とプラグインに同梱したデータによります。指定した値が上限を超えると、**Models** タブのそのモデルの下に、指定した値、実際に送る値、理由を表示します。上限より小さい値は、そのまま送ります。
