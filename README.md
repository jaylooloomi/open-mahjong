# Open Mahjong｜牌局辨識與出牌決策

第一階段已完成附件版面的影像辨識、JSON 快照和回放驗收。第二階段的本機影片里程碑已通過自動驗收，可在播放中看完整出牌比較、拖曳浮窗、看牌旁標註及模擬點牌。 [啟動方式與驗收結果](docs/PHASE2.md#本機播放與驗收)

## 遊戲模擬先建立沙盒

以 [十六張麻將模擬器](simulator/majiang-taiwan/) 建立獨立的本機練習桌。沙盒要讓 AI 能自行開局、選擇合法動作、走到結算，並在固定牌序或相同案例下重跑。模擬使用獨立的牌局與輸出目錄，避免改動使用者正在玩的牌桌或覆蓋先前的測試結果。

1. **先固定案例和驗收條件。** 記錄牌序種子、規則設定、程式版本，以及要檢查的動作或結算。基準案例涵蓋胡牌、流局和獨立保留案例。
2. **記錄遊戲結果，再對照畫面。** 遊戲引擎記錄局次、動作和結算，供測試核對。監控仍由牌桌畫面獨立辨識，再用兩邊的事件找出漏記、誤判和延遲。
3. **讓 AI 重現、修改、重跑。** 先用同一案例重現問題，改完重跑並比對原本的事件和結算，再跑未用於調整的案例。保留失敗原因及可重現的證據，下一輪可以接著驗證。

現有的引擎基準可用 `npm run phase3:baseline -- --output output/sandbox-baseline` 在背景執行，會把牌局事件和摘要寫入指定目錄。需要核對介面、擷取或浮標時，再另外開瀏覽器練習桌。

## 專案導覽

從工作目的找入口。分析、驗收和維護命令集中在 `scripts/`，詳細參數與資料格式見後面的說明。

| 要做的事 | 入口 |
| --- | --- |
| 在 Windows 雙擊啟動視窗分析 | [`Open-Mahjong.cmd`](Open-Mahjong.cmd)，框選牌桌後會開啟分析面板 |
| 查看即時牌局事件 | 桌面預設在最右欄，最新事件在上。按「自訂布局」可調整位置 |
| 查看 Windows 擷取或代點原因 | 啟動器在 `output/windows-sessions/` 建立新的本機日誌 |
| 開啟十六張網頁練習桌 | `npm run simulator`，在 Codex 內建瀏覽器開啟 [本機牌桌](http://127.0.0.1:8766/) |
| 查看現有及預留的模擬器 | [模擬器目錄](simulator/README.md) |
| 將截圖或影片轉成狀態快照 | [`cli.mjs`](cli.mjs) |
| 剪單局、匯出事件與重建回放 | [`deliver-round-clip.mjs`](scripts/deliver-round-clip.mjs)、[`export-round-events.mjs`](scripts/export-round-events.mjs)、[`render-round-flow.mjs`](scripts/render-round-flow.mjs) |
| 管理教材、更正、備份及復盤 | [`catalog-cli.mjs`](scripts/catalog-cli.mjs)、[`teach.mjs`](scripts/teach.mjs)、[`deliver-study.mjs`](scripts/deliver-study.mjs) |
| 重建辨識設定及驗收第一階段 | [`build-vision-profile.mjs`](scripts/build-vision-profile.mjs)、[`acceptance.mjs`](scripts/acceptance.mjs)、[`fixtures/`](fixtures/) |
| 播放影片、看即時建議與模擬點牌 | `npm run phase2 -- --video <影片.mp4>` |
| 自動驗收即時建議與操作 | `npm run accept:phase2`，參數見[第二階段規格](docs/PHASE2.md#本機播放與驗收) |
| 用本機牌桌逐手對照畫面辨識與建議 | [第三階段規劃](docs/PHASE3.md) |
| 用 A 版手動框選並監控網頁練習桌 | `npm run phase3:monitor`，詳見 [A 版手動監控](docs/PHASE3.md#a-版手動監控) |
| 依序重跑影片、視窗、疊層與縮放驗收 | `npm run accept:phase2:release -- --help`，詳見[完整驗收命令](docs/PHASE2.md#完整驗收命令) |
| 在受控 Windows 視窗讀牌並驗證點牌 | `npm run phase2:window -- --help`，詳見 [Windows 視窗來源](docs/PHASE2.md#windows-視窗來源) |
| 框選 Windows 牌桌並開啟即時面板 | `npm run phase2:dashboard -- --profile-source "<原片.mp4>"`，詳見 [Windows 即時面板](docs/PHASE2.md#windows-即時面板) |
| 執行版本庫內的測試 | `npm test`，測試位於 [`test/`](test/) |
| 查閱舊分支整合與模擬器管理方式 | [分支整合紀錄](docs/branch-integration.md) |

### 目錄結構

根目錄保留專案文件、Git 與 npm 設定、Windows 啟動器，以及供封存牌局重跑用的 `cli.mjs`。原命令轉接檔集中在 [`scripts/legacy/`](scripts/legacy/README.md)。原先從根目錄執行的其他 Node 命令，現在使用 `scripts/` 內的同名指令。既有 npm 指令名稱照常使用。

```text
open-mahjong/
├── src/
│   ├── shared/           # 媒體解碼、來源定位和台麻共用資料
│   ├── phase1/           # 離線辨識、快照、局次、事件與教材庫
│   └── phase2/           # 即時局面、規則與策略、影片服務及模擬操作
├── web/
│   ├── replay/           # 單局事件回放與教材復盤
│   ├── phase2/           # 影片模擬頁、浮窗及牌旁標註
│   └── windows/          # Windows 即時牌桌預覽、候選與點牌控制
├── scripts/             # CLI、模板建置與自動驗收命令
├── test/                # 單元、整合及瀏覽器測試
├── fixtures/            # 小型基準資料與測試範例
├── simulator/           # 十六張網頁練習桌與整合資源
├── docs/                # 專案維護與分支整合紀錄
├── doc/                 # 本機來源影片、圖片、教材 PDF
├── output/              # 本機驗收報告、匯出 JSON 和回放產物
└── .tmp/                # 本機外部原始碼、辨識設定及暫存檔
```

- 共用模組在 [`src/shared/`](src/shared/)，第一階段在 [`src/phase1/`](src/phase1/)，第二階段在 [`src/phase2/`](src/phase2/)。命令實作在 [`scripts/`](scripts/)，瀏覽器資源在 [`web/replay/`](web/replay/)、[`web/phase2/`](web/phase2/) 和 [`web/windows/`](web/windows/)。
- `npm test` 及兩階段驗收從 `test/` 收集測試。新增命令時，把實作放進 `scripts/`，瀏覽器資源透過第二階段服務的資源清單發佈。
- 掃描快取依實際引擎模組的相對路徑與內容雜湊辨識版本。封存剪片可指定原有引擎工作目錄及 Git 提交。新剪片和舊回放均可照來源時間及幀號定位。

`doc/` 存放本機來源，`output/` 存放交付和備份，`.tmp/profiles/` 存放從畫面建立的本機辨識校準檔。舊版若已把校準檔放在根目錄，程式在新位置缺檔時仍會讀取舊檔。這些本機資料由 Git 忽略。 [忽略規則](.gitignore)

## 麻將監控資料流程

![牌桌畫面經擷取與辨識，寫入同局事件紀錄，再重建四家分析與回看](docs/practice-monitor-event-flow.png)

同局事件紀錄包含動作、狀態快照與更新，供四家分析、公開牌張數、回看和同局接續使用。被吃碰槓拿走的捨牌只計一次。

## 目標與邊界
第一階段用本機截圖與錄影驗證可回查的事件流。第二階段的產品目標是依可見牌桌與使用者選定的策略提供即時出牌決策。第一個整合里程碑以本機影片模擬《神來也麻將》的 Canvas，包含建議模式與由使用者控制的模擬代點。

## 方案 A：本機模組化桌面程式
- Windows 優先，保留跨平台移植空間。
- 本機教材管理、資料儲存、規則教學、復盤介面分離。
- SQLite 本機保存，支援版本化匯出、備份與還原。
- 牌面辨識目前使用 CPU。GPU 加速辨識另行評估。

## 分階段交付
1. 離線牌局狀態辨識：先從自建或授權的截圖辨識牌局狀態，再將已結束的錄影整理成可核對、可更正的 JSON 狀態快照時間序列。
2. 即時出牌決策。延續已驗證的影像事件流，以編譯後的策略規則包評估候選牌。影片模擬驗收開局與中途加入，Windows 即時面板也已用本機受控 Canvas 驗收。 [驗收結果與正式牌桌後續項目](docs/PHASE2.md)

## 驗收草案
- 十份合成教材可匯入，重開後結果一致。
- 資料缺漏清楚標示，可更正，且原始教材不被覆蓋。
- 失敗匯入不破壞既有資料；備份、匯出、還原與刪除可驗證。
- 使用者能獨立完成一輪離線教材復盤並理解解說。

第一階段以本機版面設定和影像特徵辨識，測試結果以驗收報告為準。跨版面支援與效能仍待評估。不得使用第三方正式對戰素材作即時輔助驗證。

## 11/28 晚間補充：兩階段交付與驗收

### 第一階段：離線牌局狀態快照

- 單張截圖輸出一份完整的 JSON 狀態快照。影片輸出按影片時間排序的完整狀態快照，能取得幀序號時一併保存，方便回看原畫面。
- 同一支影片可包含多局。每局從畫面中打出第一張牌起算，直到畫面確認有人胡牌或流局為止。胡牌與流局皆保留為獨立一局，並記錄各自的結果。
- 每局有自己的快照序列，時間戳沿用整支影片，以便核對跨局順序及定位原始畫面。
- 記錄主視角的可見牌面、四家的捨牌、吃碰槓的牌組、花牌，以及其他玩家畫面上可見的牌背數量。出牌動畫另記座位、可辨的牌面與位置，被立刻吃碰的牌也能留下可核對的開局證據。
- 記錄畫面上可見的局次、門風、輪到哪一位玩家、剩餘牌數、倒數秒數、出牌標記、動作提示與結算資訊。倒數、提示或動畫有可觀察的變化時，也保留對應快照。操作提示保留可辨的啟用與停用按鈕、遮擋欄位及畫面座標。
- 只露出牌背的牌標記為「隱藏」。遭遮擋或無法辨識的資訊標記為「未知」。人工更正時保留原始辨識結果。
- 第一項驗收先用單張截圖產出可對照原圖的完整 JSON，再用同一套欄位處理已結束且經授權的影片，驗證快照順序和畫面變化能回查。

- 先以自製合成靜態教材為品質評估對象，再評估已結束、經授權且僅供教學的資料。具體模型尚未定案。
- 已完成的離線教材紀錄可使用版本化 JSON 作為交換格式，原始教材與修訂紀錄分開保留。
- 優先由獨立模型進行資料品質審閱，將無法確認的內容明示為未知；不將模型審閱當作必然正確或實測通過。
- 驗收成果是可重開、匯出、檢視與更正的已結束教材，以及可重現的品質報告。

#### 第一階段開發待辦與自動驗收

| 待辦 | 自動驗收 |
| --- | --- |
| [x] 定義版本化 JSON 與來源定位（影片時間、可取得時的幀序號、局次、快照與欄位原值） | 用合法與錯誤的測試資料驗證截圖、影片共用格式。檢查必填欄位、來源引用、時間排序與「隱藏／未知／確定無牌」的區別。 |
| [x] 建立截圖辨識與參考標註 | 由開發代理準備參考標註，並由獨立代理抽查。驗收程式比對各家牌面與介面欄位，逐欄報告正確、錯誤、未知及漏記。以合成案例檢查遮擋、牌背、倒數與提示；另用未參與調整的樣本評估辨識品質。 |
| [x] 把影片畫面串成狀態快照 | 依影片原始時間讀取畫面。用已知時間點的短片測試倒數每一跳、短暫提示、動畫與牌面變化都能留下快照，並確認快照能定位回來源幀。 |
| [x] 在同一條時間軸上切分多局 | 用涵蓋胡牌、流局、轉場、遮擋及影片中途開始或結束的案例，比對首張捨牌、終局標記與全片時間戳。邊界或結果缺證據就標記未知或不完整，並檢查各局順序與區間沒有互相重疊。 |
| [x] 串接更正、匯出、重讀及第二階段資料介面 | 自動送入測試更正，確認輸出包含更正結果與原始辨識值，並回查來源。匯出後重新讀取，比對快照、局次與修訂紀錄；由獨立讀取器驗證第二階段可按公開格式直接取得這些資料。 |
| [x] 用一條命令跑完整驗收並出報告 | 依序跑截圖、短片及符合本專案素材範圍的完整影片。全檔檢查格式、來源定位、時間排序及多局銜接，對照事先標註的樣本檢查辨識品質。失敗時回傳非零結束碼，報告列出未通過項目、對應時間及可重現的輸出。 |

辨識驗收會先保留一組獨立標註的樣本，量出基線後固定逐欄門檻，再用保留樣本驗收。報告列出每一欄的正確率、未知率、樣本數與漏報，並標明辨識抽查涵蓋哪些局和時間段。格式與時間軸檢查涵蓋全片；只有具備參考標註的位置才計入辨識準確率。開發與驗收由代理執行，使用者收到 JSON、來源定位與驗收報告。


#### 本機執行與驗收

建議使用 Node.js 24 與 FFmpeg、ffprobe。SQLite 教材庫使用 Node 的內建 SQLite 模組。工具可放在 PATH，或用 OPEN_MAHJONG_FFMPEG 與 OPEN_MAHJONG_FFPROBE 指定。Windows 也會尋找已安裝的 WinGet 版本。

```powershell
npm test
node cli.mjs image "<截圖路徑>" --output output/image.json --report output/image-report.json
node cli.mjs video "<影片路徑>" --output output/video.json --report output/video-report.json
node cli.mjs validate output/video.json
node scripts/audit-rounds.mjs output/video.json output/round-audit.json
node scripts/acceptance.mjs --image "<截圖路徑>" --video "<影片路徑>"
```

辨識器目前支援附件所示的牌桌版面。可用 `node scripts/build-vision-profile.mjs "<經授權的參考影片>"` 從參考時間與區域重建本機辨識設定。設定與原始素材由 Git 忽略。對家和側家的可讀副露牌面另存證據欄位。左右家的第二組副露可各記三個有畫面證據的位置，完整組數與疊牌仍可能未知。底家明確露出疊牌時，快照記錄四個位置，並標記被遮住的位置。對家與兩側的花牌張數以原生版面驗證到三張，側家的牌名因原片字形過小而保留未知。

結算快照保留畫面顯示的「當手贏得」「共得神幣」「總台數」、胡牌角色、各座位帶正負號的增減，以及最多四列可見的台數明細。項目名稱與台數各自保留未知，空白增減也保留未知。這些頁面資料可用來源時間、幀號及畫面座標回查。

驗收命令在設定不存在時會用附帶影片重建設定，再讀取每個影片影格。側家牌面另有不參與校準的標註集，統計正確、未知、誤判和無牌面的誤報。加上 `--sample-ms 500` 可以先做快速檢查，報告會將逐幀覆蓋標成未通過。附帶影片與截圖有對應的參考標註，可用 `--references` 指定其他已標註的資料。參考標註的 `fields` 列出輸入類別、狀態欄位的 JSON Pointer 和預期值。影片欄位也需要比對時間窗 `fromMs`、`toMs`。`rounds` 列出預期的起訖時間、結果及允許誤差（毫秒）。驗收失敗會回傳非零結束碼，檢查結果寫入 `output/acceptance-report.json`。


已保存的整片輸出可用同一支來源影片重跑開局與未確認終局附近的影格。程式會驗證影片雜湊、保留原始時間戳與幀序，並另存重跑區段。參考標註可以直接對新舊輸出重驗。

```powershell
node scripts/refine-video.mjs output/video.json "<影片路徑>" output/video-refined.json output/replay-report.json
node scripts/evaluate-references.mjs output/image.json output/video-refined.json output/reference-report.json
```


局次稽核會列出符合同一條時間軸的各局、未對上局次的終局畫面和可能漏切的開局。候選需要對照原畫面才能確認。第二階段可使用獨立讀取器接收同一份資料。

#### 單局事件匯出

從已封存的整片資料選一局，可用單一命令剪片、逐幀辨識、匯出事件並核對結果。程式會用封存的原片時間切出首捨前與結算後的畫面，並在相鄰局次前截斷。可以指定 `--first-frame` 與 `--end-frame` 重現固定剪輯範圍，也可以用 `--engine <工作目錄>` 沿用另一版已配置好的辨識器。

通過驗收的剪輯會附上 `review.html`。它按時間列出所有事件，包含倒數、提示、辨識缺口及局後結算。播放時會標記同一幀的事件，也可從任一事件跳回短片並查看原片時間與幀號。已有短片和事件 JSON 時，可直接重建回放頁。

指定 `--recognition-commit <完整 Git 雜湊>` 時，程式會在辨識前後核對該工作目錄和追蹤檔案，並將執行版本、短片及辨識輸出的雜湊寫入 `engine-verification.json`。可用 `--git <執行檔>` 指定本機 Git。

```powershell
node scripts/deliver-round-clip.mjs --original "<原影片>" --reference-dir "<已封存的原影片交付目錄>" --round round-1 --output output/round-1
node scripts/render-round-flow.mjs output/round-1/events.json output/round-1/round.mp4 output/round-1/review-copy.html
```

`export-round-events.mjs` 從影片快照中匯出指定局的畫面觀察。事件包含首捨和結束、可辨的出牌動畫、牌河與副露變化、剩餘牌數、倒數、座位提示、畫面缺口及局後結算。快照保留每一筆事件的來源及完整狀態。剪輯有原片起點時，可提供原片起點的時間和幀序號，讓每筆事件同時定位短片與原片。

```powershell
node scripts/export-round-events.mjs output/clip-snapshots.json output/events.json --round round-1 --source-offset-ms <毫秒> --source-offset-frame <起始幀>
node scripts/verify-round-clip.mjs --original "<原影片>" --clip "<剪輯>" --snapshots output/clip-snapshots.json --analysis output/clip-analysis.json --reference-dir "<已封存的原影片交付目錄>" --round round-1 --first-frame <起始幀> --end-frame <第一張未收入的幀> --events output/events.json --output output/clip-validation.json
```

剪輯驗證會逐幀核對兩份影片的播放時間，並比對封存資料中的首捨、終局及可用的結算欄位。影格序號從 0 開始。

#### 本機教材庫

教材庫以來源與匯入內容識別紀錄。更正可在交易中更新目前版本，原始 JSON 保留原樣。若更正副露張數連帶改變疊牌證據，可在同一筆更正替換該快照的座位資料。備份與還原需使用新路徑。刪除只作用於指定教材紀錄。

欄位更正使用快照 `sequence`、欄位的 JSON Pointer、新值及原因。指定 `null` 會保留未知標記。若要更正已確認局次的結果，使用該局的 `lastSnapshot` 和下例格式。復盤頁會同時顯示人工結果、理由與原片辨識。完整 JSON 的 `rounds[].outcome` 保留原片辨識，`revisions` 另記終局影格、更正前後結果與原因。

```json
{"kind":"round-result","sequence":123,"path":"/settlement/outcome","value":"draw","reason":"回看終局畫面確認流局"}
```

```powershell
node scripts/catalog-cli.mjs output/library.sqlite import output/video.json
node scripts/catalog-cli.mjs output/library.sqlite list
node scripts/catalog-cli.mjs output/library.sqlite correct <紀錄ID> output/correction.json
node scripts/catalog-cli.mjs output/library.sqlite backup output/library-backup.sqlite
node scripts/catalog-cli.mjs output/library-restored.sqlite restore output/library-backup.sqlite
```

### 既有的離線教學與復盤工具

試行版採用[華人麻將競技聯盟公布的台灣競技麻將規則](https://cml88.com/%E8%B3%BD%E4%BA%8B%E8%A6%8F%E5%89%87/)作為明示參考版本。附件《牌支的組合》第 1–2 頁用於核對基本牌形。提供合成牌型與吃碰槓練習、一般胡牌牌形檢查和實際快照中的可見牌組範例。規則版本的計台、過水與其他桌規尚待確認，已結束牌局的看不見牌面仍記為未知。終局後若影片確實顯示亮牌，額外輸出牌面、位置與來源影格。這段補充觀測沿用原局關聯，局的起訖維持原紀錄。

合成練習涵蓋雙頭、站壁（邊張）以及畫面只露出部分選用手牌的情況。策略教材的推論依賴當時的可見資訊與玩家選擇。影片練習保留可回查的畫面事實，未露出的手牌與玩家意圖維持未知。

```powershell
node scripts/teach.mjs practice output/practice.json
node scripts/teach.mjs generate output/generated-practice.json 20261129 30
node scripts/teach.mjs review output/video.json output/review.json
```

本機復盤頁可以按局定位首張捨牌、終局、可見牌組與原片結算。程式會核對影片雜湊，輸出 HTML 使用本機影片、可用鍵盤操作。HTML 與來源影片需保留相對路徑。

每局的時間軸可翻頁，也可以用播放器目前時間定位快照。讀取完整狀態時，可從頁面下載該版本的 `video-snapshots.json`。練習頁有合成案例與從實際影片取得的可見牌組，影片練習可跳到原畫面核對。

還原或更正教材庫後，可用同一支來源影片和指定紀錄重建復盤頁。預設使用目前資料，可加 `--original` 對照匯入時的版本。若有同一來源的終局亮牌資料，可用 `--reveals <檔案>` 一起載入。

```powershell
node scripts/catalog-study.mjs output/library-restored.sqlite <紀錄 ID> "<原影片>" --output output/catalog-study
node scripts/verify-study-browser.mjs output/catalog-study
```

```powershell
node scripts/deliver-study.mjs
```

當 `doc` 裡各有一份圖片和影片時，程式會自動選用。其他情況可用 `--image` 和 `--video` 指定來源。這個命令會跑逐幀掃描、參考標註比對、局次稽核、必要區段的重驗、SQLite 備份還原及離線頁生成。可用 `--scan-dir` 指定有 `scan-receipt.json` 的逐幀掃描。自動沿用與手動指定都會核對來源、解碼環境、辨識設定和掃描檔案的雜湊。每次輸出到新的交付目錄，加上 `--fresh` 可強制重掃。欄位覆蓋率按可見牌桌時間統計，另有標註樣本的辨識比對。

`node scripts/deliver-study.mjs --browser-check` 會用已安裝的 Chrome 或 Edge 核對本機影片、各局跳轉、鍵盤答題和小螢幕版面，再把檢查結果封存。可用 `--browser <執行檔>` 指定瀏覽器，或對已有的交付執行 `node scripts/verify-study-browser.mjs <交付目錄>`。


`delivery-report.json` 記錄內容驗收。程式建立雜湊清單後，會以獨立驗證程式重新核對內容、來源檔和還原庫，最後將結果寫入 `execution-status.json`。請以結束碼及這份收據的 `passed` 判讀整次交付。可用 `node scripts/verify-delivery.mjs verify <交付目錄> --image <原截圖> --video <原影片>` 再驗一次。

附帶影片有逐局回看的開局更正。程式核對原影片雜湊，確認更正影格和相鄰前一幀都能解碼，再將更正寫入交付快照。`opening-review-report.json` 記錄原辨識與更正的位置、畫面座標及原始掃描目錄。

可從同一支原影片匯出每局首張捨牌與終局的精確畫格。`--reveals` 可加匯每局最早確認的亮牌畫格，`--opening-review` 可加匯更正影格的前一幀。清單記錄原始幀序、時間戳與 PNG 雜湊。

```powershell
node scripts/export-round-evidence.mjs --input output/video.json --video "<影片路徑>" --output output/round-evidence
node scripts/export-round-evidence.mjs --input "<交付目錄>/video-snapshots.json" --video "<原影片>" --reveals "<交付目錄>/post-round-reveals.json" --opening-review "<交付目錄>/opening-review-report.json" --output output/round-evidence-with-review
```


- 先閱讀使用者提供的規則文件，區分已確認的台灣麻將規則與待釐清內容。
- 聚焦非下注自建教學及賽後復盤的規則解說、教材一致性、可理解性及可重現驗收。
- 以獨立審查減少重複人工工作；來源不足或不一致時明確揭露。

整合驗收使用本機影片、合成局面及受控 Chrome Canvas。各項使用情境和正式網頁牌桌的後續範圍見[第二階段規格與驗收](docs/PHASE2.md)。
## 本機十六張練習桌

在 Open Mahjong 根目錄執行 `npm run simulator`，然後開啟 [本機練習桌](http://127.0.0.1:8766/)。原本的 `node scripts/serve-majiang-taiwan-fixture.mjs` 指令也能使用。

牌桌右上角的齒輪開啟「設定」，調色盤開啟「主題」。兩個工具在歡迎頁和「準備好了嗎？」都能開，關閉後會回到原畫面。準備列裡的提示與「開始」按鈕並排，按 Enter 也能開始。

「外觀主題」內建深翡翠、深靛藍和經典山水三款牌桌。點預覽就會套用到目前牌局，重新開啟時會沿用上次的選擇。遊戲設定分成「牌局」、「顯示與聲音」、「時間」和「進階」。按「恢復預設」會回填表單，可繼續修改。按「取消」會丟棄草稿並返回目前牌局，按「儲存並重新開局」才會套用。除錯模式預設開啟，可在「進階」更改並儲存。

到「設定 → 時間 → 電腦出牌速度」可選極快（0.1 秒）、快速（0.6 秒）、正常（1.2 秒）或慢速（2 秒）。想看清楚每家從哪裡打出牌，可選慢速。選「自訂」可分別調整人機對局和觀戰的每手間隔。正常出牌時，牌從出牌人的座位飛進牌河，動畫約半秒。

牌桌右上角的喇叭可以在這一局隨時切換。聲波表示開啟，叉號表示靜音，驚嘆號表示等待瀏覽器允許播放。開啟時會試播一聲，關閉時會立即靜音，重新進桌也會記得。帶有 `use_sound=false` 的測試網址會以靜音進場，點喇叭即可開聲。

網頁練習桌的程式、圖片、音效及測試都由 Open Mahjong 追蹤。日常調整在 [`simulator/majiang-taiwan/`](simulator/majiang-taiwan/) 進行。啟動牌桌和重建辨識圖集都直接使用這份程式碼。用 `npm run test:simulator` 執行牌桌測試。 [開發說明](simulator/README.md)

上家打五筒時，「吃」會在桌面動作列展開可用順子，例如 **345筒** 和 **456筒**，並標出五。點框外仍可選。「返回」回到動作列，最右邊的「過」放棄這一次叫牌。可叫牌時牌桌會等候明確選擇。預設你的右手邊是下家，左手邊是上家。上家的牌不能明槓，牌牆最後三張限制吃、碰及明槓。 [神來也行牌禁制](https://www.gamesofa.com/mj/?op=rule_guide&t=1&topic=j)

輪到你且有牌可打出報聽時，只有那些候選牌上方會標出聽牌張數，金色標出最多的選擇。尚未能報聽時整排留白。張數依你目前看得見的牌扣除，同一種牌可以有多張尚未看見。

一般出牌時，滑鼠移到能打成聽牌的手牌，或用方向鍵選到它，就能在手牌正下方的綠色桌邊比較聽張。「打」後面顯示準備打出的牌圖，「聽」後面列出每種可胡的牌圖和未見張數，例如 ×3。移開會收起預覽。按「聽牌」選牌時也能這樣比較。宣告成立後會持續顯示聽張，其他人出牌或公開副露時會更新數字。

按「聽牌」會進入選牌，即使只有一張可打，也要親自選那張牌才會打出並宣告。選牌期間可以按「取消聽牌」回到一般出牌。宣告成立後，牌桌會自動打出每次新摸到且不能胡的牌。遇到自摸或能胡別人的捨牌，牌桌會等你選「胡」或「過」。這項功能獨立於頁尾的自動出牌開關。

結算會在贏家手牌上方列出本局實際計台的主要牌型，例如碰碰胡、清一色、大小三元及暗刻。各項台數與下方的「明細」來自同一次計分。畫面也會列出誰胡哪張、放槍者或自摸、贏家的手牌與副露，以及四家輸贏。

**開局大牌**依本局的實際行牌紀錄判斷。天胡 24 台是莊家配牌補花後即胡，地胡 16 台是閒家在自己第一摸自摸，人胡 8 台看的是放槍者本局的第一張捨牌。閒家自己尚無吃碰槓，首捨即宣告可成立地聽 4 台。地聽自摸另計 2 台，過了可胡的牌會失去地聽加台。人胡與早聽取其一。[神來也台數表](https://www.gamesofa.com/mj/?op=rule_guide&topic=k)

**天聽是練習桌加規**，採莊家首捨報聽 16 台。與地聽、門清及一般報聽互斥；本桌對兩種早聽都記錄宣告後是否過胡。神來也公開台數表列地聽，天聽的莊家條件與台數參考口袋麻將。[口袋麻將牌型與台數](https://pocket.funclub.com.tw/rule)

勾選頁尾「Open Mahjong 自動出牌（不移動滑鼠）」後，本機練習桌把可見牌面送給出牌策略，收到建議後只啟動當下那個可打的手牌按鈕。叫牌、胡牌和換局由玩家決定。Windows 視窗擷取另走像素辨識及視窗訊息輸入。

每個分頁的事件按序寫入 `output/local-table-logs/<session>.ndjson`。可依 `round`、`turn`、`seq` 對照操作、叫牌回覆、實際捨牌、結算、錯誤及心跳的等待原因。原版靜態伺服器上的新版頁面也可用頁尾的「下載本機牌局日誌」匯出最近三個分頁工作階段各最多 2,000 筆。自動驗收使用 `node scripts/verify-local-table-log.mjs <日誌路徑>`；加上 `--cursor <取樣檔>` 可核對出牌時段的實體游標。取樣指令為 `scripts/sample-windows-cursor.ps1 -OutputPath <檔案> -Seconds 60`。 [驗收與測試說明](docs/PHASE2.md#本機網頁練習桌驗收)
