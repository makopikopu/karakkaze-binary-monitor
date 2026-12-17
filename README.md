# バイナリー部門の外部監視判定

オフラインレビュー用です。実際の状態取得、外部送信、定期起動、注文、停止解除は行いません。
sample.json は架空の状態、broken.json は意図的に壊した入力です。

## 再現手順

Node.js 26.13.1 で確認。依存パッケージの追加は不要です。リポジトリ直下で実行してください。

PowerShell

~~~powershell
node --permission --allow-fs-read="$PWD" --test --test-isolation=none monitor.test.mjs
~~~

Linux / macOS

~~~sh
node --permission --allow-fs-read="$PWD" --test --test-isolation=none monitor.test.mjs
~~~

42件の合格を確認します。権限を制限していることも試験するため、上のオプションを使用してください。

## 判定と限界

- poll は読み取り関数と外部時計のミリ秒値 now を受け取ります。前回の privateState を次の previous に渡します。保存と排他制御は呼び出し側の責任です。
- 生存確認が20分以上停滞、未来時刻、時刻逆行、停止、状態の取得失敗などを検知します。停止件数の増加も通知候補です。異常が続く場合は同じ通知を抑え、全項目が正常になった時点で復旧を1回返します。
- 公開用 publicRecord は照合時刻だけです。privateState と privateNotice は公開禁止です。入力本文、例外、パス、識別子もログに出しません。
- extended は既定で無効です。追加項目の試験には marketId、expiresAt、switchedAt、ordersEnabled、backupAt と外部で計算した直近の期限 backupDue を使います。市場切替の猶予は満期後10分です。追加項目の実データ連携は未検証です。
- 48時間分の試験は模擬時計で進めます。実運用の通知到達と再実行時の重複防止は後続の確認事項です。

## 次段階の設計条件（未実装）

起動は外部からの workflow_dispatch だけとし、schedule、pull_request_target、外部投稿を起点とする処理は使いません。
起動用 MONITOR_DISPATCH は外部の起動元だけで管理します。STATE_READ は状態取得、NOTICE_WRITE は非公開 Issue 通知の各ステップだけに限定します。
各認証は対象リポジトリだけに限定し、順に Actions 書き込み、Contents 読み取り、Issues 書き込みを想定します。組み込みトークンは必要な読み取り権限だけに絞ります。
公開ログには機密情報や異常の詳細を残しません。通知の送信成功と判定時刻は別に扱います。
