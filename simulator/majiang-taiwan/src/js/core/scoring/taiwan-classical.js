import { config } from "../../../config.js";
import { Ruleset } from "./ruleset.js";

function awardTai(result, id, name, tai, { major = false, logName = name } = {}) {
    result.tai += tai;
    result.patterns.push({ id, name, tai, major });
    result.log.push(`${tai} 台 ${logName}`);
}

/**
 * Taiwan 16-tile mahjong rules (台灣十六張麻將).
 *
 * Scoring: 底 + 台 system (base + tai).
 * Formula: winner receives (BASE_SCORE + TAI_SCORE × tai_count)
 *   - Self-draw: all 3 losers pay
 *   - Discard win: only discarder pays
 *   - Dealer (莊家) adds 1 tai
 */
class TaiwanClassical extends Ruleset {

    constructor() {
        super(
            Ruleset.TAIWAN_BASE_TAI,
            0,      // start score (台灣通常從 0 開始計)
            9999,   // limit (set high, we don't use points/doubles limit)
            0,      // points for winning (handled via tai)
            false,  // no-point hand (屁胡 still gets base)
            false,  // losers do NOT settle scores among themselves
            false,  // east does NOT double up (handled via tai)
            false,  // selfdraw does NOT pay double (handled via tai)
            false,  // discarder does NOT pay double (handled via tai)
            false,  // wind direction: counter-clockwise (default)
            false   // deal does not pass when east wins (莊家胡牌連莊)
        );
    }

    // ===== Individual set scoring =====
    // Taiwan scoring doesn't award points per-set like Chinese Classical.
    // All scoring is done via tai in checkWinnerHandPatterns.

    getPairValue(tile, locked, concealed, names, windTile, windOfTheRoundTile) {
        // No per-pair points in Taiwan rules
        return undefined;
    }

    getChowValue(tile, locked, concealed, names, windTile, windOfTheRoundTile) {
        // No per-chow points
        return undefined;
    }

    getPungValue(tile, locked, concealed, names, windTile, windOfTheRoundTile) {
        // No per-pung points (tai counted in checkWinnerHandPatterns)
        return undefined;
    }

    getKongValue(tile, locked, concealed, names, windTile, windOfTheRoundTile) {
        // No per-kong points (tai counted in checkWinnerHandPatterns)
        return undefined;
    }

    /**
     * Bonus tile scoring for Taiwan rules.
     * Each flower/season = 1 tai.
     * All 4 flowers (花槓) = bonus 2 tai.
     * All 4 seasons (花槓) = bonus 2 tai.
     * All 8 (八仙過海) = 8 tai total (replaces individual).
     */
    checkBonusTilePoints(bonus, windTile, names, result) {
        const allF = this.allFlowers(bonus);
        const allS = this.allSeasons(bonus);

        if (allF && allS) {
            // 八仙過海: 8 tai
            awardTai(result, "eight-flowers", "八仙過海", 8, { major: true });
            return;
        }

        // Individual flower/season tiles: 1 tai each
        bonus.forEach(tile => {
            awardTai(result, `flower-${tile}`, `花牌 (${names[tile]})`, 1);
        });

        // 花槓 (all 4 flowers or all 4 seasons)
        if (allF) {
            awardTai(result, "flower-kong", "花槓 (四季齊)", 2);
        }
        if (allS) {
            awardTai(result, "season-kong", "花槓 (四君子齊)", 2);
        }
    }

    /**
     * Non-winner hand patterns (applicable to all players).
     * Taiwan rules: losers don't settle, so this is mostly a no-op.
     */
    checkHandPatterns(scorePattern, windTile, windOfTheRoundTile, tilesLeft, scoreObject) {
        // No scoring for non-winners in Taiwan rules
    }

    /**
     * Calculate tai (台) for the winner.
     * This is the core of Taiwan scoring.
     */
    checkWinnerHandPatterns(scorePattern, winset, selfdraw, selftile, robbed, windTile, windOfTheRoundTile, tilesLeft, result,
        { declaredReady = false, opening } = {}) {
        const names = config.TILE_NAMES;
        const state = this.getState(scorePattern, winset, selfdraw, selftile, robbed, windTile, windOfTheRoundTile, tilesLeft);
        const isDealer = windTile === 27;
        const heavenWin = isDealer && selfdraw && opening?.dealerOpeningWin === true;
        const earthWin = !isDealer && selfdraw && opening?.firstOwnDraw === true;
        const humanWin = !selfdraw && !robbed && opening?.fromFirstDiscard === true;
        const earlyReady = declaredReady && opening?.passedLegalWinSinceReady === false &&
            opening.earlyReady === (isDealer ? "heaven" : "earth");

        // Opening awards depend on recorded events as well as the winning hand shape.
        if (heavenWin) awardTai(result, "heaven-win", "天胡", 24, { major: true });
        if (earthWin) awardTai(result, "earth-win", "地胡", 16, { major: true });
        if (humanWin) awardTai(result, "human-win", "人胡", 8, { major: true });

        // The practice table uses Pocket Mahjong's dealer-only 天聽 alongside GameSofa's 地聽.
        const awardEarlyReady = earlyReady && !humanWin && !heavenWin && !earthWin;
        if (awardEarlyReady) {
            if (isDealer) awardTai(result, "heaven-ready", "天聽", 16, { major: true });
            else awardTai(result, "earth-ready", "地聽", 4, { major: true });
            if (selfdraw) awardTai(result, "self-draw", "自摸", isDealer ? 1 : 2);
        } else if (!heavenWin && !earthWin) {
            // The winning discard locks its set for settlement, but was not a prior call.
            const isMenqing = state.concealedCount === scorePattern.length - (winset ? 1 : 0);
            if (isMenqing && selfdraw) awardTai(result, "concealed-self-draw", "門清自摸", 3);
            else if (selfdraw) awardTai(result, "self-draw", "自摸", 1);
            else if (isMenqing) awardTai(result, "concealed-hand", "門清", 1);
        }

        if (isDealer) {
            awardTai(result, "dealer", "莊家", 1);
            if (this.dealerStreak > 0) {
                awardTai(result, "dealer-streak", `連莊 (連${this.dealerStreak}拉${this.dealerStreak})`, this.dealerStreak);
            }
        }

        if (state.chowhand && !state.majorPair && !state.honours && !selfdraw && !state.outonPair) {
            awardTai(result, "all-chows", "平胡", 2);
        }

        if (state.punghand && !state.allhonours) awardTai(result, "all-pungs", "碰碰胡", 4, { major: true });
        if (state.onesuit) {
            if (state.allhonours) awardTai(result, "all-honors", "字一色", 8, { major: true });
            else if (state.honours) awardTai(result, "mixed-one-suit", "湊一色", 4, { major: true });
            else awardTai(result, "pure-one-suit", "清一色", 8, { major: true });
        }

        const dragonTotal = state.dragonPungCount + state.dragonKongCount;
        if (dragonTotal === 3) {
            awardTai(result, "big-three-dragons", "大三元", 8, { major: true });
        } else if (dragonTotal === 2 && state.dragonPair) {
            awardTai(result, "small-three-dragons", "小三元", 4, { major: true });
        } else {
            const dragonNames = { 31: "發財", 32: "紅中", 33: "白板" };
            scorePattern.forEach(set => {
                const tiles = set.tiles();
                const face = tiles[0];
                if (dragonNames[face] && tiles.length >= 3 && face === tiles[1]) {
                    awardTai(result, `dragon-pung-${face}`, dragonNames[face], 1, { logName: `三元牌刻子 (${names[face]})` });
                }
            });
        }

        const windTotal = state.windPungCount + state.windKongCount;
        if (windTotal === 4) {
            awardTai(result, "big-four-winds", "大四喜", 16, { major: true });
        } else {
            if (windTotal === 3 && state.windPair) awardTai(result, "small-four-winds", "小四喜", 8, { major: true });
            if (state.ownWindPung || state.ownWindKong) awardTai(result, "seat-wind", "門風刻", 1);
            if (state.wotrPung || state.wotrKong) awardTai(result, "round-wind", "圈風刻", 1);
        }

        let concealedPungCount = 0;
        scorePattern.forEach(set => {
            const tiles = set.tiles();
            const face = tiles[0];
            if (tiles.length === 4) {
                if (set.concealed) awardTai(result, `concealed-kong-${face}`, `暗槓 (${names[face]})`, 2);
                else awardTai(result, `open-kong-${face}`, `明槓 (${names[face]})`, 1);
            }
            if (tiles.length >= 3 && face === tiles[1] && (!set.locked || set.concealed)) concealedPungCount++;
        });

        if (concealedPungCount === 3) awardTai(result, "three-concealed-pungs", "三暗刻", 2, { major: true });
        else if (concealedPungCount === 4) awardTai(result, "four-concealed-pungs", "四暗刻", 5, { major: true });
        else if (concealedPungCount >= 5) awardTai(result, "five-concealed-pungs", "五暗刻", 8, { major: true });

        if (state.robbed) awardTai(result, "rob-kong", "搶槓", 1);
        if (state.lastTile) {
            if (selfdraw) awardTai(result, "last-wall-tile", "海底撈月", 1);
            else awardTai(result, "last-discard", "河底撈魚", 1);
        }
        if (!selfdraw && state.outonPair && state.concealedCount === 0) awardTai(result, "all-exposed", "全求人", 2);
        if (declaredReady && !earlyReady) awardTai(result, "declared-ready", "宣告聽牌", 1);
    }

    /**
     * Override limit hand checking for 16-tile.
     * Thirteen orphans (十三么) requires exactly 14 tiles — not applicable.
     * Nine gates (九蓮寶燈) also requires 14 tiles — not applicable.
     */
    checkForLimit(allTiles, lockedSize) {
        // These limit hands don't apply to 16-tile mahjong
        return undefined;
    }

    /**
     * Override getTileScore to use tai-based scoring.
     */
    getTileScore(scorePattern, windTile, windOfTheRoundTile, bonus, winset, winner, selfdraw, selftile, robbed, tilesLeft,
        options) {
        let names = config.TILE_NAMES;

        // Start with empty result
        let result = { score: 0, doubles: 0, tai: 0, patterns: [], log: [], total: 0 };
        result.wind = windTile;
        result.wotr = windOfTheRoundTile;

        // Bonus tiles (花牌)
        this.checkBonusTilePoints(bonus, windTile, names, result);

        // Hand patterns for non-winners
        this.checkHandPatterns(scorePattern, windTile, windOfTheRoundTile, tilesLeft, result);

        if (winner) {
            // Winner-specific patterns (all the tai calculation)
            this.checkWinnerHandPatterns(scorePattern, winset, selfdraw, selftile, robbed, windTile, windOfTheRoundTile, tilesLeft, result, options);
        }

        // Convert tai to total score: 底 + 台 × 台數
        let base = config.BASE_SCORE || 300;
        let taiValue = config.TAI_SCORE || 20;
        result.total = base + (result.tai * taiValue);

        result.log.push(`── 合計 ${result.tai} 台 ──`);
        result.log.push(`得分: ${base}底 + ${result.tai}台 × ${taiValue} = ${result.total}`);

        return result;
    }

    /**
     * Override settleScores for Taiwan rules:
     * - Self-draw: all 3 losers each pay the full amount
     * - Discard win: only the discarder pays
     */
    settleScores(scores, winningplayer, eastplayer, discardpid) {
        console.debug(`%c台灣結算`, `color: red`);

        let adjustments = [0, 0, 0, 0];
        let wscore = scores[winningplayer].total;
        let selfdraw = (discardpid === false);

        if (selfdraw) {
            // 自摸: 三家各付
            for (let i = 0; i < 4; i++) {
                if (i === winningplayer) continue;
                adjustments[winningplayer] += wscore;
                adjustments[i] -= wscore;
                console.debug(`${winningplayer} 從 ${i} 收 ${wscore}`);
            }
        } else {
            // 放槍: 放槍者付
            adjustments[winningplayer] += wscore;
            adjustments[discardpid] -= wscore;
            console.debug(`${winningplayer} 從 ${discardpid} (放槍) 收 ${wscore}`);
        }

        return adjustments;
    }
}

// Register as a ruleset
Ruleset.register(TaiwanClassical);

export { TaiwanClassical };
