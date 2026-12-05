# 分支整合紀錄

2026 年 12 月 1 日比對了 GitHub 主分支、本機分支和各工作目錄。18 條歷史分支的 22 個提交都已有對應的整合版本。以下列出各功能在主分支採用的提交。

| 功能 | 主分支採用的版本 |
| --- | --- |
| Windows 視窗擷取、輸入與縮放 | `e3967dc`、`d2aa05d`、`536d0aa` |
| 即時面板、牌旁疊層及視窗選擇 | `36d23e6`、`d2aa05d`、`988ad45`、`cdb9f7a` |
| 重新框選、操作日誌、跨局與攻守延續 | `5d90265`、`4af9261`、`b582f56`、`eae75db` |
| 影片辨識、短取樣缺口和叫牌時的建議 | `f973319`、`e34f5d7`、`99940a2` |
| 四視角校準、風險與叫牌規則 | `22e4d9e`、`bead391`、`ff4a097`、`bbf8656`、`acc5f9e` |
| 三家等待牌及他家對自己的推估 | `88948ea`、`7b20f8c`、`fec42e7`、`9b20cdf` |

三條分支的試合併結果與主分支檔案完全一致。其餘 15 條與已改進的實作有衝突。合併紀錄保留原分支提交的歷史，檔案採用上表版本。

## 網頁麻將模擬器

在 Open Mahjong 根目錄執行 `npm run simulator`。網頁牌桌已作為普通來源目錄納入主專案。準備程式會定位已提交的牌桌，供本機服務和牌面圖集使用。

| 用途 | 路徑 |
| --- | --- |
| 開發網頁牌桌 | [模擬器來源](../simulator/majiang-taiwan/) |
| 查找提交前的修改紀錄 | [原改版補丁](../simulator/majiang-taiwan/patches/majiang-taiwan.patch) |
| 定位牌桌程式 | [準備程式](../scripts/prepare-majiang-taiwan.mjs) |
| 啟動牌桌與 Open Mahjong 整合 | [本機服務](../scripts/serve-majiang-taiwan-fixture.mjs) |
| 重建視覺辨識的牌面圖集 | [圖集建置](../scripts/build-majiang-taiwan-atlas.mjs) |

日常開發使用 `simulator/majiang-taiwan/`。先前獨立倉庫的完整 Git 歷史和壓縮備份都留在本機備份區。
