import { config, CLAIM } from "../../../../config.js";
import { unhash } from "../../algorithm/hash-printing.js";
import { chowTypes, exposedKongReason } from "../discard-rules.js";
import { modal } from "../../../page/modal/modal.js";
import { ClientUIMaster } from "./client-ui-master.js";
import { lock_vk_signal, vk_signal_lock, VK_LEFT, VK_RIGHT, VK_UP, VK_DOWN, VK_START, VK_END, VK_SIGNAL } from "../../../page/virtual-keys.js";

const suitedTileNames = ["條", "萬", "筒"];
const chowDisplayOrder = [...chowTypes].reverse();

function kongOptionLabel({ face, concealed }) {
  return `${concealed ? '暗槓' : '補槓'} ${tileFaceName(face)}`;
}

function tileFaceName(face) {
  return face < 27 ? `${face % 9 + 1}${suitedTileNames[Math.floor(face / 9)]}` : '東南西北發中白'[face - 27];
}

function readyTileIcon(face) {
  const tile = document.createElement('span');
  tile.className = 'ready-wait-face';
  tile.setAttribute('tile', String(face));
  return tile;
}

function chowOption(face, type) {
  const discardedIndex = chowTypes.indexOf(type);
  const firstRank = face % 9 + 1 - discardedIndex;
  const suit = suitedTileNames[Math.floor(face / 9)];
  const tiles = Array.from({ length: 3 }, (_, index) => {
    const name = `${firstRank + index}${suit}`;
    return index === discardedIndex ? `「${name}」` : name;
  });
  return { label: tiles.join(""), value: type, sequence: { firstRank, suit, discardedIndex } };
}

/**
 * This is a graphical interface that players can use
 * to visualise their game knowledge, and allow external
 * interaction (human overrides for bots, or just plain
 * human input for... well, humans)
 */
class ClientUI extends ClientUIMaster {
  constructor(player, tracker) {
    super(player, tracker);
    this.listeners = [];
    this.longPressTimeout = false;
    this.readyButton = this.gameBoard.querySelector('.ready-button');
    this.kongButton = this.gameBoard.querySelector('.own-kong-button');
    this.readyDiscardButton = this.gameBoard.querySelector('.ready-discard-button');
    this.readyStatus = this.gameBoard.querySelector('.ready-status');
    this.readyWaits = document.querySelector('.ready-waits');
    this.readyWaitsLabel = this.readyWaits?.querySelector('.ready-waits-label');
    this.readyWaitsTiles = this.readyWaits?.querySelector('.ready-waits-tiles');
  }

  reset(...args) {
    super.reset(...args);
    if (!this.readyButton) return;
    this.clearDiscardInteraction();
  }

  activate(id) {
    if (id !== this.player.id && (this.discardTiles?.length || this.readyDiscardButton?.hidden === false)) this.clearDiscardInteraction();
    return super.activate(id);
  }

  endOfHand(...args) {
    if (this.discardTiles?.length || this.readyDiscardButton?.hidden === false) this.clearDiscardInteraction();
    this.renderReadyWaits();
    return super.endOfHand(...args);
  }

  append(tile) {
    super.append(tile);
    this.refreshDeclaredReadyWaits();
  }

  playerDiscarded(...args) {
    super.playerDiscarded(...args);
    this.refreshDeclaredReadyWaits();
  }

  see(...args) {
    super.see(...args);
    this.refreshDeclaredReadyWaits();
  }

  listen(target, event, handler) {
    this.listeners.push({ target, event, handler });
    let opts = {};
    if (event.indexOf('touch') !== -1) opts.passive = true;
    target.addEventListener(event, handler, opts);
  }

  removeListeners(target, event) {
    let removals = this.listeners.filter(data => (data.target === target && data.event === event));
    removals.forEach(data => {
      let opts = {};
      if (data.event.indexOf('touch') !== -1) opts.passive = true;
      data.target.removeEventListener(data.event, data.handler, opts);
    });
    this.listeners = this.listeners.filter(data => (data.target !== target || data.event !== event));
    // return a "restore()" function that turns listening back on.
    return () => removals.forEach(data => this.listen(data.target, data.event, data.handler));
  }

  removeAllListeners() {
    let removals = this.listeners;
    removals.forEach(data => {
      let opts = {};
      if (data.event.indexOf('touch') !== -1) opts.passive = true;
      data.target.removeEventListener(data.event, data.handler, opts);
    });
    this.listeners = [];
    return () => removals.forEach(data => this.listen(data.target, data.event, data.handler));
  }

  /**
   * Called by `determineDiscard` in human.js, this function
   * lets the user pick a tile to discard through the GUI.
   */
  listenForDiscard(resolve, suggestions, lastClaim, { skipWinPrompt = false, skipKongPrompt = false, readyDiscards, selectingReady = false } = {}) {
    const initialTile = selectingReady ? this.currentTile : this.player.latest;
    this.clearDiscardInteraction();
    const hand = [...this.getAvailableTiles()];
    if (!hand.length || lastClaim?.claimtype === CLAIM.WIN) return resolve(undefined);
    readyDiscards ??= this.player.readyDiscardsFor();
    if (!skipWinPrompt && this.player.canWinOnOwnTurn()) {
      return this.askForWinConfirmation(resolve,
        () => this.listenForDiscard(resolve, suggestions, lastClaim, { skipWinPrompt: true, readyDiscards }));
    }
    const kongOptions = skipKongPrompt || selectingReady ? [] : this.player.ownKongOptions();
    if (kongOptions.length) {
      const panel = this.ownKongPanel = this.makeClaimPanel();
      const pass = { label: '過', select: () => {
        this.gameBoard.focus();
        this.listenForDiscard(resolve, suggestions, lastClaim, { skipWinPrompt: true, skipKongPrompt: true, readyDiscards });
      } };
      const showGroups = () => this.renderClaimButtons(panel, '可選叫牌動作', [
        ...['吃', '碰'].map(label => ({ label, disabled: true })),
        { label: '槓', select: () => {
          const buttons = this.renderClaimButtons(panel, '選擇要槓的牌', [
            ...kongOptions.map(option => ({ label: kongOptionLabel(option),
              select: () => {
                const tile = option.tiles.find(candidate => hand.includes(candidate) && this.player.canDiscardTile(candidate));
                if (!tile) return;
                this.discardTiles = [tile];
                this.discardForKong(option, suggestions, resolve, tile);
              } })),
            { label: '返回', select: () => showGroups()[2].focus() },
            pass,
          ], true);
          buttons[0].focus();
        } },
        { label: '胡', disabled: true },
        pass,
      ]);
      showGroups();
      return;
    }

    this.selectingReady = selectingReady;
    const legal = hand.filter(tile => this.player.canDiscardTile(tile));
    const readyTiles = legal.filter(tile => readyDiscards.has(tile.getTileFace()));
    const tiles = this.discardTiles = this.player.declaredReady ? legal.filter(tile => tile === this.player.latest)
      : selectingReady ? readyTiles : legal;
    if (!tiles.length) return;
    this.readyPreviewOffers = this.player.declaredReady ? null : readyDiscards;
    this.markCurrentTile(Math.max(0, tiles.indexOf(initialTile)));
    if (!this.player.declaredReady && !selectingReady) this.highlightBotSuggestions(suggestions);
    tiles.forEach(tile => {
      tile.mark('selectable');
      if (selectingReady) tile.mark('ready-discard');
    });
    this.renderReadyBadges(tiles, readyDiscards, selectingReady);
    this.showRoundStatus();

    if (!this.player.declaredReady && readyTiles.length) {
      this.readyButton.hidden = false;
      this.readyButton.textContent = selectingReady ? '取消聽牌' : '聽牌';
      this.readyButton.setAttribute('aria-pressed', String(selectingReady));
      this.listen(this.readyButton, 'click', () => {
        if (!modal.isHidden()) return;
        this.gameBoard.focus();
        this.listenForDiscard(resolve, suggestions, lastClaim, { skipWinPrompt: true, skipKongPrompt, readyDiscards, selectingReady: !selectingReady });
      });
    }

    // Add keyboard and mouse event listening for navigating
    // the selectable tiles and picking a discard.
    this.listen(document, "keydown", evt => this.listenForDiscardFromKeys(evt, tiles, suggestions, resolve));
    this.listenForDiscardFromMouse(tiles, suggestions, resolve);
  }

  /**
   * Mouse/touch interaction for discard selection.
   */
  listenForDiscardFromMouse(tiles, suggestions, resolve) {
    this.listen(this.el, "mouseover", ({ target }) => {
      if (!this.discardTiles.includes(target.closest?.('game-tile'))) this.clearOrdinaryReadyPreview();
    });
    this.listen(this.el, "mouseleave", () => this.clearOrdinaryReadyPreview());
    this.listen(this.el, "focusout", ({ relatedTarget }) => {
      if (!relatedTarget || !this.el.contains(relatedTarget)) this.clearOrdinaryReadyPreview();
    });
    tiles.forEach(tile => this.addMouseEventsToTile(tile, suggestions, resolve));
  }

  /**
   * Add both mouse and touch event handling to all
   * (discardable) tiles in the player's tilebank.
   */
  addMouseEventsToTile(tile, suggestions, resolve) {
    tile.setAttribute('tabindex', '-1');
    this.listen(tile, "mouseover", () => this.highlightTile(tile, true));
    this.listen(tile, "focus", () => this.highlightTile(tile, true));
    this.listen(tile, "click", ({ currentTarget, pointerType }) => {
      const touch = pointerType ? pointerType === "touch" : this.readyTouchStarted === currentTarget;
      this.readyTouchStarted = undefined;
      if (!modal.isHidden() || !this.highlightTile(currentTarget)) return;
      if (this.selectingReady && touch && this.readyTouchTile !== currentTarget) {
        this.readyTouchTile = currentTarget;
        this.showRoundStatus();
        return;
      }
      this.discardCurrentHighlightedTile(suggestions, resolve);
    });
    this.listen(tile, "mousedown", evt => this.initiateLongPress(evt, suggestions, resolve));
    this.listen(tile, "touchstart", evt => {
      if (!this.selectingReady) return this.initiateLongPress(evt, suggestions, resolve);
      this.readyTouchStarted = tile;
      this.highlightTile(tile);
    });
    this.listen(tile, "touchcancel", () => { this.readyTouchStarted = undefined; });
  }

  /**
   * Keyboard interaction for discard selection.
   */
  listenForDiscardFromKeys(evt, tiles, suggestions, resolve) {
    if (!modal.isHidden() || evt.target.closest?.('button, input, select, textarea, .claim-options')) return;
    let code = evt.keyCode;
    let willBeHandled = [VK_LEFT, VK_RIGHT, VK_UP, VK_DOWN, VK_SIGNAL, VK_START, VK_END].some(supported => supported[code]);
    if (!willBeHandled) return;
    if (evt.repeat && (VK_SIGNAL[code] || VK_UP[code] || VK_DOWN[code])) return;

    evt.preventDefault();

    // Handling for moving the highlight from one tile to another.
    let tlen = tiles.length;
    let currentTile = this.currentTile;
    let curid = this.curid;
    if (VK_LEFT[code]) curid = (currentTile === false) ? tlen - 1 : (curid === 0) ? tlen - 1 : curid - 1;
    if (VK_RIGHT[code]) curid = (currentTile === false) ? 0 : (curid === tlen - 1) ? 0 : curid + 1;
    if (VK_START[code]) curid = 0;
    if (VK_END[code]) curid = tlen - 1;
    currentTile = this.markCurrentTile(curid, true);
    if (!currentTile) return;

    // "up"/"signal" is the discard action.
    if (VK_UP[code] || VK_SIGNAL[code]) {
      if (!vk_signal_lock) {
        lock_vk_signal();
        this.currentTile.unmark('highlight');
        this.discardCurrentHighlightedTile(suggestions, resolve);
      }
    }

    // "down" is used to declared self-drawn kongs and self-drawn wins.
    if (VK_DOWN[code]) this.spawnDeclarationModal(suggestions, resolve);
  }

  /**
   * Highlight a particular tile
   */
  highlightTile(tile, showReadyPreview) {
    return this.markCurrentTile(this.discardTiles.indexOf(tile), showReadyPreview);
  }

  /**
   * Highlight a particular tile
   */
  markCurrentTile(curid, showReadyPreview = this.selectingReady) {
    const tile = this.discardTiles[curid];
    if (!tile) return;
    if (tile !== this.currentTile && this.readyTouchTile) {
      this.readyTouchTile = undefined;
      this.showRoundStatus();
    }
    this.curid = curid;
    this.currentTile = tile;
    this.discardTiles.forEach(tile => tile.unmark('highlight'));
    this.currentTile.mark('highlight');
    if (showReadyPreview && this.readyPreviewOffers) {
      const face = tile.getTileFace();
      this.renderReadyWaits('preview', this.readyPreviewOffers.get(face), face);
    }
    return this.currentTile;
  };


  /**
   * Initiate a longpress timeout. This will get cancelled by
   * the discard action, as well as by touch-up events.
   */
  initiateLongPress(evt, suggestions, resolve) {
    if (this.selectingReady || !modal.isHidden()) return;
    let releaseEvents = ['mouseup', 'dragend', 'touchend'];
    if (evt.type === 'mousedown' && evt.which !== 1) return;
    const tile = evt.currentTarget;
    if (!this.highlightTile(tile)) return;
    if (!this.longPressTimeout) {
      this.longPressTimeout = setTimeout(() => {
        console.log('removing document mouseup/touchend');
        releaseEvents.forEach(event => this.removeListeners(document, event));
        this.cancelLongPress();
        let restoreClickHandling = this.removeListeners(tile, "click");
        this.spawnDeclarationModal(suggestions, resolve, restoreClickHandling);
      }, 1000);
    }
    let cancelPress = evt => this.cancelLongPress(evt)
    releaseEvents.forEach(event => this.listen(document, event, cancelPress));
  };

  /**
   * cancel a long-press timeout
   */
  cancelLongPress(evt) {
    if (this.longPressTimeout) {
      this.longPressTimeout = clearTimeout(this.longPressTimeout);
    }
  }

  /**
   * Highlight the tile that the superclass would discard if they were playing.
   */
  highlightBotSuggestions(suggestions) {
    if (config.SHOW_BOT_SUGGESTION && suggestions) {
      suggestions.forEach(suggestion => {
        if (!suggestion) return;
        let suggestedTile = this.getSingleTileFromHand(suggestion.getTileFace());
        if (suggestedTile) {
          suggestedTile.mark('suggestion');
          suggestedTile.setTitle('Bot-recommended discard.');
        } else {
          console.log(`The bot got confused and wanted you to throw out something that's not in your hand...!`);
          console.log(suggestion);
        };
      });
    }
  }

  /**
   * The user can win with the tiles they currently have. Do they want to?
   */
  askForWinConfirmation(resolve, resumeDiscard) {
    const selfdraw = !this.player.lastClaim;
    const decline = () => { this.player.passWin(); resumeDiscard(); };
    modal.gameplayChoice(selfdraw ? "是否宣告自摸？" : "是否宣告胡牌？", [
      { label: selfdraw ? '自摸' : '胡', value: 'win' },
      { label: this.player.declaredReady ? '過' : '不，我還能更大...', value: '' },
    ], result => {
      if (result === 'win') {
        this.player.selfdraw = selfdraw;
        resolve(undefined);
      } else decline();
    });
  }

  /**
   * Discard a selected tile from the player's hand
   */
  discardCurrentHighlightedTile(suggestions = [], resolve) {
    const tile = this.currentTile;
    if (!this.discardTiles.includes(tile)) return;
    const declareReady = this.selectingReady;
    this.clearDiscardInteraction(suggestions);
    resolve(tile, declareReady);
  }

  discardForKong(option, suggestions, resolve, tile = option.tiles[0]) {
    if (!this.highlightTile(tile)) return;
    tile.exception = CLAIM.KONG;
    tile.kong = option.tiles;
    this.discardCurrentHighlightedTile(suggestions, resolve);
  }

  showRoundStatus() {
    const status = [];
    this.readyStatus.dataset.declared = String(this.player.declaredReady);
    if (this.player.declaredReady) {
      const earlyReady = this.player.passedLegalWinSinceReady ? null : this.player.earlyReady;
      const label = earlyReady === 'heaven' ? '（天聽）' : earlyReady === 'earth' ? '（地聽）' : '';
      status.push(`已聽牌${label}，非胡牌時自動打出摸牌`);
    } else if (this.selectingReady) {
      status.push(this.readyTouchTile ? '再點一次目前的牌確認聽牌' : '選一張有標記的牌，打出後宣告聽牌');
    }
    if (this.maximumReadyWait !== undefined) status.push(`最多 ${this.maximumReadyWait} 張`);
    if (this.player.passedWin) status.push('過水中，打出非胡牌後解除');
    this.readyStatus.textContent = status.join(' · ');
    this.readyStatus.hidden = !status.length;
    if (this.player.declaredReady) this.refreshDeclaredReadyWaits();
    else if (!this.readyPreviewOffers) this.renderReadyWaits();
  }

  clearOrdinaryReadyPreview() {
    if (!this.selectingReady && !this.player.declaredReady) this.renderReadyWaits();
  }

  refreshDeclaredReadyWaits() {
    if (this.readyWaits && this.player.declaredReady) {
      this.renderReadyWaits('declared', this.player.declaredReadyWaits());
    }
  }

  renderReadyWaits(mode, offer, discardFace) {
    if (!this.readyWaits) return;
    if (!offer?.waits?.length) {
      this.readyWaits.hidden = true;
      delete this.readyWaits.dataset.mode;
      this.readyWaitsTiles.replaceChildren();
      this.readyWaitsSignature = undefined;
      return;
    }

    const signature = JSON.stringify([mode, discardFace, offer.waits]);
    if (signature === this.readyWaitsSignature) return;
    this.readyWaitsSignature = signature;
    this.readyWaits.dataset.mode = mode;
    this.readyWaitsLabel.replaceChildren();
    if (mode === 'preview') {
      const discard = readyTileIcon(discardFace);
      discard.setAttribute('role', 'img');
      discard.setAttribute('aria-label', tileFaceName(discardFace));
      discard.setAttribute('title', tileFaceName(discardFace));
      const wait = document.createElement('span');
      wait.textContent = '聽';
      this.readyWaitsLabel.textContent = '打';
      this.readyWaitsLabel.append(discard, wait);
    } else {
      this.readyWaitsLabel.textContent = '聽';
    }
    const entries = offer.waits.map(({ face, remaining }) => {
      const entry = document.createElement('span');
      entry.className = 'ready-wait-entry';
      const description = `${tileFaceName(face)}，未見 ${remaining} 張`;
      entry.setAttribute('role', 'img');
      entry.setAttribute('aria-label', description);
      entry.setAttribute('title', description);
      const tile = readyTileIcon(face);
      tile.setAttribute('aria-hidden', 'true');
      const label = document.createElement('span');
      label.textContent = `×${remaining}`;
      label.setAttribute('aria-hidden', 'true');
      entry.append(tile, label);
      return entry;
    });
    this.readyWaitsTiles.replaceChildren(...entries);
    this.readyWaits.hidden = false;
  }

  renderReadyBadges(tiles, offers, selectingReady) {
    const choices = tiles.map(tile => ({ tile, offer: offers.get(tile.getTileFace()) }))
      .filter(({ offer }) => offer && (offer.count > 0 || selectingReady && offer.count === 0));
    const maximum = Math.max(0, ...choices.map(({ offer }) => offer.count));
    this.maximumReadyWait = maximum > 0 ? maximum : undefined;
    this.readyBadges = choices.map(({ tile, offer }) => {
      const count = offer.count;
      const badge = document.createElement("span");
      badge.className = "ready-wait-badge";
      badge.textContent = `${count}張`;
      badge.dataset.waitState = count > 0 ? "live" : "exhausted";
      const most = count > 0 && count === maximum;
      if (most) badge.dataset.best = "true";
      const waits = offer.waits.map(({ face, remaining }) => `${tileFaceName(face)} ${remaining} 張`).join("、");
      const status = most ? "，最多" : count === 0 ? "，等牌已全數可見" : "";
      const detail = `打 ${tileFaceName(tile.getTileFace())} 後可聽 ${waits}，${offer.kinds} 種，未見 ${count} 張${status}`;
      badge.setAttribute("role", "img");
      badge.setAttribute("aria-label", detail);
      tile.appendChild(badge);
      return { badge };
    });
  }

  clearReadyBadges() {
    for (const { badge } of this.readyBadges ?? []) badge.remove();
    this.readyBadges = [];
    this.maximumReadyWait = undefined;
  }

  confirmReadyDiscard(resolve) {
    const button = this.readyDiscardButton;
    button.hidden = false;
    this.listen(button, 'click', () => {
      this.clearDiscardInteraction();
      resolve();
    });
    button.focus();
  }

  clearDiscardInteraction(suggestions = []) {
    this.ownKongPanel?.remove();
    this.ownKongPanel = null;
    this.clearReadyBadges();
    this.cancelLongPress();
    suggestions.forEach(suggestion => {
      if (suggestion) {
        suggestion.unmark('suggestion');
        suggestion.setTitle('');
      }
    })
    this.getAvailableTiles().forEach(tile => tile.unmark('selectable', 'highlight', 'suggestion', 'ready-discard'));
    this.discardTiles?.forEach(tile => tile.removeAttribute('tabindex'));
    this.removeAllListeners();
    this.discardTiles = [];
    this.currentTile = undefined;
    this.selectingReady = false;
    this.readyPreviewOffers = null;
    this.readyTouchStarted = undefined;
    this.readyTouchTile = undefined;
    this.readyButton.hidden = true;
    this.kongButton.hidden = true;
    if (this.readyDiscardButton) this.readyDiscardButton.hidden = true;
    this.readyButton.setAttribute('aria-pressed', 'false');
    this.showRoundStatus();
  }

  /**
   * Called in several places in `listenForDiscard`, this function
   * spawns a modal that allows the user to declaring they can
   * form a kong or that they have won on their own turn.
   */
  spawnDeclarationModal(suggestions, resolve, restore) {
    const currentTile = this.currentTile;
    if (!currentTile || this.selectingReady || !modal.isHidden()) return restore?.();
    const kong = this.player.ownKongOptions().find(option => option.tiles.includes(currentTile));
    const canWin = this.player.canWinOnOwnTurn();
    const selfdraw = !this.player.lastClaim;

    // build the self-declare options for this action
    let options = [
      kong ? { label: kongOptionLabel(kong), value: CLAIM.KONG } : false,
      canWin ? { label: selfdraw ? "自摸" : "胡", value: CLAIM.WIN } : false,
      { label: "取消", value: CLAIM.IGNORE },
    ].filter(v => v);

    if (options.length === 1) return restore?.();
    const heading = canWin && selfdraw ? (kong ? "是否槓牌或自摸？" : "是否宣告自摸？") : "是否槓牌或胡牌？";
    modal.gameplayChoice(heading, options, result => {
      if (result === CLAIM.IGNORE) {
        if (restore) return restore();
      }
      if (result === CLAIM.KONG) {
        return this.discardForKong(kong, suggestions, resolve, currentTile);
      }
      if (result === CLAIM.WIN) {
        this.player.selfdraw = selfdraw;
        this.clearDiscardInteraction(suggestions);
        return resolve(undefined);
      }
    });
  }

  /**
   * Called by `determineClaim` in human.js, this function
   * lets the user decide whether or not to claim the discard
   * in order to form a specific set, or even win.
   */
  listenForClaim(pid, discard, suggestion, resolve, interrupt, legalMelds) {
    const tile = this.discards.lastChild;

    const choices = this.discardClaimOptions(tile, legalMelds);
    if (!legalMelds.has(CLAIM.KONG) && this.getAllTilesInHand(tile.getTileFace()).length === 3) {
      choices[2].reason = exposedKongReason({
        upstream: this.player.mayChow(pid),
        tilesRemaining: this.player.tilesLeft,
        declaredReady: this.player.declaredReady,
      });
    }
    // A human claim keeps the game waiting for an explicit selection.
    interrupt();
    if (!choices.some(choice => choice.options.length > 0)) {
      if (choices[2].reason) this.showClaimFeedback(choices[2].reason);
      return resolve({ claimtype: CLAIM.IGNORE });
    }

    const clearPrompt = () => {
      panel.remove();
      tile.unmark("selectable", "highlight", "suggestion");
      this.gameBoard.focus();
    };
    const panel = this.showDiscardClaimOptions(choices, clearPrompt, resolve);

    if (config.SHOW_CLAIM_SUGGESTION) tile.mark("highlight");
    if (config.SHOW_BOT_SUGGESTION && suggestion?.claimtype) tile.mark("suggestion");
  }

  discardClaimOptions(tile, legalMelds) {
    const face = tile.getTileFace();
    return [
      { label: "吃", options: chowDisplayOrder.filter(type => legalMelds.has(type)).map(type => chowOption(face, type)) },
      { label: "碰", options: legalMelds.has(CLAIM.PUNG) ? [{ label: "碰", value: CLAIM.PUNG }] : [] },
      { label: "槓", options: legalMelds.has(CLAIM.KONG) ? [{ label: "槓", value: CLAIM.KONG }] : [] },
      { label: "胡", options: this.discardWinOptions(tile), win: true },
    ];
  }

  makeClaimPanel() {
    this.claimFeedback?.remove();
    const panel = document.createElement("div");
    panel.className = "claim-options";
    panel.setAttribute("role", "group");
    panel.inert = !modal.isHidden();
    panel.tabIndex = -1;
    this.gameBoard.append(panel);
    return panel;
  }

  renderClaimButtons(panel, label, actions, showLabel = false) {
    panel.setAttribute("aria-label", label);
    const notes = [];
    const buttons = actions.map(({ label, title, reason, sequence, disabled = false, select }, index) => {
      const button = document.createElement("button");
      button.type = "button";
      if (sequence) {
        const { firstRank, suit, discardedIndex } = sequence;
        button.className = "chow-sequence";
        button.setAttribute("aria-label", label);
        for (let rankIndex = 0; rankIndex < 3; rankIndex++) {
          const digit = String(firstRank + rankIndex);
          if (rankIndex === discardedIndex) {
            const incoming = document.createElement("span");
            incoming.className = "chow-sequence-incoming";
            incoming.textContent = digit;
            button.append(incoming);
          } else {
            button.append(document.createTextNode(digit));
          }
        }
        button.append(document.createTextNode(suit));
      } else {
        button.textContent = label;
      }
      if (reason) {
        const note = document.createElement("span");
        note.className = "claim-options-heading";
        note.id = `claim-option-note-${index}`;
        note.textContent = reason;
        notes.push(note);
        button.setAttribute("aria-describedby", note.id);
      }
      if (title || reason) button.title = title || reason;
      button.disabled = disabled;
      button.addEventListener("click", () => {
        if (!disabled && modal.isHidden() && button.parentNode === panel && panel.parentNode === this.gameBoard) select();
      });
      button.addEventListener("keydown", event => {
        if (!modal.isHidden() || (event.repeat && VK_SIGNAL[event.keyCode])) event.preventDefault();
      });
      return button;
    });
    const headings = [];
    if (showLabel) {
      const heading = document.createElement("span");
      heading.className = "claim-options-heading";
      heading.textContent = label;
      headings.push(heading);
    }
    panel.replaceChildren(...headings, ...buttons, ...notes);
    return buttons;
  }

  showDiscardClaimOptions(choices, clearPrompt, resolve) {
    const panel = this.makeClaimPanel();
    const submit = claim => {
      clearPrompt();
      resolve(claim);
    };
    const decline = () => submit({ claimtype: CLAIM.IGNORE });
    const pass = { label: "過", title: "放過這張牌", select: decline };
    const groups = choices.map(({ label, options, reason, win }) => ({
      label,
      reason,
      disabled: options.length === 0,
      select: () => {
        const action = value => submit(win ? { claimtype: CLAIM.WIN, wintype: value } : { claimtype: value });
        if (options.length === 1) return action(options[0].value);
        const buttons = this.renderClaimButtons(panel, win ? "選擇胡牌方式" : "選擇順子", [
          ...options.map(option => ({ ...option, select: () => action(option.value) })),
          { label: "返回", select: showGroups },
          pass,
        ], true);
        buttons[0].focus();
      },
    }));
    const showGroups = () => this.renderClaimButtons(panel, "可選叫牌動作", [...groups, pass]);
    showGroups();
    return panel;
  }

  showClaimFeedback(text) {
    this.claimFeedback?.remove();
    const message = this.claimFeedback = document.createElement("div");
    message.className = "claim-feedback";
    message.setAttribute("role", "status");
    this.gameBoard.append(message);
    message.textContent = text;
    setTimeout(() => message.remove(), 3000);
  }

  showOverriddenClaim(requested, awarded) {
    const label = type => type === CLAIM.WIN ? "胡牌" : type === CLAIM.KONG ? "槓牌"
      : type === CLAIM.PUNG ? "碰牌" : "吃牌";
    this.showClaimFeedback(`另一家${label(awarded)}優先，你的${label(requested)}未採用`);
  }

  /**
   * Do we want to rob a kong to win?
   */
  spawnKongRobDialog(pid, tiles, tilesRemaining, suggestions, resolve) {
    if (pid === this.player.id) return resolve();
    const tile = tiles[0];
    const options = this.discardWinOptions(tile);
    if (options.length === 0) return resolve();
    const panel = this.makeClaimPanel();
    const complete = claim => {
      panel.remove();
      this.gameBoard.focus();
      resolve(claim);
    };
    const decline = () => {
      this.player.passWin();
      complete();
    };
    const pass = { label: "過", title: "放過這張牌", select: decline };
    const win = option => complete({
      from: pid,
      tile: tile.getTileFace(),
      claimtype: CLAIM.WIN,
      wintype: option.value,
    });
    const chooseWin = () => {
      if (options.length === 1) return win(options[0]);
      const buttons = this.renderClaimButtons(panel, "選擇搶槓胡方式", [
        ...options.map(option => ({ ...option, select: () => win(option) })),
        { label: "返回", select: showGroups },
        pass,
      ], true);
      buttons[0].focus();
    };
    const showGroups = () => this.renderClaimButtons(panel, "搶槓胡", [{ label: "胡", select: chooseWin }, pass], true);
    showGroups();
  }

  /**
   * List each winning use of the incoming tile as determined by the hand analysis.
   */
  discardWinOptions(discard) {
    if (this.player.passedWin) return [];
    const face = discard.getTileFace();
    const { lookout } = this.player.tilesNeeded();
    const claims = (lookout[face] ?? []).map(print => unhash(print, face));
    const winTypes = new Set(claims.filter(claim => claim.type === CLAIM.WIN).map(claim => claim.subtype));
    return [
      winTypes.has(CLAIM.PAIR) && { label: "對子", value: CLAIM.PAIR },
      ...chowDisplayOrder.filter(type => winTypes.has(type) && this.canChow(discard, type)).map(type => chowOption(face, type)),
      winTypes.has(CLAIM.PUNG) && { label: "碰", value: CLAIM.PUNG },
    ].filter(Boolean);
  }

}

export { ClientUI };
