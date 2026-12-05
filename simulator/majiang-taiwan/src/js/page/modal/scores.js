import { Ruleset } from "../../core/scoring/ruleset.js";
import { renderHandResult } from "./hand-result.js";

function playerName(seat) {
  return seat === 0 ? "你" : `電腦 ${seat}`;
}

class ScoreModal {
  constructor(modal) {
    this.modal = modal;
  }

  /**
   * Show the entire game's score progression
   */
  showFinalScores(gameui, rules, scoreHistory, resolve) {
    let panel = this.modal.makePanel(`final-scores`);
    panel.innerHTML = `<h3>遊戲結束</h3>`;

    let base = new Array(4).fill(rules.player_start_score);

    let table = document.createElement('table');
    let tbody = document.createElement('tbody');
    table.appendChild(tbody);
    tbody.innerHTML = `
      <tr>
        <th>局</th>
        <th>玩家 0</th>
        <th>玩家 1</th>
        <th>玩家 2</th>
        <th>玩家 3</th>
        <th>&nbsp;</th>
      </tr>
      <tr>
        <td>&nbsp;</td>
        ${base.map(v => `<td>${v}</td>`).join('\n')}
        <td>&nbsp;</td>
      </tr>
    `;

    scoreHistory.forEach((record, hand) => {
      hand = hand + 1;
      let row = document.createElement('tr');
      let content = [0, 1, 2, 3].map(id => {
        let winner = record.fullDisclosure[id].winner;
        let value = record.adjustments[id];
        let score = (base[id] = base[id] + value);
        let wind = record.fullDisclosure[id].wind;
        let title = [winner ? '胡牌' : false, wind === 0 ? '莊家' : false].filter(v => v).join(', ');
        return `
          <td title="${title}">
            <span${wind === 0 ? ` class="east"` : ``} >${winner ? `<strong>${score}</strong>` : score}</span>
          </td>
        `;
      });
      row.innerHTML = `
        <td>${hand}</td>
        ${content.join('\n')}
        <td><button>明細</button></td>
      `;
      row.querySelector('button').addEventListener('click', () => {
        // load a specific hand ending into the UI
        gameui.loadHandPostGame(record.fullDisclosure);
        // and show the score breakdown for that hand
        this.show(hand, rules, record.scores, record.adjustments, undefined, record.result);
      });
      tbody.appendChild(row);
    });
    panel.appendChild(table);

    this.modal.addFooter(panel, "回到主選單", resolve);
    panel.scrollTop = 0;
  }

  /**
   * Show the end-of-hand score breakdown.
   */
  show(hand, rules, scores, adjustments, resolve, result) {
    const panel = this.modal.makePanel("scores");
    const faanSystem = rules.scoretype === Ruleset.FAAN_LAAK;
    const taiwan = rules.scoretype === Ruleset.TAIWAN_BASE_TAI;
    const winner = result?.winner?.id ?? scores.findIndex(score => score.winner);
    const heading = document.createElement("h3");
    heading.className = "hand-score-label";
    heading.textContent = `第 ${hand} 局計分`;
    panel.append(heading);
    if (result) {
      panel.classList.add("has-hand-result");
      panel.append(renderHandResult(result, taiwan ? scores[winner]?.patterns : undefined));
    }

    const { kind, seat: sourceSeat } = result?.source ?? {};
    const winningAction = kind === "self-draw" ? "自摸" : kind === "rob-kong" ? "搶槓胡" : "胡牌";
    const sourceAction = kind === "discard" ? "放槍" : kind === "rob-kong" ? "被搶槓" : "";
    const table = document.createElement("table");
    const rows = [
      ["本局結果", scores.map((_, id) => id === winner ? winningAction : id === sourceSeat ? sourceAction : "")],
      [taiwan || faanSystem ? "台數" : "底分", scores.map(score => taiwan ? score.tai : score.score)],
      ...(!taiwan && !faanSystem ? [["翻數", scores.map(score => score.doubles)]] : []),
      ["合計", scores.map(score => score.total)],
      ["本局輸贏", adjustments.map(value => Number.isFinite(value) && value > 0 ? `+${value}` : value)],
    ];
    const header = table.createTHead().insertRow();
    for (const label of ["項目", ...scores.map((_, id) => playerName(id))]) {
      const cell = document.createElement("th");
      cell.scope = "col";
      cell.textContent = label;
      header.append(cell);
    }
    const body = table.createTBody();
    for (const [label, values] of rows) {
      const row = body.insertRow();
      const cell = document.createElement("th");
      cell.scope = "row";
      cell.textContent = label;
      row.append(cell);
      values.forEach(value => { row.insertCell().textContent = value ?? "—"; });
    }
    const details = body.insertRow();
    details.className = "details";
    details.insertCell();
    scores.forEach((score, id) => {
      const cell = details.insertCell();
      if (faanSystem && id !== winner) return;
      const button = document.createElement("button");
      button.type = "button";
      button.className = "score-details-button";
      button.textContent = "明細";
      button.setAttribute("aria-label", `${playerName(id)}計分明細`);
      button.addEventListener("click", () => this.showScoreDetails(id, score.log, faanSystem));
      cell.append(button);
    });
    panel.appendChild(table);

    this.addTablePeek(panel);
    if (resolve) this.modal.addFooter(panel, "打下一局", resolve, true);
    else this.modal.addFooter(panel, "確定");
  }

  addTablePeek(panel) {
    const modal = this.modal;
    const inspect = document.createElement("button");
    inspect.type = "button";
    inspect.className = "action-button score-table-peek";
    inspect.textContent = "查看牌桌";
    panel.append(inspect);

    inspect.addEventListener("click", () => {
      if (!modal.isPanelActive(panel)) return;
      const back = document.createElement("button");
      back.type = "button";
      back.className = "action-button score-table-return";
      back.textContent = "返回計分";
      back.addEventListener("click", () => {
        if (modal.panels.at(-1) !== panel) return;
        back.remove();
        modal.reveal();
        inspect.focus();
      });
      modal.hide();
      modal.gameBoard.append(back);
      back.focus();
    });
  }

  /**
   * Show a detailed score log for a particular player.
   */
  showScoreDetails(pid, log, faanSystem) {
    let panel = this.modal.makePanel(`score-breakdown`);
    panel.innerHTML = `<h3>${playerName(pid)}的計分明細</h3>`;

    let table = document.createElement('table');
    let data = [
      `<tr><th>分數</th><th>項目</th></tr>`,
      ...log.map(line => {
        let mark = ` for `;
        if (line.indexOf(mark) > -1) {
          let parts = line.split(mark);
          let pts = parts[0].replace(/doubles?/, `dbl`).replace(/faan/, '');
          return `<tr><td>${pts}</td><td>${parts[1]}</td></tr>`;
        } else {
          if (faanSystem) return ``;
          return `<tr><td colspan="2">${line}</td></tr>`;
        }
      })
    ];
    table.innerHTML = data.join(`\n`);
    panel.appendChild(table);

    this.modal.addFooter(panel, "返回計分");
  }
}

export { ScoreModal };
