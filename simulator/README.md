# 台灣十六張網頁練習桌

在 Open Mahjong 根目錄執行 `npm run simulator`，再開啟[本機牌桌](http://127.0.0.1:8766/)。

本目錄包含[牌桌改版補丁](majiang-taiwan.patch)、[視覺辨識標記](majiang-taiwan-visual.css)和[不移動滑鼠的出牌整合](majiang-taiwan-accessibility.mjs)。啟動時會以固定的[上游版本](https://github.com/chymmike/majiang-taiwan/tree/8119bb1f57fd8e97435c02b7f029c505283876cb)套用這份補丁，將產物存到 `.tmp/`。這個流程也供辨識圖集建置使用。

本機開發副本放在 `simulator/majiang-taiwan/`，包含自己的 Git 歷史，可用 `npm run simulator -- simulator/majiang-taiwan` 啟動該份程式。Open Mahjong 版控追蹤補丁和整合資源。開發副本和備份留在本機。
