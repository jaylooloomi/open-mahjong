import { config } from "../../../../config.js";

const openMahjongFinishDeal = [
  0,1,2,3,4,5,9,10,11,24,25,26,32,32,32,18, // Player 0
  6,7,8,12,13,14,21,22,23,27,27,27,19,19,15,16, // Player 1
  2,33,9,21,17,31,6,12,19,25,3,8,28,16,18,5, // Player 2
  22,27,25,13,12,21,23,29,8,17,11,7,5,24,26,18, // Player 3
];
const openMahjongAddedKongDeal = [
  0,1,2,3,4,5,9,10,11,24,25,26,20,20,18,29, // Player 0 holds two 3-dot.
  ...openMahjongFinishDeal.slice(16, 48),
];
// Pung the first 3-dot, then discard West. After the next three seats,
// player 0 draws the fourth 3-dot; Green Dragon is the possible replacement.
const openMahjongAddedKongDraws = [30,20,28,29,33,20,31];

/**
 * We need a way to debug play with specific walls, so...
 */
const WallHack = {
  hacks: {
    open_mahjong_heavenly_win: [
      ...openMahjongFinishDeal,
      18, // The dealer draws 1-dot to pair their singleton on the opening deal.
    ],
    open_mahjong_earthly_win: [
      ...openMahjongFinishDeal,
      30,17, // Discard North. The right-hand seat completes 789-characters on its first draw.
    ],
    open_mahjong_earth_ready: [
      0,1,2,3,4,5,12,13,14,24,25,26,32,32,32,18,
      ...openMahjongFinishDeal.slice(16),
      // First hand: discard 6-characters into the right seat's win to pass the deal.
      // Second hand: as North, declare on West. Left claims a chow before the 1-dot draw.
      30,29,28,29,30,21,18,28,
    ],
    open_mahjong_draw_after_first_discard: [
      { livePrefixOnly: true },
      ...openMahjongFinishDeal,
      30, // Player 0 draws North as the final live tile and discards it without a claim.
    ],
    open_mahjong_kong_supplement: [
      ...openMahjongFinishDeal,
      30, // Player 0 draws and discards North.
      32, // Player 1 discards Red Dragon, player 0 can call an exposed kong.
      29, // Player 0 supplements with West and can discard again.
    ],
    open_mahjong_added_kong: [
      ...openMahjongAddedKongDeal,
      ...openMahjongFinishDeal.slice(48),
      ...openMahjongAddedKongDraws,
    ],
    open_mahjong_rob_added_kong: [
      ...openMahjongAddedKongDeal,
      0,1,2,3,4,5,9,10,11,32,32,32,18,19,33,29, // Player 3 becomes ready for 3-dot after drawing White Dragon.
      ...openMahjongAddedKongDraws,
    ],
    open_mahjong_upstream_kong: [
      ...openMahjongFinishDeal.slice(0, 48),
      0,0,0,17,17,17,24,25,26,31,31,31,33,33,6,7, // Player 3
      30, // Player 0 draws and discards North.
      28,29, // Player 1 and player 2 both discard South.
      32, // Player 3 (upstream) discards Red Dragon: pung only, no exposed kong.
    ],
    open_mahjong_kong_blocked_self_draw: [
      ...openMahjongFinishDeal,
      30, // Player 0 draws and discards North.
      32, // Player 1 discards Red Dragon, player 0 can call an exposed kong.
      18, // The 1-dot supplement would complete the hand, but cannot win after this kong.
    ],
    open_mahjong_win_on_discard: [
      ...openMahjongFinishDeal,
      30, // Player 0 draws and discards North, leaving a 1-dot wait.
      18, // Player 1 discards 1-dot and player 0 can call a win.
    ],
    open_mahjong_fast_finish: [
      0,1,2,3,4,5,9,10,11,24,25,26,32,32,33,33,
      ...openMahjongFinishDeal.slice(16),
      30, // North is the only discard that keeps player 0 in tenpai.
      33, // Player 1 discards White Dragon into player 0's pair-of-pairs wait.
    ],
    open_mahjong_pung_hand: [
      1,1,1,4,4,4,9,9,9,24,24,24,32,32,32,33, // Five pungs and one White Dragon.
      ...openMahjongFinishDeal.slice(16),
      30, // Player 0 discards the newly drawn North.
      33, // Player 1 discards White Dragon to complete the winning pair.
    ],
    open_mahjong_declare_tenpai: [
      ...openMahjongFinishDeal,
      30,12,25,8, // Player 0 first discards North to declare a 1-dot wait.
      29,30,21,28, // Player 0 next draws and discards the non-winning West.
      18, // Player 0 draws 1-dot on their third turn and can declare a self-draw.
    ],
    open_mahjong_ready_counts: [
      0,1,2,3,4,5,9,10,11,32,32,32,18,19,20,21, // Player 0 holds 1234-dot.
      6,7,8,12,13,14,20,22,23,27,27,27,19,19,15,16,
      2,33,9,22,17,31,6,12,19,24,3,8,28,16,26,5,
      22,27,24,13,12,23,23,29,8,17,11,7,5,24,26,28,
      25, // 8-dot has six outs. Discarding 1- or 4-dot has three outs each.
    ],
    open_mahjong_ready_chow_counts: [
      0,1,2,3,4,5,9,10,11,32,32,32,18,19,20,21, // Keep 1234-dot when declaring.
      0,1,2,6,7,8,12,13,14,27,27,27,22,22,20,30, // Right discards isolated 3-dot after pairing North.
      2,33,9,18,17,31,6,12,19,24,3,8,28,16,26,5, // Opposite can chow only 123-dot.
      22,27,24,13,12,23,23,29,8,17,11,7,5,24,26,28,
      25,30, // Declare by discarding 8-dot; right draws North.
    ],
    open_mahjong_multiple_chows: [
      0,1,2,3,4,5,12,13,15,16,21,22,23,27,27,18, // Player 0
      3,19,14,24,8,20,7,18,31,29,4,12,10,23,33,6, // Player 1
      21,33,29,15,23,24,20,11,12,19,13,8,7,25,22,27, // Player 2
      0,0,0,17,17,17,24,25,26,31,31,31,33,33,6,7, // Player 3
      30, // Player 0 draws and discards North.
      29, // Player 1 draws West and discards White Dragon.
      28, // Player 2 draws and discards South.
      14, // Player 3 discards 6-characters, allowing 456, 567 or 678.
    ],
    open_mahjong_two_dot_chows: [
      0,1,2,3,4,5,20,21,23,26,12,13,14,27,27,9, // Player 0 holds 3-, 4-, and 6-dot, without 7-dot.
      3,10,23,15,8,11,7,9,31,29,4,21,19,14,33,6, // Player 1
      12,33,29,24,14,15,11,20,21,10,22,8,7,16,13,27, // Player 2
      0,0,0,26,26,26,15,16,17,31,31,31,33,33,6,7, // Player 3 (upstream)
      30,29,28,22, // Discard the drawn North. Player 3 then discards 5-dot.
    ],

    self_drawn_win_clean: [
      1,1,1,   2,2,2,   3,3,3,   4,4,4,      5, // p0
      16,16,16,17,17,17,18,18,18,19,19,19,  27, // p1
      11,11,11,12,12,12,13,13,13,14,14,14,  15, // p2
      6,6,6,7,7,7,8,8,8,9,9,9,              10, // p3
      5 // p0 win
    ],

    self_drawn_win: [
      1,1,1,  23,23,23,  2,3,4,   24,24,24,  5, // p0
      16,16,16,17,17,17,18,18,18,19,19,19,  27, // p1
      11,11,11,12,12,12,13,13,13,14,14,14,  15, // p2
      6,6,6,7,7,7,8,8,8,9,9,9,              10, // p3
      5 // p0 win
    ],

    form_melded_kong_off_initial: [
      0,3,6, 9,21,15, 18,21,24, 12,3,9, 13,    // p0
      1,1,1, 2,2,2, 12,19,21, 4,4,4, 0,        // p1
      7,7,7, 8,8,8, 10,10,10, 11,11,11, 0,     // p2
      16,16,16, 17,17,17, 20,20,20, 6,6,6, 25, // p3
      5, // p0 discard
      5, // p1 discards 21, p0 pungs, discard 24
      9, // p1 not a win, discards
      13, // p2 not a win, discards
      12, // p3 not a win, discard
      21, // p0 can now meld a kong
    ],

    kong_in_initial_deal: [
      1,1,1,     2,2,2,     3,3,3,     4,4,4,4, // p0
      16,16,16,17,17,17,18,18,18,19,19,19,   5, // p1
      11,11,11,12,12,12,13,13,13,14,14,14,  15, // p2
      6,6,6,7,7,7,8,8,8,9,9,9,              10, // p3
      5, // p0 supplement
      5  // p0 win
    ],

    kong_from_first_discard: [
      1,1,1,   2,2,2,   3,3,3,   4,4,4,      5, // p0
      16,16,16,17,17,17,18,18,18,19,19,19,   4, // p1
      11,11,11,12,12,12,13,13,13,14,20,14,  15, // p2
      6,6,6,7,7,7,8,8,8,9,9,9,              10, // p3
      16, // p1 kong
      5   // p0 win
    ],

    robbing_a_kong: [
      1,1,1,   2,2,2,   3,3,3,   4,4,    22,23, // p0
      16,16,16,17,17,17,18,18,18,14,14,14,  15, // p1
      11,11,11,12,12,12,13,13,13,24,24,24,  15, // p2
      6,6,6,7,7,7,8,8,8,9,9,9,              10, // p3
      5,  // p0 discard
      24, // p1 kong
      // p0 can win by robbing this kong.
    ],

    robbing_a_selfdrawn_kong: [
      1,1,1,   2,2,2,   3,3,3,   4,4,    22,23, // p0
      16,16,16,17,17,17,18,18,18,24,24,24,   4, // p1
      11,11,11,12,12,12,13,13,13,14,14,14,  15, // p2
      6,6,6,7,7,7,8,8,8,9,9,9,              10, // p3
      5,  // p0 discard
      24, // p1 kong
      // p0 can win by robbing this kong.
    ],

    melded_kong: [
      1,1,1,   2,2,2,   3,3,3,   4,5,    28,28, // p0
      16,16,16,17,17,17,18,18,18,19,19,19,   28, // p1
      11,11,11,12,12,12,13,13,13,14,20,14,  15, // p2
      6,6,6,7,7,7,8,8,8,9,9,9,              10, // p3
      30, // gets discarded by p0
      27,  // discard by p1, pung by p0, discard 4
      30, // gets discarded by p1
      30, // gets discarded by p2
      30, // gets discarded by p3
      28, // melded kong for p0
    ],

    chow_by_player_1: [
      1,1,1,   2,2,2,   3,3,3,   4,4,4,      5, // p0
      16,16,16,17,17,17,20,20,20, 23,24,26,  5, // p1
      11,11,11,12,12,12,13,13,13,14,14,14,  26, // p2
      6,6,6,7,7,7,8,8,8,9,9,9,              10, // p3
      25 // chow for p1
    ],

    all_bonus_to_player: [
      34,35,36,37,38,39,40,41,                  // p0 bonus tiles
      1,1,24,2,2,26,3,3,28,4,4,30,5,            // p0
      16,16,16,17,17,17,18,18,18,19,19,19,   5, // p0
      11,11,11,12,12,12,13,13,13,14,14,14,  26, // p0
      6,6,6,7,7,7,8,8,8,9,9,9,              10, // p0
    ],

    thirteen_orphans: [
      0,8,9,17,18,26,27,28,29,30,31,32,33,    // p0
      16,16,16,17,17,17,18,18,18,19,19,19,5,  // p1
      11,11,11,12,12,12,13,13,13,14,14,14,26, // p2
      6,6,6,7,7,7,8,8,8,9,9,9,10,             // p3
      27 // p0 win
    ],

    all_green: [
      1,2,3,   2,2,2,   5,5,5,   7,7,7,     31, // p0
      16,16,16,17,17,17,18,18,18,19,19,19,   5, // p1
      11,11,11,12,12,12,13,13,13,14,14,14,  26, // p2
      6,6,6,7,7,7,8,8,8,9,9,9,              10, // p3
      31 // p0 win (pair)
    ],

    nine_gates: [
      0,0,0, 1,2,3,4,5,6,7, 8,8,8,              // p0
      16,16,16,17,17,17,18,18,18,19,19,19,  5,  // p1
      11,11,11,12,12,12,13,13,13,14,14,14,  26, // p2
      6,6,6,7,7,7,8,8,8,9,9,9,              10, // p3
      3 // p0 win
    ],

    little_three_dragons: [
      1,1,1,  23,23,23,  2,3,4,  24,24,24,   5, // p0
      31,31,31,32,32,32,33,33,18,19,19,19,  27, // p1, pung of green, pung of red, pair of white
      11,11,11,12,12,12,13,13,13,14,14,14,  15, // p2
      6,6,6,7,7,7,8,8,8,9,9,9,              10, // p3
      5 // p0 win
    ],

    chow_for_player_0: [
      0,3,6, 9,24,25, 18,21,24, 12,3,9, 13,    // p0
      1,1,1, 2,2,2, 12,19,21, 4,4,4, 0,        // p1
      7,7,7, 8,8,8, 10,10,10, 11,11,11, 0,     // p2
      16,16,16, 17,17,17, 20,20,20, 6,6,6, 25, // p3
      5, // p0 discard
      5, // p1 discards 21
      5, // p2 discards 5
      23, // p3 discards 14
    ],

    '5_6_7_plus_5': [
      0,3,6, 9,14,15, 22,23,24,30, 3,9, 13,    // p0
      1,1,1, 2,2,2, 12,19,21, 4,4,4, 0,        // p1
      7,7,7, 8,8,8, 10,10,10, 11,11,11, 0,     // p2
      16,16,16, 17,17,17, 20,20,20, 6,6,6, 26, // p3
      5, // p0 discard
      5, // p1 discards
      5, // p2 discards
      22, // p3 discards
    ],

    '5_6_7_plus_6': [
      0,3,6, 9,14,15, 22,23,24,30, 3,9, 13,    // p0
      1,1,1, 2,2,2, 12,19,21, 4,4,4, 0,        // p1
      7,7,7, 8,8,8, 10,10,10, 11,11,11, 0,     // p2
      16,16,16, 17,17,17, 20,20,20, 6,6,6, 26, // p3
      5, // p0 discard
      5, // p1 discards
      5, // p2 discards
      23, // p3 discards
    ],

    '5_6_7_plus_7': [
      0,3,6, 9,14,15, 22,23,24,30, 3,9, 13,    // p0
      1,1,1, 2,2,2, 12,19,21, 4,4,4, 0,        // p1
      7,7,7, 8,8,8, 10,10,10, 11,11,11, 0,     // p2
      16,16,16, 17,17,17, 20,20,20, 6,6,6, 26, // p3
      5, // p0 discard
      5, // p1 discards
      5, // p2 discards
      24, // p3 discards
    ],

    '5_6_7_8_plus_6': [
      0,3,6, 9,14,15, 22,23,24,25, 3,9, 13,    // p0
      1,1,1, 2,2,2, 12,19,21, 4,4,4, 0,        // p1
      7,7,7, 8,8,8, 10,10,10, 11,11,11, 0,     // p2
      16,16,16, 17,17,17, 20,20,20, 6,6,6, 26, // p3
      5, // p0 discard
      5, // p1 discards 21
      5, // p2 discards 5
      23, // p3 discards 14
    ],

    pung_chow_conflict: [
      0,3,6, 9,14,15, 22,24,25, 3,9,13, 32 ,   // p0
      1,1,1, 2,2,2, 12,19,21, 23,23, 0,4,      // p1
      7,7,7, 8,8,8, 10,10,10, 11,11,11, 0,     // p2
      16,16,16, 17,17,17, 20,20,20, 6,6,6, 26, // p3
      5, // p0 discard
      5, // p1 discards
      5, // p2 discards
      23, // p3 discards
    ],
    cantonese_chicken_hand: [
      1,1,1, 2,2,2, 6,7,8, 23,23, 9,9,         // p1
      3,3,21, 21,14,15, 22,24,25, 3,9,13, 32 , // p0
      7,7,7, 8,8,8, 10,10,10, 11,11,11, 0,     // p2
      16,16,16, 17,17,17, 20,20,20, 6,6,6, 26, // p3
      36, // p0 bonus tile
      5,5,5,15,15,
      1, // p0 selfdrawn win
    ],
  },

  set(wall, tiles) {
    tiles = tiles.slice();

    // If we're wall hacking, we want to ensure that the
    // PRNG is seeded with a known value. If there is a
    // config object as element [0], use its seed value,
    // use that. If not, seed it with the value 1.
    const options = typeof tiles[0] === "object" ? tiles.shift() : {};
    config.PRNG.seed(options.seed || 1);

    let base = wall.getBase();
    tiles.forEach(tile => base.splice(base.indexOf(tile),1));
    const shuffled = wall.shuffle(base);
    wall.tiles = tiles.concat(options.livePrefixOnly ? shuffled.slice(0, wall.deadSize) : shuffled);
    wall.remaining = wall.tiles.length - wall.deadSize;
    wall.dead = wall.remaining === 0;
  }
};

export { WallHack };
