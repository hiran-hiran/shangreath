# コヒーレント呼吸瞑想タイマー PWA 実装仕様書（v2 / 最終版）

## 1. 概要・目的・スコープ
リック・ルービン（Rick Rubin）が実践するコヒーレント呼吸法（5秒吸う・5秒吐く）をベースに、繰り返す呼吸サイクルの秒数と全体のセッション時間を自由にカスタマイズできるミニマルな呼吸瞑想タイマーPWA。

* **主な特徴**:
  * 中央の座禅シルエットの背後で光（円）が呼吸に合わせて滑らかに拡大・縮小する逆光演出
  * `吸う`・`止める1`・`吐く`・`止める2` の秒数および全体セッション時間の1秒単位カスタマイズ
  * フェーズ切り替わり時および完了時のみ鳴る Web Audio API による仏壇のおりん合成音（一定間隔のメトロノーム音なし）
  * 暗い空間でも眩しくない低輝度ダークUIと「呼吸のやり方」ガイドシート搭載
  * ビルド不要の静的構成（HTML / CSS / JS）による GitHub Pages ホスティングおよびオフラインPWA動作
* **動作スコープ（確定方針）**:
  * **フォアグラウンド実行前提**: アプリを開いた状態で使用することを前提とし、画面の自動ロック（スリープ）は **Screen Wake Lock API** で防止する。
  * **バックグラウンド再生は対象外**: 画面ロック中や別アプリ切り替え時の継続再生（`<audio>` 事前合成等）は実装せず、バックグラウンド移行時は安全に自動一時停止する。

---

## 2. ファイル構成（ビルド不要・静的構成）

GitHub Pages でそのまま配信できるよう、外部バンドラやフレームワークに依存しない最小ファイル構成とする。

```text
/
├── index.html          # メインUI、インラインSVGシルエット、設定シート、やり方シート
├── style.css           # ダークテーマ変数、100dvh・Safe Area対応、レイヤー設計
├── app.js              # タイマー制御、Web Audio API（おりん合成）、Wake Lock、Vibration、localStorage
├── manifest.json       # PWAマニフェスト（相対パス指定）
├── sw.js               # Service Worker（オフラインキャッシュ・更新戦略）
└── icons/
    ├── icon-192.png         # Android / Chrome ホーム画面アイコン (192x192)
    ├── icon-512.png         # スプラッシュ / インストールアイコン (512x512)
    └── apple-touch-icon.png # iOS Safari ホーム画面アイコン (180x180)
```

---

## 3. コア機能仕様：可変タイマー＆呼吸ロジック

### 3.1 繰り返す呼吸サイクル（4フェーズ構成）
1呼吸のサイクルを以下の4フェーズで構成し、各フェーズの秒数を **1秒単位** で変更可能にする。

1. **吸う (`inhale`)**: 設定範囲 `1 〜 60` 秒（デフォルト: `5` 秒）
2. **止める1 (`holdIn`)**: 設定範囲 `0 〜 60` 秒（デフォルト: `0` 秒）
3. **吐く (`exhale`)**: 設定範囲 `1 〜 60` 秒（デフォルト: `5` 秒）
4. **止める2 (`holdOut`)**: 設定範囲 `0 〜 60` 秒（デフォルト: `0` 秒）

* **0秒フェーズのスキップ仕様**:
  * `0` 秒に設定されたフェーズは有効フェーズ配列から除外（自動スキップ）する。デフォルトの `5 - 0 - 5 - 0` では `吸う(5s)` と `吐く(5s)` のみが交互に繰り返される。
* **クイックプリセット**:
  * **コヒーレント呼吸（基本）**: `5 - 0 - 5 - 0`
  * **ボックス呼吸**: `5 - 5 - 5 - 5`
  * **4-7-8呼吸**: `4 - 7 - 8 - 0`

### 3.2 全体のセッション時間と最終サイクル完了保証
* **デフォルト値**: `300` 秒（5分）
* **設定範囲**: `10 〜 3600` 秒（1秒単位の数値入力）、および `0` 秒（**無制限モード `∞`**）
* **クイック選択チップ**: `60秒` / `180秒` / `300秒` / `600秒` / `無制限`
* **セッション終了時のサイクル完了保証（必須要件・境界条件）**:
  * 全体の残り時間が `0` に到達した瞬間に強制終了してはならない。
  * 通常モード（`totalSec > 0`）において累計経過時間 `sessionElapsedSec >= totalSec` に達した時点で `isFinishingLastCycle = true` を立て、**実行中の1呼吸サイクルの最終フェーズ（`吐く`、または `holdOutSec > 0` の場合は `止める2`）が完了した直後（次のサイクルの `吸う` に入る直前）**に完了判定を行い、`completed` 状態へ遷移して終了のおりん（2連打）を鳴らす。
  * **最終サイクル中のUI表示**: `isFinishingLastCycle === true` の間は、全体時間表示を `0秒` のまま固定せず **`最後の呼吸`** に切り替える（タイマーのフリーズと誤認させないため）。

### 3.3 タイマー状態管理・絶対時刻ベース計測・バックグラウンド挙動
* **状態（State）**: `idle`（初期・リセット後） / `running`（稼働中） / `paused`（一時停止中） / `completed`（セッション完了）
* **絶対時刻ベースの経過時間計測（ドリフト＆時間飛び防止）**:
  * `requestAnimationFrame` のフレーム間 `deltaSec` 積算ではなく、**絶対時刻（`performance.now()`）との差分**で経過時間を算出する。
  * セッション開始時に `sessionStartMs = performance.now()`、フェーズ開始時に `phaseStartMs = performance.now()`、一時停止時に累計一時停止時間 `pausedDurationMs` を記録し、以下のように算出する。
    * `sessionElapsedSec = (now - sessionStartMs - totalPausedMs) / 1000`
    * `phaseElapsedSec = (now - phaseStartMs - phasePausedMs) / 1000`
* **バックグラウンド移行時の自動一時停止**:
  * `document.addEventListener("visibilitychange", ...)` を監視し、`document.visibilityState === "hidden"` になった瞬間にタイマーが `running` であれば自動で `paused` 状態へ移行する。これにより、復帰時の時間飛びやおりん音の多重発火を完全に防ぐ。

### 3.4 一時停止中（`paused`）の設定変更ルール
タイマーが一時停止中の状態で設定シートを変更した場合の挙動を以下のように明確に分離する。

* **タイマー構造に関わる変更（`inhaleSec` / `holdInSec` / `exhaleSec` / `holdOutSec` / `totalSec` / プリセット切替）**:
  * 変更が確定した時点でタイマーを自動的に **`idle` 状態へリセット** する（途中経過との整合性破綻を防ぐため）。
* **フィードバック・表示のみの変更（サウンドON/OFF、バイブレーションON/OFF、残り秒数表示ON/OFF）**:
  * **`paused` 状態をそのまま維持** し、閉じた後に元の位置から再開できる。

---

## 4. ビジュアル演出仕様：座禅シルエットと逆光サークル

### 4.1 レイヤー構造（奥から手前へ重ねる3層設計）
画面中央のステージ領域に以下の3要素を `position: absolute` で同心配置する。

1. **第1層（ベース背景）**: ディープチャコール（`#0B0D10`）の無地背景（有機ELディスプレイでの省電力化も兼ねる）。
2. **第2層（呼吸連動サークル / ハロー）**:
   * シルエットの背後に配置する淡い放射状グラデーションの円（`transform: scale(...)` で伸縮、`will-change: transform` 指定）。
   * 外周に最大膨張サイズ（`scale(1.0)` 相当）を示す極細のガイドリング（`1px solid rgba(216, 222, 230, 0.08)`）を固定表示し、吸気の到達目安を視覚化する。
3. **第3層（中央シルエットSVG）**:
   * 豊かな長髪と長い髭を蓄え、あぐら（座禅）を組み両手を膝に置いて静かに座る人物（リック・ルービンをイメージしたミニマルな影絵）を**インラインSVG**で配置する。
   * 塗りは背景より一段深い漆黒（`#040507`）とし、背後の円が拡大すると逆光によってシルエットの輪郭が浮かび上がる演出とする。

### 4.2 呼吸フェーズと円のアニメーション計算式
フェーズ内の進行度 $p = \min(1, \max(0, \text{phaseElapsedSec} / \text{phaseDurationSec}))$ に対し、正弦波イージングを適用して実際の呼吸に近い滑らかな加減速を実現する。

$$e = \frac{1 - \cos(\pi p)}{2}$$

* 最小スケール: $S_{\min} = 0.62$
* 最大スケール: $S_{\max} = 1.00$
* 待機時スケール（`idle` / `completed`）: $S_{\text{idle}} = 0.68$

| フェーズ / 状態 | スケール計算式 | 視覚変化 |
| :--- | :--- | :--- |
| **吸う (`inhale`)** | $S = S_{\min} + (S_{\max} - S_{\min}) \times e$ | 設定秒数かけてゆっくり拡大し、シルエット背後の光が広がる |
| **止める1 (`holdIn`)** | $S = S_{\max}$ | 最大サイズを維持して静止 |
| **吐く (`exhale`)** | $S = S_{\max} - (S_{\max} - S_{\min}) \times e$ | 設定秒数かけてゆっくり縮小し、光が中心へ収束する |
| **止める2 (`holdOut`)** | $S = S_{\min}$ | 最小サイズを維持して静止 |
| **待機・完了 (`idle` / `completed`)** | $S = S_{\text{idle}}$ | シルエットの輪郭がうっすら見える状態で静止 |

### 4.3 テキスト情報レイアウト
* 中央の座禅シルエット上にはテキストを重ねない。
* シルエット直下のエリアに以下の情報を縦並び・低輝度フォントで配置する。
  1. **フェーズラベル**: `吸う` / `止める` / `吐く` / `準備完了` / `一時停止中` / `完了`
  2. **フェーズ残り秒数**: `Math.ceil(phaseDurationSec - phaseElapsedSec)`（例: `5` → `1`）
  3. **全体時間表示**:
     * 通常モード: `残り 245秒`（または `04:05`）
     * 最終サイクル中: `最後の呼吸`
     * 無制限モード: `経過 45秒`

---

## 5. サウンド・触覚フィードバック仕様

### 5.1 サウンド仕様（Web Audio API による「仏壇のおりん」合成）
* **鳴動タイミング（確定仕様）**:
  * **フェーズ切り替わり時**（各フェーズ開始の瞬間）と **セッション完了時** にのみ鳴動する（一定間隔のメトロノーム音・ガイド音は実装しない）。
  * 前回の余韻が残っている状態で次のフェーズへ移行した場合も、前の音を強制停止せず自然に減衰させて重ねる。
* **音割れ（クリッピング）防止アーキテクチャ**:
  * 複数のオシレーターと前フェーズの残響が重なった際に波形が `1.0` を超えて割れるのを防ぐため、出力経路を以下のように構成する。
  * `各Oscillator` → `個別GainNode` → **`マスターGainNode`（gain: `0.35`）** → **`DynamicsCompressorNode`（リミッター設定）** → `audioCtx.destination`
  * `DynamicsCompressorNode` 推奨パラメータ: `threshold: -12`, `knee: 12`, `ratio: 8`, `attack: 0.005`, `release: 0.25`

#### フェーズ別の音色パラメータ
「吸う」は澄んだ標準のおりん、「吐く」は少し大きめで深い響きの大徳寺りんをイメージした周波数構成とする。

| タイミング | 基音 ($f_0$) | うねり用 ($f_0 + \Delta f$) | 非整数次倍音構成 | 余韻（減衰時間） | 音のキャラクター |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **吸う開始** | `528 Hz` | `529.5 Hz`（1.5Hzうねり） | `2.76倍` (`1457Hz`)<br>`5.40倍` (`2851Hz`) | 基音: `4.2s`<br>倍音: `0.6s` | 澄んで伸びやかな標準のおりん音 |
| **吐く開始** | `396 Hz` | `397.2 Hz`（1.2Hzうねり） | `2.76倍` (`1093Hz`)<br>`5.40倍` (`2138Hz`) | 基音: `4.8s`<br>倍音: `0.8s` | 少し低く落ち着いた大徳寺りん風の響き |
| **止める1・2開始** | `792 Hz` | なし（単打） | `2.76倍` (`2186Hz`) | 基音: `1.4s`<br>倍音: `0.15s` | 縁をそっと触れたような極小の合図（音量35%） |
| **セッション完了** | `528 Hz` | `529.5 Hz` | `2.76倍` / `5.40倍` | 基音: `5.5s` | `0.0s` と `1.4s` の間隔で**2回打ち鳴らす**（止静の合図） |

#### Web Audio API 合成ロジック仕様（`playOrin`）
1. **アタック制御**: クリックノイズを防ぐため、`GainNode` を `0.0001` から `0.012秒`（12ms）かけて立ち上げ、りん棒のフェルトが当たる柔らかさを表現する。
2. **指数減衰（Exponential Ramp）**: 基音ペアは `4.2〜5.5秒` かけて `0.0001` へ指数減衰させ、高次倍音（`2.76倍` は音量比 `0.22`、`5.40倍` は音量比 `0.06`）は `0.15〜0.8秒` で先に減衰させる。
3. **ノード自動解放**: 各オシレーターの `stop(now + decayTime + 0.1)` を予約し、`onended` で接続を解除して長時間瞑想時のメモリリークを防ぐ。
4. **iOS Safari オーディオ制限＆復帰時の再開処理**:
   * ユーザーの最初の「開始」または「おりんを試聴」タップイベント内で `AudioContext` を生成する。
   * **`playOrin()` 呼び出し直前、および `visibilitychange` で `visible` に復帰した際**に、`audioCtx.state !== "running"`（`"suspended"` または iOS特有の `"interrupted"`）であれば都度 `await audioCtx.resume()` を実行する。

### 5.2 触覚（バイブレーション）仕様
* `navigator.vibrate` が利用可能な端末（Android Chrome 等）において、設定がONの場合のみ振動させる（非対応の iOS Safari 等ではエラーを出さずスキップ）。
  * フェーズ切り替わり時: `navigator.vibrate(40)`
  * セッション完了時: `navigator.vibrate([60, 80, 120])`

---

## 6. 画面構成・UI/UX・レスポンシブ仕様

### 6.1 ビューポート・Safe Area対応（スマホ画面崩れ防止）
iOS Safari のアドレスバー伸縮やホームインジケータ（下部バー）によるボタン隠れを防ぐため、レイアウトの基準に以下を必須適用する。

```css
html, body {
  height: 100%;
  margin: 0;
  background-color: var(--bg-base);
  overscroll-behavior: none;
}

.app-shell {
  min-height: 100dvh;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  padding-top: calc(16px + env(safe-area-inset-top));
  padding-bottom: calc(24px + env(safe-area-inset-bottom));
  padding-left: calc(20px + env(safe-area-inset-left));
  padding-right: calc(20px + env(safe-area-inset-right));
  box-sizing: border-box;
}
```

### 6.2 カラーパレット
```css
:root {
  --bg-base: #0B0D10;
  --bg-surface: #14181F;
  --bg-surface-elevated: #1C222B;
  --silhouette-fill: #040507;
  --halo-color-inner: rgba(176, 198, 220, 0.28);
  --halo-color-mid: rgba(124, 150, 178, 0.10);
  --ring-border: rgba(216, 222, 230, 0.08);
  --text-primary: #D8DEE6;
  --text-secondary: #7A8494;
  --accent: #8FAEC9;
  --border-subtle: rgba(255, 255, 255, 0.08);
}
```

### 6.3 画面一覧と操作導線

1. **メイン画面（1画面完結）**
   * **上部ヘッダー**:
     * 設定サマリーバッジ（例: `吸5s / 吐5s ・ 全300s`）：タップで「設定ボトムシート」を開く。
     * 右端に **`?` アイコンボタン**：タップで「呼吸のやり方ガイドシート」を開く。
   * **中央ステージ**:
     * 呼吸連動サークル ＋ 座禅シルエットSVG ＋ フェーズ名・秒数表示
   * **下部コントロール**:
     * サウンドミュート切替ボタン（即時ON/OFF）
     * メインボタン（`開始` / `一時停止` / `再開`）
     * リセットボタン（`idle` 以外の状態で表示・有効化）

2. **設定ボトムシート（モーダル）**
   * `running` 中に開かれた場合は自動で `paused` に移行する。
   * クイックプリセット（`コヒーレント 5-0-5-0` / `ボックス 5-5-5-5` / `4-7-8`）
   * 呼吸サイクル入力（`吸う`・`止める1`・`吐く`・`止める2` の `-` / `+` ボタン＋数値入力）
   * 全体時間入力（秒数直接入力、および `60s` / `180s` / `300s` / `600s` / `無制限` クイックチップ）
   * ガイドオプション（サウンドON/OFF、バイブレーションON/OFF、残り秒数表示ON/OFF）
   * **「おりんを試聴する」テストボタン**: 瞑想開始前に音量とマナーモード解除（iOSの物理消音スイッチ確認）をチェックできるよう、タップすると「吸う」のおりん音を1回鳴らすボタンを配置する。
   * シート内リンク：「呼吸のやり方を見る」→ ガイドシートへ切替

3. **呼吸のやり方ガイドシート（モーダル）**
   * ヘッダー右上の `?` ボタン、または設定シート内リンクから開くボトムシート。
   * 以下の5項目を簡潔かつ低輝度なテキストで表示する。
     1. **胸いっぱいに吸わない（7〜8割で十分）**: 5秒かけて限界まで吸い込むと力みや息苦しさにつながります。普段より少しゆっくり、肺の7〜8割を自然に満たす程度の楽な呼吸量を保ちます。
     2. **鼻から吸って、鼻から吐く**: 口呼吸ではなく鼻呼吸を基本にします。鼻を通すことで適度な空気の抵抗が生まれ、一定のペースをコントロールしやすくなります。
     3. **肩ではなくお腹をゆるめる**: 胸や肩を上下させて頑張るのではなく、息を吸うとお腹や肋骨の下部がふわりと広がり、吐くと静かに戻る感覚を意識します。
     4. **息を止めず、波のようにつなぐ**: 「吸う」から「吐く」へ折り返す瞬間に喉をロックせず、振り子のように途切れなく滑らかにつなぎます（※「止める」秒数を設定している場合を除く）。
     5. **楽な姿勢で、音か円に意識を戻す**: 背筋を軽く伸ばして座り（仰向けでも可）、目は閉じるか画面の円をぼんやり眺めます。雑念が浮かんでも消そうとせず、切り替わりのおりんの音にそっと意識を戻します。

---

## 7. デバイスAPI・データ永続化仕様

### 7.1 Screen Wake Lock API（画面自動ロック防止）
* **取得**: ユーザーが「開始」または「再開」をタップし `state` が `running` になった際、`"wakeLock" in navigator` を確認して `await navigator.wakeLock.request("screen")` を実行する。
* **解放**: `paused` / `completed` / `idle` に遷移した際、保持中の `WakeLockSentinel` に対して `await sentinel.release()` を呼び出し参照を `null` に戻す。
* **復帰時再取得**: `document.visibilityState === "visible"` に戻った際、ユーザーが「再開」をタップしたタイミングで再取得する（バックグラウンド移行時に自動一時停止するため、意図せず画面が点きっぱなしになることも防げる）。
* **例外処理**: 低電力モード（省電力モード）や非対応ブラウザで拒否された場合は `try / catch` で捕捉し、タイマー動作は止めずに継続する。

### 7.2 設定データの永続化（`localStorage`）
* 保存キー: `coherent_breath_settings_v1`
* 設定変更時に即時 JSON 化して保存し、ページ読み込み時に復元・数値範囲クランプ（バリデーション）を行う。

```json
{
  "cycle": {
    "inhaleSec": 5,
    "holdInSec": 0,
    "exhaleSec": 5,
    "holdOutSec": 0
  },
  "session": {
    "totalSec": 300,
    "finishCurrentCycle": true
  },
  "feedback": {
    "soundEnabled": true,
    "vibrationEnabled": false,
    "showRemainingSeconds": true
  }
}
```

---

## 8. GitHub Pages 対応 PWA 要件

### 8.1 相対パス統一ルール
GitHub Pages のプロジェクトページ（`https://<username>.github.io/<repository>/`）配下でもパス解決が破綻しないよう、すべてのアセット参照・マニフェスト・Service Worker キャッシュパスを **`./` 始まりの相対パス** で記述する。

### 8.2 `manifest.json` 仕様
```json
{
  "name": "Coherent Breath - 5秒呼吸瞑想タイマー",
  "short_name": "5s Breath",
  "description": "コヒーレント呼吸法（5秒吸う・5秒吐く）をベースにしたミニマルな呼吸瞑想タイマー",
  "start_url": "./",
  "scope": "./",
  "display": "standalone",
  "orientation": "portrait",
  "background_color": "#0B0D10",
  "theme_color": "#0B0D10",
  "icons": [
    {
      "src": "./icons/icon-192.png",
      "sizes": "192x192",
      "type": "image/png",
      "purpose": "any maskable"
    },
    {
      "src": "./icons/icon-512.png",
      "sizes": "512x512",
      "type": "image/png",
      "purpose": "any maskable"
    }
  ]
}
```

### 8.3 `index.html` 内の PWA / iOS Safari 対応タグ
```html
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="theme-color" content="#0B0D10">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">
<meta name="apple-mobile-web-app-title" content="5s Breath">
<link rel="manifest" href="./manifest.json">
<link rel="apple-touch-icon" href="./icons/apple-touch-icon.png">
```

### 8.4 Service Worker (`sw.js`) 更新・キャッシュ戦略
デプロイ後の更新反映の遅れと、アイコン欠損によるインストール失敗を防ぐため、以下のハイブリッド戦略を採用する。

* **登録処理 (`app.js`)**: `window.addEventListener("load", () => navigator.serviceWorker?.register("./sw.js"))`
* **即時適用ライフサイクル**:
  * `install` 時: `self.skipWaiting()` を呼び出し、新しいSWを即座に有効化待機へ進める。
  * `activate` 時: 現在の `CACHE_NAME`（例: `coherent-breath-v2`）以外の古いキャッシュを削除し、`self.clients.claim()` で開いているタブへ即座に適用する。
* **事前キャッシュの安全な登録**:
  * コアファイル（`["./", "./index.html", "./style.css", "./app.js", "./manifest.json"]`）は必須キャッシュとして登録。
  * アイコン類（`./icons/*.png`）は個別に `Promise.allSettled` でキャッシュし、万一アイコンファイルが未配置でも SW 登録全体が失敗しないようにする。
* **フェッチ戦略（ファイル種別ごとに分離）**:
  * **HTML / CSS / JS / manifest**: **Stale-While-Revalidate**（キャッシュがあれば即返却して高速・オフライン動作を担保しつつ、裏でネットワークから最新版を取得してキャッシュを更新）。
  * **アイコン等の静的画像**: **Cache-First**（キャッシュ優先、未ヒット時のみネットワーク取得）。