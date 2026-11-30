const seatPositions = { right: "右家", top: "對家", left: "左家" };
const suitNames = ["條", "萬", "筒"];
const meldNames = {
  chow: "吃牌",
  pung: "碰牌",
  "concealed-kong": "暗槓",
  "exposed-kong": "明槓",
  "added-kong": "補槓",
};
const supplementReasons = { "kong-supplement": "槓上補牌", "flower-supplement": "補花進牌" };

function faceName(face) {
  if (Number.isInteger(face) && face >= 0 && face < 27) return `${"一二三四五六七八九"[face % 9]}${suitNames[Math.floor(face / 9)]}`;
  return ["東風", "南風", "西風", "北風", "發財", "紅中", "白板", "蘭花", "梅花", "菊花", "竹子",
    "春", "夏", "秋", "冬"][face - 27] ?? "牌面未確認";
}

function seatName(id, position) {
  if (id === 0) return "你";
  if (!Number.isInteger(id)) return "玩家未確認";
  return seatPositions[position] ? `${seatPositions[position]}（電腦 ${id}）` : `電腦 ${id}`;
}

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function tile(face, highlightLabel = "") {
  const node = element("span", "hand-result-tile");
  const label = highlightLabel ? `${highlightLabel} ${faceName(face)}` : faceName(face);
  node.setAttribute("tile", String(face));
  node.setAttribute("role", "img");
  node.setAttribute("aria-label", label);
  node.title = label;
  return node;
}

function tileGroup(kind, label, faces, claimedTile) {
  const group = element("div", "hand-result-group");
  group.dataset.group = kind;
  group.setAttribute("role", "group");
  group.setAttribute("aria-label", label);
  group.append(element("span", "hand-result-group-label", label));
  const row = element("div", "hand-result-tile-row");
  const claimedIndex = Number.isInteger(claimedTile) ? faces.indexOf(claimedTile) : -1;
  row.append(...faces.map((face, index) => tile(face, kind === "winning" ? label : index === claimedIndex ? "接牌" : "")));
  group.append(row);
  return group;
}

function renderHandResult(result, patterns) {
  const { winner, winningTile, source, reason, concealed, melds, flowers } = result;
  const card = element("section", "hand-result");
  card.dataset.sourceKind = source.kind;
  const winnerLabel = seatName(winner.id, winner.position);
  const fromLabel = seatName(source.seat, source.position);
  const face = winningTile == null ? "" : faceName(winningTile);
  let title = `${winnerLabel}胡${face || "牌"}`;
  if (source.kind === "self-draw") title = `${winnerLabel}自摸${face ? ` ${face}` : ""}`;
  else if (source.kind === "discard") {
    title = `${winnerLabel}胡${face || "牌"}，${Number.isInteger(source.seat) ? `${fromLabel}放槍` : "放槍者未確認"}`;
  } else if (source.kind === "rob-kong") {
    title = `${winnerLabel}搶槓胡${face}${Number.isInteger(source.seat) ? `，${fromLabel}開槓` : ""}`;
  }
  card.append(element("h3", "hand-result-heading", title));
  const wind = ["東風", "南風", "西風", "北風"][winner.wind];
  const labels = [wind && `門風 ${wind}`, supplementReasons[reason],
    source.kind === "unknown" && "胡牌來源未確認"].filter(Boolean);
  if (labels.length) card.append(element("div", "hand-result-context", labels.join(" · ")));

  const major = Array.isArray(patterns) ? patterns.filter(pattern =>
    pattern?.major === true && typeof pattern.name === "string" && pattern.name.trim() &&
    Number.isInteger(pattern.tai) && pattern.tai > 0) : [];
  if (major.length) {
    const list = element("ul", "hand-result-patterns");
    list.setAttribute("role", "list");
    list.setAttribute("aria-label", "本局主要牌型");
    for (const { name, tai } of major) {
      const pattern = element("li", "hand-result-pattern");
      pattern.append(element("strong", "hand-result-pattern-name", name),
        element("span", "hand-result-pattern-tai", `${tai} 台`));
      list.append(pattern);
    }
    card.append(list);
  }

  const hand = element("div", "hand-result-tiles");
  if (Array.isArray(concealed) && concealed.length) hand.append(tileGroup("concealed", "手牌", concealed));
  else if (concealed == null) hand.append(element("span", "hand-result-context", "手牌資料未確認"));
  if (winningTile == null) {
    hand.append(element("span", "hand-result-context", "胡牌牌面未確認"));
  } else {
    card.dataset.winningFace = String(winningTile);
    const winning = tileGroup("winning", source.kind === "self-draw" ? "自摸牌" : "胡牌", [winningTile]);
    hand.append(winning);
  }
  card.append(hand);

  const sets = element("div", "hand-result-sets");
  for (const meld of melds ?? []) {
    if (meld.tiles?.length) sets.append(tileGroup(meld.kind, meldNames[meld.kind] ?? "牌組", meld.tiles, meld.claimedTile));
  }
  if (flowers?.length) sets.append(tileGroup("flowers", "花牌", flowers));
  if (sets.childElementCount) card.append(sets);
  return card;
}

export { renderHandResult };
