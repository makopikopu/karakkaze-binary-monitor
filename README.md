# バイナリー部門の外部監視判定

オフラインレビュー用です。試験は通信・書き込みを禁止して実行します。Actions 用の dispatch.mjs は外部通信を含みます。注文・停止解除の処理はありません。
sample.json は架空の状態、broken.json は意図的に壊した入力です。

## 再現手順

Node.js 26.13.1 で確認。依存パッケージの追加は不要です。リポジトリ直下で実行してください。

PowerShell

~~~powershell
node --permission --allow-fs-read="$PWD" --test --test-isolation=none monitor.test.mjs dispatch.test.mjs discord.test.mjs
~~~

Linux / macOS

~~~sh
node --permission --allow-fs-read="$PWD" --test --test-isolation=none monitor.test.mjs dispatch.test.mjs discord.test.mjs
~~~

既存89件と追加30件、合計119件の合格を確認します。権限を制限していることも試験するため、上のオプションを使用してください。

## 判定と限界

- poll は読み取り関数と外部時計のミリ秒値 now を受け取ります。前回の privateState を次の previous に渡します。実行側が保存と排他制御を担当します。
- 生存確認が20分以上停滞、未来時刻、時刻逆行、停止、状態の取得失敗などを検知します。停止件数の増加も通知候補です。異常が続く場合は同じ通知を抑え、全項目が正常になった時点で復旧を1回返します。
- 公開用 publicRecord は照合時刻だけです。privateState と privateNotice は公開禁止です。入力本文、例外、パス、識別子もログに出しません。
- extended は既定で無効です。追加項目の試験には marketId、expiresAt、switchedAt、ordersEnabled、backupAt と外部で計算した直近の期限 backupDue を使います。市場切替の猶予は満期後10分です。追加項目の実データ連携は未検証です。
- 48時間分の試験は模擬時計で進めます。実運用の通知到達と再実行時の重複防止は後続の確認事項です。

判定部分の42件だけなら Node 22 でも次の方法で再現できます（前回のレビュー報告に基づく手順）。

~~~sh
node --permission --allow-fs-read=. monitor.test.mjs
~~~

## 手動起動用の設計（未稼働）

- main の workflow_dispatch のみ。MONITOR_ENABLED が文字列 true の場合だけ処理します。専用の concurrency グループを使い、実行中の処理はキャンセルしません。実行待ちの全件処理は保証しません。
- 外部起動元の MONITOR_DISPATCH は監視リポジトリの Actions 書き込みだけ。Actions に渡しません。組み込み権限は Contents 読み取りのみです。
- STATE_READ は非公開の状態リポジトリの Contents 読み取りだけ。Read ステップで既定の状態ファイルを取得し、使い捨てランナーの一時領域に本人専用で保存します。公開ログ、キャッシュ、成果物には出しません。
- NOTICE_WRITE は同じ非公開リポジトリの Issues 書き込みだけ。Check と Acknowledge でのみ使用します。両ステップでリポジトリ名と非公開設定を確認。GitHub のメタデータ読み取りを前提とします。両方とも main 限定の環境での秘密管理を稼働前に確認してください。
- NOTICE_ISSUE は専用の非公開 Issue 番号です。新規初期化時のタイトルと本文はともに binary-monitor-v1 の1行。本文は機械管理用で人が編集しないでください。初期化後の本文に判定状態、未送信列、最終送信内容・ID・確認時刻を保存し、同じ Issue に所有者宛ての通知コメントを追加します。権限のある閲覧者には本文と履歴が見えます。
- 通知前に保存し、一時的な保存失敗は合計3回まで試します。送信後の応答消失時は次の起動で同じ投稿者と本文を照合します。直近の対象コメントが100件以上の場合や不正な状態では処理を止めます。通知用トークンの所有者は makopikopu を想定しています。
- 監視の公開出力は完了時刻または定型エラーだけです。GitHub 自身の実行結果や実行時間は公開されます。稼働前に本物の秘密を使わず、非公開の試験先でログ・通知到達・復旧を確認してください。
- 初回保存前の継続障害、起動元の停止、ランナー停止、通知経路の長期障害では通知を保証できません。外部から最終成功時刻を確認する補助監視が必要です。拡張項目は今回も無効です。

仕様参照 [起動と排他制御](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax) / [Issues](https://docs.github.com/en/rest/issues/issues) / [コメント](https://docs.github.com/en/rest/issues/comments) / [状態の取得](https://docs.github.com/en/rest/repos/contents)

## 稼働前の必須確認（別途承認後）

1. MONITOR_ENABLED はリポジトリ変数で未設定または false のままにします。GitHub の Settings → Environments で monitor-main を先に作成します。自動作成時の初期状態には保護ルールがありません。
2. Deployment branches and tags を Selected branches and tags にし、Branch の main だけを完全一致で登録します。タグ、ワイルドカード、その他のブランチを許可しません。保護ルールが保存されていることを再確認します。
3. STATE_READ、NOTICE_WRITE、DISCORD_WEBHOOK_BINARY_ALERT は monitor-main の Environment secrets に限って登録します。リポジトリや組織から同名の鍵が継承されていないことも確認します。MONITOR_DISPATCH は外部起動元だけに置きます。鍵の値をログやレビューに含めません。
4. 専用の新規 Issue を使います。旧形式の保存済み本文や試験コメント用 Issue は流用しません。書き込み対象は非公開 Issue のみに限定します。
5. 手動試験と監視の接続試験を分けます。接続試験では別途承認後に、Discord 投稿とスマホ受信を異常・復旧それぞれで確認します。定期起動には別の承認が必要です。
6. 監視自体の停止に備え、外部から最終成功時刻を確認する手段を別途検討します。ジョブがスキップされた実行を成功と数えません。

## 保存状態が破損した場合

外部起動を止め、実行中の処理が終わってから、専用 Issue の本文と未送信列を非公開で保全します。時計のずれを確認し、直近の正常な本文と送信済みコメントを照合します。未送信分を失わないよう管理者が承認した正常な状態に戻し、単発で再検証します。復元元や送信状況が不明なら初期化せず停止を維持します。

[環境の保護ルール](https://docs.github.com/en/actions/reference/workflows-and-actions/deployments-and-environments) / [通知設定](https://docs.github.com/en/subscriptions-and-notifications/get-started/configuring-notifications)


## Discord 連携（起動設定は別工程）

- 試験専用の discord-test.mjs と監視用の delivery.mjs は transport.mjs を共有します。Webhook は Notify のみで使用し、discord.com の標準URLだけを許可します。漏えい時は削除・再発行・環境への再登録を行います。
- 台帳が正常な場合、新規異常、異常追加、全項目復旧は通常投稿。部分解消では復旧を出しません。異常が継続し未送信分がなければ、最後の送信確認から60分以降の最初の判定で再通知します。判定時刻が日本時間22時以上または4時未満の継続分だけ flags 4096 を付けます。再送は翌朝でも同じ本文・ID・印です。
- 非公開 Issue に保存し、コメントを予備記録として残します。送信待ちは古い順に1回最大3件。失敗時はジョブを失敗とし、確認済みの先頭分だけを確定します。応答消失や確定失敗では同一IDで重複し得ます。滞留時は新しい通知も遅れます。
- 台帳を取得・保存できない場合はジョブは失敗します。監視記録異常とその時点で独立判定した異常は、種類の数にかかわらず毎時1回の投稿にまとめます。日本時間22時から翌4時未満は flags 4096 でサイレント、昼は通常投稿です。台帳障害と実際の停止が重なると夜間の緊急音は鳴らず、投稿時点までに解消した異常は残らない場合があります。記録の復旧を推測しません。コメントだけ失敗した場合も保存済み通知は送信を試みます。
- 一時ファイルは使い捨てランナーで本人専用。通知は固定語のみで組み立て、公開ログには本文や通知IDを残しません。bot-state のファイルは読み取り専用です。

### 台帳障害と長期滞留

- 台帳障害時は日本時間の毎時0〜9分に限り、同じ時間帯に作成された最初の監視実行を公開の[実行履歴](https://docs.github.com/en/rest/actions/workflow-runs)から選びます。IDと表示時刻は時間単位です。再実行は対象外。障害が途中から発生した場合は次の時間帯まで待ちます。最初の実行がスキップ・遅延した場合はその時間の通知が欠ける可能性があります。
- 履歴も取得できなければ0〜4分だけ通知します。通常の5分間隔では1枠です。履歴の反映遅れ、臨時起動や再送では重複し得ます。IDは識別用で、Discord側の重複排除は保証しません。
- DiscordとIssueコメントの未送信列は各20件まで。超過時は古い分を件数・種類・集約対象の最終時刻の1件にまとめ、最新19件は個別に残します。要約から個別の順番や時刻は復元できません。
