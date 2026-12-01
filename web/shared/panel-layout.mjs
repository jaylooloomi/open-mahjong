const laneNames = ['main', 'side'];
const panelNames = ['board', 'advice', 'events'];

export function validPanelLayout(value) {
  if (!value || typeof value !== 'object' || Object.keys(value).length !== laneNames.length ||
      !laneNames.every(name => Object.hasOwn(value, name) && Array.isArray(value[name]))) return false;
  const all = [...value.main, ...value.side];
  return all.length === panelNames.length && panelNames.every(name => all.includes(name));
}

const copy = layout => ({ main: [...layout.main], side: [...layout.side] });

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
  if (!validPanelLayout(defaults)) throw new Error('Each layout panel must appear exactly once');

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
  actions.append(reset, cancel, apply);
  toolbar.classList.add('layout-toolbar');
  toolbar.append(edit, actions, status);

  const tools = new Map();
  for (const [id, panel] of panels) {
    const title = panel.dataset.layoutTitle;
    const row = document.createElement('div');
    row.className = 'layout-panel-tools';
    const grip = document.createElement('span');
    grip.dataset.layoutGrip = '';
    grip.title = '拖曳' + title;
    grip.draggable = true;
    const icon = document.createElement('span');
    icon.className = 'layout-grip-icon';
    icon.setAttribute('aria-hidden', 'true');
    icon.textContent = '⠿';
    grip.append(icon, title);
    const up = button('up', '上移');
    const down = button('down', '下移');
    const lane = button('lane', '換欄');
    up.setAttribute('aria-label', '上移' + title);
    down.setAttribute('aria-label', '下移' + title);
    row.append(grip, up, down, lane);
    panel.prepend(row);
    tools.set(id, { title, row, grip, up, down, lane });
  }

  const dropZones = Object.fromEntries(laneNames.map(name => {
    const zone = document.createElement('div');
    zone.className = 'layout-drop';
    zone.textContent = '拖到這裡';
    zone.setAttribute('aria-hidden', 'true');
    lanes[name].append(zone);
    return [name, zone];
  }));

  let saved = validPanelLayout(initialLayout) ? copy(initialLayout) : copy(defaults);
  if (!onSave && !validPanelLayout(initialLayout)) {
    try {
      const value = JSON.parse((storage ?? document.defaultView.localStorage).getItem(storageKey));
      if (validPanelLayout(value)) saved = value;
    } catch { /* Missing or blocked storage uses the default layout. */ }
  }
  let draft;
  let pending = false;
  let dragged;
  let dropMark;

  function render() {
    const display = draft ?? saved;
    const editing = !!draft;
    grid.toggleAttribute('data-layout-editing', editing);
    grid.dataset.layoutBoardLane = display.main.includes('board') ? 'main' : 'side';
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
      for (const [index, id] of display[name].entries()) {
        const panel = panels.get(id);
        if (panel !== before) {
          if (typeof lane.moveBefore === 'function') lane.moveBefore(panel, before);
          else lane.insertBefore(panel, before);
        }
        before = panel.nextElementSibling;
        const control = tools.get(id);
        control.row.hidden = !editing;
        control.grip.draggable = editing && !pending;
        control.up.disabled = pending || index === 0;
        control.down.disabled = pending || index === display[name].length - 1;
        control.lane.disabled = pending;
        control.lane.setAttribute('aria-label', `移動${control.title}到${name === 'main' ? '右欄' : '左欄'}`);
      }
    }
    if (focused !== document.activeElement && grid.contains(focused) && !focused.disabled) {
      focused.focus({ preventScroll: true });
    }
  }

  function panelLane(id) {
    return draft.main.includes(id) ? 'main' : 'side';
  }

  function place(id, lane, beforeId) {
    if (id === beforeId) return;
    const previous = draft[panelLane(id)];
    previous.splice(previous.indexOf(id), 1);
    const next = draft[lane];
    next.splice(beforeId ? next.indexOf(beforeId) : next.length, 0, id);
    status.textContent = `${tools.get(id).title}已移到${lane === 'main' ? '左欄' : '右欄'}第 ${next.indexOf(id) + 1} 個`;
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
    status.textContent = '拖曳元件或用上移、下移、換欄調整位置。';
    render();
    apply.focus();
  });
  cancel.addEventListener('click', () => {
    status.textContent = '已取消布局調整。';
    finish();
  });
  reset.addEventListener('click', () => {
    draft = copy(defaults);
    status.textContent = '已恢復預設布局，套用後會儲存。';
    render();
  });
  apply.addEventListener('click', async () => {
    if (!draft || pending) return;
    if (onSave) {
      pending = true;
      clearDrag();
      render();
      try {
        await onSave(copy(draft));
      } catch {
        pending = false;
        status.textContent = '無法儲存布局，請再試一次。';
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
        status.textContent = '已套用本次布局，瀏覽器無法保存。';
        return finish();
      }
    }
    saved = copy(draft);
    status.textContent = '已儲存布局。';
    finish();
  });

  grid.addEventListener('click', event => {
    if (!draft || pending) return;
    const control = event.target.closest('.layout-panel-tools > button');
    if (!control || !grid.contains(control)) return;
    const id = control.closest('[data-layout-panel]').dataset.layoutPanel;
    const lane = panelLane(id);
    const list = draft[lane];
    const index = list.indexOf(id);
    const action = control.dataset.layoutAction;
    if (action === 'up' && index > 0) place(id, lane, list[index - 1]);
    if (action === 'down' && index < list.length - 1) place(id, lane, list[index + 2]);
    if (action === 'lane') place(id, lane === 'main' ? 'side' : 'main');
    (control.disabled ? tools.get(id).lane : control).focus({ preventScroll: true });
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
    const grip = event.target.closest('[data-layout-grip]');
    if (!grip || !event.dataTransfer) return;
    dragged = grip.closest('[data-layout-panel]').dataset.layoutPanel;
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
