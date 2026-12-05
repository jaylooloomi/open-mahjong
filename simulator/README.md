# 遊戲模擬器

| 目錄 | 用途 |
| --- | --- |
| [majiang-taiwan](majiang-taiwan/) | 現有的台灣十六張麻將沙盒，使用既有啟動及測試指令 |
| [gamesofa-mahjong](gamesofa-mahjong/) | 神來也十六張麻將的參考沙盒預留目錄，尚未實作 |

## 台灣十六張網頁練習桌

在 Open Mahjong 根目錄執行 `npm run simulator`，再開啟[本機牌桌](http://127.0.0.1:8766/)。

牌桌的 [HTML、程式、圖像、音效和測試](majiang-taiwan/)與 Open Mahjong 一起提交。執行 `npm run test:simulator` 可測試牌桌。啟動器與辨識圖集建置都直接讀取這個目錄。

[視覺辨識標記](majiang-taiwan/integration/majiang-taiwan-visual.css)及[不移動滑鼠的出牌整合](majiang-taiwan/integration/majiang-taiwan-accessibility.mjs)由牌桌服務載入。開發其他版本時可把自訂目錄傳給 `npm run simulator`。

來源以 [chymmike 的台灣十六張版本](https://github.com/chymmike/majiang-taiwan/tree/8119bb1f57fd8e97435c02b7f029c505283876cb)為基礎，該版本源自 [Pomax 的 Mahjong](https://github.com/Pomax/mahjong)。[原改版補丁](majiang-taiwan/patches/majiang-taiwan.patch)保留作為這次納入前的修改紀錄。
