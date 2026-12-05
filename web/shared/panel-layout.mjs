const laneNames = ['main', 'middle', 'side'];
const laneLabels = { main: '左欄', middle: '中欄', side: '右欄' };
const windowsDashboard = 'windows-dashboard';
const boardDisplay = 'board-display';
const boardPanelsBeforeWaits = ['board', 'advice', 'analysis', 'candidates', 'events'];
const panelsBySurface = {
  [windowsDashboard]: ['board', 'advice', 'events'],
  [boardDisplay]: [...boardPanelsBeforeWaits, 'waits'],
};
const panelArrows = ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'];
const panelEditAttributes = ['tabindex', 'draggable', 'role', 'aria-label', 'aria-keyshortcuts'];

function hasPanelsInLanes(value, names, panelNames) {
  if (!value || typeof value !== 'object' || Object.keys(value).length !== names.length ||
      !names.every(name => Object.hasOwn(value, name) && Array.isArray(value[name]))) return false;
  const all = names.flatMap(name => [...value[name]]);
  return all.length === panelNames.length && panelNames.every(name => all.includes(name));
}

export function validPanelLayout(value, surface = windowsDashboard) {
  return Object.hasOwn(panelsBySurface, surface) && hasPanelsInLanes(value, laneNames, panelsBySurface[surface]);
}

const copy = layout => ({ main: [...layout.main], middle: [...layout.middle], side: [...layout.side] });

function normalizeDashboardLayout(value) {
  if (validPanelLayout(value)) return copy(value);
  if (!hasPanelsInLanes(value, ['main', 'side'], panelsBySurface[windowsDashboard])) return null;
  const { main, side } = value;
  if (main.length === 1 && main[0] === 'board' && side[0] === 'advice' && side[1] === 'events') {
    return { main: ['board'], middle: ['advice'], side: ['events'] };
  }
  return { main: [...main], middle: [], side: [...side] };
}

export function normalizePanelLayout(value, surface = windowsDashboard) {
  if (surface === windowsDashboard) return normalizeDashboardLayout(value);
  if (surface !== boardDisplay) return null;
  if (validPanelLayout(value, surface)) return copy(value);
  const hadFivePanels = hasPanelsInLanes(value, laneNames, boardPanelsBeforeWaits);
  const previous = hadFivePanels ? value : normalizeDashboardLayout(value);
  if (previous === null) return null;
  const splitPanels = hadFivePanels
    ? { board: ['board', 'waits'] }
    : { board: ['board', 'waits'], advice: ['advice', 'analysis'], events: ['candidates', 'events'] };
  return Object.fromEntries(laneNames.map(lane => [lane, previous[lane].flatMap(id => splitPanels[id] ?? id)]));
}

export function mountPanelLayout({ grid, toolbar, storageKey, storage, initialLayout, onSave }) {
  const document = grid.ownerDocument;
  const lanes = Object.fromEntries(laneNames.map(name => [name, grid.querySelector(`:scope > [data-layout-lane="${name}"]`)]));
  const defaults = {};
  const panels = new Map();
  for (const name of laneNames) {
    defaults[name] = [...lanes[name].querySelectorAll(':scope > [data-layout-panel]')].map(panel => {
      const id = panel.dataset.layoutPanel;
      panels.set(id, panel);
      return id;
    });
  }
  const surface = Object.keys(panelsBySurface).find(name => validPanelLayout(defaults, name));
  if (surface === undefined) throw new Error('Each layout panel must appear exactly once');

  const button = (action, label) => {
    const element = document.createElement('button');
    element.type = 'button';
    element.className = 'layout-button';
    element.dataset.layoutAction = action;
    element.textContent = label;
    return element;
  };
  const edit = button('edit', '自訂布局');
  const reset = button('reset', '恢復預設');
  const cancel = button('cancel', '取消');
  const apply = button('apply', '套用');
  const actions = document.createElement('div');
  actions.className = 'layout-edit-actions';
  if (grid.id) edit.setAttribute('aria-controls', grid.id);
  const status = document.createElement('p');
  status.className = 'layout-message';
  status.setAttribute('role', 'status');
  function announce(message, { error = false } = {}) {
    status.toggleAttribute('data-layout-error', error);
    status.textContent = message;
  }
  actions.append(reset, cancel, apply);
  toolbar.classList.add('layout-toolbar');
  toolbar.append(edit, actions, status);

  const dropZones = Object.fromEntries(laneNames.map(name => {
    const zone = document.createElement('div');
    zone.className = 'layout-drop';
    zone.textContent = '拖到這裡';
    zone.setAttribute('aria-hidden', 'true');
    lanes[name].append(zone);
    return [name, zone];
  }));

  let saved = normalizePanelLayout(initialLayout, surface);
  if (!onSave && !saved) {
    try {
      const value = JSON.parse((storage ?? document.defaultView.localStorage).getItem(storageKey));
      saved = normalizePanelLayout(value, surface);
    } catch { /* Missing or blocked storage uses the default layout. */ }
  }
  saved ??= copy(defaults);
  let draft;
  let pending = false;
  let dragged;
  let dropMark;
  const panelStates = new Map();

  function updatePanelEditing(panel, editing) {
    const previous = panelStates.get(panel);
    if (editing) {
      if (!previous) {
        const attributes = panelEditAttributes.map(name => [name, panel.getAttribute(name)]);
        // Live content stays visible but its controls do not receive clicks or keyboard focus during rearrangement.
        const content = [...panel.children].filter(child => !child.hasAttribute('inert'));
        for (const child of content) child.setAttribute('inert', '');
        panelStates.set(panel, { attributes, content });
        panel.tabIndex = 0;
        panel.setAttribute('role', 'group');
        panel.setAttribute('aria-label', panel.dataset.layoutTitle);
        panel.setAttribute('aria-keyshortcuts', panelArrows.join(' '));
      }
      panel.draggable = !pending;
    } else if (previous) {
      for (const [name, value] of previous.attributes) {
        if (value === null) panel.removeAttribute(name);
        else panel.setAttribute(name, value);
      }
      for (const child of previous.content) child.removeAttribute('inert');
      panelStates.delete(panel);
    }
  }

  function render() {
    const display = draft ?? saved;
    const editing = !!draft;
    grid.toggleAttribute('data-layout-editing', editing);
    grid.dataset.layoutBoardLane = laneNames.find(name => display[name].includes('board'));
    edit.hidden = editing;
    edit.setAttribute('aria-expanded', String(editing));
    actions.hidden = !editing;
    for (const element of [reset, cancel, apply]) element.disabled = pending;
    apply.textContent = pending ? '儲存中…' : '套用';
    toolbar.setAttribute('aria-busy', String(pending));

    const focused = document.activeElement;
    for (const name of laneNames) {
      const lane = lanes[name];
      lane.toggleAttribute('data-layout-empty', !display[name].length);
      dropZones[name].hidden = !editing;
      let before = lane.firstElementChild;
      for (const id of display[name]) {
        const panel = panels.get(id);
        if (panel !== before) {
          if (typeof lane.moveBefore === 'function') lane.moveBefore(panel, before);
          else lane.insertBefore(panel, before);
        }
        before = panel.nextElementSibling;
        updatePanelEditing(panel, editing && !panel.hasAttribute('data-layout-fixed'));
      }
    }
    if (focused !== document.activeElement && grid.contains(focused) && !focused.disabled) {
      focused.focus({ preventScroll: true });
    }
  }

  function panelLane(id) {
    return laneNames.find(name => draft[name].includes(id));
  }

  function place(id, lane, beforeId) {
    if (id === beforeId) return;
    const previous = draft[panelLane(id)];
    previous.splice(previous.indexOf(id), 1);
    const next = draft[lane];
    next.splice(beforeId ? next.indexOf(beforeId) : next.length, 0, id);
    announce(`${panels.get(id).dataset.layoutTitle}已移到${laneLabels[lane]}第 ${next.indexOf(id) + 1} 個`);
    render();
  }

  function finish() {
    draft = null;
    clearDrag();
    render();
    edit.focus();
  }

  edit.addEventListener('click', () => {
    draft = copy(saved);
    announce('直接拖曳虛線框內的元件，或聚焦後按方向鍵。');
    render();
    apply.focus();
  });
  cancel.addEventListener('click', () => {
    announce('已取消布局調整。');
    finish();
  });
  reset.addEventListener('click', () => {
    draft = copy(defaults);
    announce('已恢復預設布局，套用後會儲存。');
    render();
  });
  apply.addEventListener('click', async () => {
    if (!draft || pending) return;
    announce('');
    if (onSave) {
      pending = true;
      clearDrag();
      render();
      try {
        await onSave(copy(draft));
      } catch {
        pending = false;
        announce('無法儲存布局，請再試一次。', { error: true });
        render();
        apply.focus();
        return;
      }
      pending = false;
    } else {
      try {
        (storage ?? document.defaultView.localStorage).setItem(storageKey, JSON.stringify(draft));
      } catch {
        saved = copy(draft);
        announce('已套用本次布局，瀏覽器無法保存。', { error: true });
        return finish();
      }
    }
    saved = copy(draft);
    announce('已儲存布局。');
    finish();
  });

  grid.addEventListener('keydown', event => {
    if (!draft || pending || event.altKey || event.ctrlKey || event.metaKey || !panelArrows.includes(event.key)) return;
    const panel = event.target;
    const id = panel.dataset?.layoutPanel;
    if (panels.get(id) !== panel) return;
    event.preventDefault();
    const lane = panelLane(id);
    const list = draft[lane];
    const index = list.indexOf(id);
    if (event.key === 'ArrowUp' && index > 0) place(id, lane, list[index - 1]);
    if (event.key === 'ArrowDown' && index < list.length - 1) place(id, lane, list[index + 2]);
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      const target = laneNames[laneNames.indexOf(lane) + (event.key === 'ArrowLeft' ? -1 : 1)];
      if (target) place(id, target);
    }
  });

  function clearDrag() {
    grid.removeAttribute('data-layout-dragging');
    dropMark?.removeAttribute('data-layout-target');
    dropMark = null;
    dragged = null;
  }

  function destination(event) {
    const lane = event.target.closest('[data-layout-lane]');
    if (lane?.parentElement !== grid) return null;
    const name = lane.dataset.layoutLane;
    const panel = event.target.closest('[data-layout-panel]');
    if (panel?.parentElement !== lane) return { name, mark: dropZones[name], edge: 'append' };
    const rect = panel.getBoundingClientRect();
    const after = event.clientY > (rect.top + rect.bottom) / 2;
    const index = draft[name].indexOf(panel.dataset.layoutPanel);
    return { name, beforeId: draft[name][index + Number(after)], mark: panel, edge: after ? 'after' : 'before' };
  }

  grid.addEventListener('dragstart', event => {
    if (!draft || pending) return;
    const panel = event.target.closest('[data-layout-panel]');
    const id = panel?.dataset.layoutPanel;
    if (panels.get(id) !== panel || !panel?.draggable || !event.dataTransfer) return;
    dragged = id;
    event.dataTransfer.setData('text/plain', dragged);
    event.dataTransfer.effectAllowed = 'move';
    grid.setAttribute('data-layout-dragging', '');
  });
  grid.addEventListener('dragover', event => {
    if (!dragged) return;
    dropMark?.removeAttribute('data-layout-target');
    const target = destination(event);
    if (!target) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    dropMark = target.mark;
    dropMark.dataset.layoutTarget = target.edge;
  });
  grid.addEventListener('drop', event => {
    if (!dragged) return;
    const target = destination(event);
    if (target) {
      event.preventDefault();
      place(dragged, target.name, target.beforeId);
    }
    clearDrag();
  });
  grid.addEventListener('dragend', clearDrag);
  render();
}
