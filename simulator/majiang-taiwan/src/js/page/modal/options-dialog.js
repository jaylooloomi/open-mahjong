import { VK_UP, VK_DOWN, VK_START, VK_END, VK_SIGNAL } from "../virtual-keys.js";

class OptionsDialog {
  constructor(modal) {
      this.modal = modal;
  }

  /**
   * This modal offers a label and a set of button choices
   * to pick from. Buttons can be navigated with the
   * cursor keys for one handed play.
   */
  show(label, options, resolve, cancel, { gameplay = false, focusPrompt = false, autoSelectAfter = null,
    mayAutoSelect = () => true } = {}) {
    let panel = this.modal.makePanel(gameplay ? "gameplay-choice" : "choice-panel");
    if (options.fixed) panel.fixed = true;
    const title = document.createElement("h1");
    title.textContent = label;
    if (gameplay) {
      panel.classList.add("claim-options");
      panel.setAttribute("role", "group");
      panel.setAttribute("aria-label", label);
      title.classList.add("claim-options-heading");
    }
    panel.appendChild(title);

    let bid = 0;
    let btns = [];
    const listeners = [];
    const close = () => this.modal.close(listeners);

    options.filter(v=>v).forEach(data => {
      if (Object.keys(data).length===0) {
        return panel.appendChild(document.createElement('br'));
      }

      if (data.heading) {
        let heading = document.createElement('h1');
        heading.textContent = data.heading;
        return panel.appendChild(heading);
      }

      if (data.description) {
        let description = document.createElement('p');
        if (data.align) description.classList.add(data.align);
        description.textContent = data.description;
        return panel.appendChild(description);
      }

      let btn = document.createElement("button");
      btn.textContent = data.label;
      btn.type = "button";
      btn.classList.add("action-button");

      btn.addEventListener("click", e => {
        e.stopPropagation();
        if (!this.modal.isPanelActive(panel)) return;
        if (!data.back) close();
        resolve(data.value);
      });

      btn.addEventListener("keydown", e => {
        e.stopPropagation();
        let code = e.keyCode;
        if (!this.modal.isPanelActive(panel) || (e.repeat && VK_SIGNAL[code])) {
          e.preventDefault();
          return;
        }
        let willBeHandled = (VK_UP[code] || VK_DOWN[code] || VK_START[code] || VK_END[code]);
        if (!willBeHandled) return;
        e.preventDefault();
        if (VK_UP[code]) bid = (bid===0) ? btns.length - 1 : bid - 1;
        if (VK_DOWN[code]) bid = (bid===btns.length - 1) ? 0 : bid + 1;
        if (VK_START[code]) bid = 0;
        if (VK_END[code]) bid = btns.length - 1;
        btns[bid].focus();
      });

      panel.appendChild(btn);
    });

    if (cancel && !gameplay) {
      let handleKey = evt => {
        if (evt.keyCode === 27 && this.modal.isPanelActive(panel)) {
          evt.preventDefault();
          close();
          cancel();
        }
      }
      this.modal.gameBoard.addEventListener('keydown', handleKey);
      listeners.push({ object: this.modal.gameBoard, eventName: "keydown", handler: handleKey });
    }

    btns = panel.querySelectorAll(`button`);
    if (Number.isFinite(autoSelectAfter) && autoSelectAfter > 0 && btns.length === 1) {
      setTimeout(() => {
        if (mayAutoSelect() && this.modal.isPanelActive(panel)) btns[0].click();
      }, autoSelectAfter);
    }
    if (focusPrompt) {
      panel.tabIndex = -1;
      panel.addEventListener("keydown", e => {
        if (e.target !== panel || !VK_SIGNAL[e.keyCode] || !this.modal.isPanelActive(panel)) return;
        e.preventDefault();
        if (!e.repeat) btns[0].click();
      });
    }
    panel.gainFocus = () => {
      if (this.modal.isPanelActive(panel)) (focusPrompt ? panel : btns[bid])?.focus();
    };
    document.addEventListener('focus', panel.gainFocus);
    listeners.push({ object: document, eventName: "focus", handler: panel.gainFocus });
    panel.addEventListener('click', panel.gainFocus);
    panel.addEventListener('touchstart', panel.gainFocus, {passive: true});
    panel.gainFocus();
  }
}

export { OptionsDialog };
