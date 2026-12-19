# 栗事 · Acornly（原小事兔 RC4 視覺改版與 Local-first 跨裝置同步版）

栗事（Acornly）是一個可安裝到主畫面的離線優先（Local-first）四象限事件管理 PWA。使用者依重要性與截止日安排課業、工作與生活待辦，完成事件可收成橡果或果殼碎片，在 2.5D 分層互動書桌小屋陪伴松鼠「栗子」成長。介面完整支援繁體中文與英文。

> **階段 0 獨立封存包**：已同步保留零後端、純本機離線驗證通過的 [release/acornly-phase0.zip](release/acornly-phase0.zip)，以及既有的 `release/task-bunny-rc1.zip` 至 `rc4.zip` 發行包。

## 在電腦上開始

1. 在專案目錄開啟終端機，執行：

       python tools/local.py serve

   若要同時啟用本機多裝置同步測試端點（方案 A REST 合約），可加上 `--sync`：

       python tools/local.py serve --sync

2. 開啟 [http://127.0.0.1:4173/](http://127.0.0.1:4173/)。頁尾顯示「可離線使用」後，即可斷網重整驗證離線能力。
3. 點擊「新增事件」，勾選重要時須設定截止日；完成後到「栗事小屋」點點松鼠、橡果玻璃罐、書桌物件或窗戶光影，並餵食橡果升級解鎖配件與桌面成長物件。

## 視覺與互動升級重點（階段 0）

- **品牌與統一向量系統**：重構為「栗事 · Acornly」，全站採用單一骨架松鼠 SVG、統一 `1.8px` 細線自訂圖示（移除跨平台不一致的系統 Emoji），並修復 `192×192` / `512×512` PWA 主畫面圖示置中與安全邊距。
- **方案 A 加濃森系配色與克制圓角**：採暖米紙底（`#F4F1E8`）、飽滿森林綠主色（`#2D6A4F`）與暖陶橘橡果點綴（`#C8602D`）；收斂圓角（`5–10px`）消除過重氣泡感；明確區分磚紅「逾期 N 天」與暖橘「Q1 重要且緊急」。
- **本地離線 `IBM Plex Sans` 字體**：打包輕量英數 WOFF2 子集（`assets/fonts/`）進 Service Worker 快取，零外部 CDN 請求，搭配原生繁中黑體與 `tabular-nums` 等寬數字。
- **精簡「今日脈動條」**：移除首頁贅字，讓「今天優先」與「四象限看板」直接出現在第一屏。
- **2.5D 分層互動書桌小屋（`src/scene.js`）**：仿旅行青蛙／動森般的景深書桌窗邊場景，保留模組化插槽架構便於後續擴充；支援點擊松鼠、橡果玻璃罐（即時反映真實庫存）、方格手帳（Lv.2）、溫熱茶杯與成長盆栽（Lv.3+）、牆面里程碑框畫（Lv.5）與窗光切換；所有互動氣泡與餵食提示渲染於防裁切安全疊層。
- **自訂寵物與照片工作室**：即時顯示「預覽中・尚未儲存」狀態標籤；支援方形取景、離線裝置配色松鼠生成與 Google Gemini 風格鎖定圖像生成；已儲存肖像優雅展示於小屋書桌木框立牌中。

## 跨裝置雲端同步（階段 1–3・方案 A 選用）

預設仍為 **「僅限本機（免帳號・完全離線）」**，不強制登入，頁尾誠實顯示資料狀態；如需跨裝置同步，可在 **「設定 → 跨裝置雲端同步」** 啟用：

- **四項核心資料層保護（[src/sync-engine.js](src/sync-engine.js)、[src/repository.js](src/repository.js)）**：
  1. **單筆紀錄版本號與軟刪除墓碑（Tombstone）**：每筆事件獨立追蹤 `rev` 與 `deletedAt`，防止離線裝置把已刪除事件覆蓋復活，且保護已完成事件不被舊刪除指令覆蓋。
  2. **唯一 `opId` 冪等帳本操作**：完成獎勵、碎片兌換與餵食均為不可變帳本操作，重送不重複發獎、兩台離線搶餵最後一顆橡果時會原子驗算並自動回滾，庫存絕不變負數。
  3. **本機 Outbox 待上傳佇列 ＋ 游標拉取（Cursor Pull）**：IndexedDB v4 雙表原子交易寫入本機與 Outbox，恢復連線或切回前景時自動推送、拉取並具指數退避重試。
  4. **照片與文字分離同步（SHA-256）**：任務照片與寵物肖像以內容雜湊（SHA-256）去重並分開上傳下載，同步操作本文維持極輕量，且絕不傳送 Gemini API 金鑰。
- **衝突處理介面**：頁尾與設定頁即時顯示待上傳筆數與衝突警示；同時改期時提供「保留本機／保留雲端」二選一對話框，重複完成若第二台裝置拍了照片也提供一鍵補附。
- **雲端部署檔案**：
  - **Supabase**：執行 [cloud/supabase-schema.sql](cloud/supabase-schema.sql) 並建立私有 Storage bucket `acornly-media`，即可在設定頁選用「Supabase 雲端（方案 A）」。
  - **Cloudflare Workers + Durable Objects + R2**：參考 [cloud/cloudflare-worker.js](cloud/cloudflare-worker.js)。
  - **本機／區網多裝置試用**：以 `python tools/local.py serve --sync` 啟動，並在設定頁選「自架同步端點」。

## 驗證測試

- 核心規則與 v1–v3 備份相容性：`node --test tests/domain.test.mjs`
- 同步引擎與 4 大衝突驗收案例（正反順序＋照片分離）：`node --test tests/sync.test.mjs`
- 瀏覽器完整流程與跨裝置同步驗證：`tests/browser.mjs`、`tests/browser-sync.mjs`

另見 [展示腳本](docs/DEMO.md)、[驗收紀錄](docs/ACCEPTANCE.md)、[產品規格](docs/SPEC.md)、[架構及移轉](docs/ARCHITECTURE.md) 和 [下一版清單](docs/NEXT.md)。
