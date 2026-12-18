# Discord 手動到達試験

このPRは独立した試験送信専用です。既存の監視判定、Issue通知、観測、発注設定には接続しません。定時起動はありません。

## オフライン検証

リポジトリ直下で次を実行します。Node 22.24.0 と標準機能のみを使い、実際の送信処理は模擬関数に差し替えます。鍵の入力は不要です。既存58件、追加31件、合計89件を確認します。

~~~sh
node --permission --allow-fs-read=. --test --experimental-test-isolation=none monitor.test.mjs dispatch.test.mjs discord.test.mjs
~~~

Node 26 では --experimental-test-isolation=none を --test-isolation=none に置き換えます。Node 22 の権限フラグ単独で通信遮断は保証されません。テストは実際の Discord に接続しません。送信用ファイルを直接実行しないでください。

## 実機試験は別途承認後

1. レビューとマージを終え、所有者が実送信を承認した場合に限ります。monitor-main の許可対象が Branch の main だけであることを確認します。Environment secret の名前は DISCORD_WEBHOOK_BINARY_ALERT です。値をチャット、コード、ログ、画像に残さないでください。
2. 非公開の試験先とスマホの通知許可、すべてのメッセージの受信設定、集中モードを確認します。スマホは Discord を前面に出さずに待ちます。
3. 所有者が Actions の Discord delivery test で main を選び、異常を1回起動します。投稿と通知を確認後、別の手動実行で復旧を選びます。再実行ボタンは使いません。既存の監視を有効化する必要はありません。
4. 次の欄は公開リポジトリに書き込まず、非公開の記録に転記します。通知が来なければ5分後と15分後に確認します。両方の投稿成功と端末到達を個別に確認するまで合格にしません。

|種類|通知ID|実行時刻 JST|Discord投稿時刻 JST|スマホ受信時刻 JST|音・重複|
|---|---|---|---|---|---|
|異常| | | | | |
|復旧| | | | | |

## 送信と障害対応

- 固定文と実行ID由来の短いIDを使います。自由入力や一斉呼び出しはありません。GitHubの入力値、実行時刻、成否は公開されます。
- HTTPS の discord.com の標準形式だけを許可し、リダイレクトは追いません。wait=true で返るメッセージIDとWebhookのIDを確認します。DISCORD_OK は投稿応答を確認した場合だけです。スマホへの到達は別に確認します。
- 1回10秒まで。通信障害・時間切れ・5xx・429のみ最大3回再送します。基本間隔は2、5、10秒。429は Retry-After と retry_after の長い方以上待ち、待ち時間が不明または累計150秒の待機枠を超える場合は打ち切ります。応答消失時には同じIDで重複する可能性があります。新規起動は別IDになります。
- DISCORD_FAIL_CONTEXT / INPUT / CONFIG は起動条件・入力・URLを確認します。HTTP は権限や設定、UNCONFIRMED は投稿の有無を確認します。RATE / TIMEOUT / NETWORK / SERVER は時間を置き、INTERNAL はコードを点検します。応答本文やURLを出力しません。失敗時は終了コード1です。
- 漏えいの疑いがあれば送信を中断し、Discordで対象Webhookを削除してから新規作成し、所有者が monitor-main に再登録します。公開範囲を調べ、試験前に再度承認を得てください。

[Discord Webhook](https://docs.discord.com/developers/resources/webhook) / [レート制限](https://docs.discord.com/developers/topics/rate-limits) / [メンション制御](https://docs.discord.com/developers/resources/message#allowed-mentions-object)
