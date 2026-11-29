(() => {
  const { events, categories, anchors } = JSON.parse(document.querySelector('#flow-data').textContent);
  const video = document.querySelector('#review-video');
  const play = document.querySelector('#play');
  const mute = document.querySelector('#mute');
  const clock = document.querySelector('#clock');
  const timeline = document.querySelector('#timeline');
  const marks = document.querySelector('#timeline-marks');
  const quickAnchors = document.querySelector('#quick-anchors');
  const list = document.querySelector('#event-list');
  const filter = document.querySelector('#event-filter');
  const follow = document.querySelector('#follow');
  const total = document.querySelector('#event-total');
  const detail = document.querySelector('#event-detail');
  const heading = detail.querySelector('h2');
  const mediaError = document.querySelector('#media-error');
  const frameToleranceMs = 0.1;
  const seekInsideFrameMs = 0.01;
  let group = [];
  let shown = null;
  let exactChoice = null;
  let pendingSeek = null;
  let frameCallback = null;

  function element(tag, text, className) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function time(ms) {
    const value = Math.max(0, Math.round(ms));
    const min = String(Math.floor(value / 60000)).padStart(2, '0');
    const sec = String(Math.floor(value / 1000) % 60).padStart(2, '0');
    return min + ':' + sec + '.' + String(value % 1000).padStart(3, '0');
  }

  function lastEventAt(ms) {
    let low = 0;
    let high = events.length;
    while (low < high) {
      const mid = Math.floor((low + high) / 2);
      if (events[mid].timeMs <= ms + frameToleranceMs) low = mid + 1;
      else high = mid;
    }
    return low - 1;
  }

  function setLocators(node, event) {
    node.dataset.sequence = event.sequence;
    node.dataset.clipFrame = event.frameIndex ?? '';
    node.dataset.originalFrame = event.originalFrameIndex ?? '';
    node.dataset.originalMs = event.originalTimeMs ?? '';
    node.dataset.clipMs = event.timeMs;
  }

  function showDetail(event) {
    if (event === shown) return;
    if (shown) rows.get(shown.sequence).removeAttribute('aria-current');
    shown = event;
    if (!event) {
      for (const key of Object.keys(detail.dataset)) delete detail.dataset[key];
      detail.replaceChildren(heading, element('p', '播放影片，或選取一筆事件查看原畫面。'));
      return;
    }
    setLocators(detail, event);
    rows.get(event.sequence).setAttribute('aria-current', 'true');
    const source = ['短片 ' + time(event.timeMs)];
    if (event.frameIndex != null) source.push('幀 ' + event.frameIndex);
    if (event.originalTimeMs != null) source.push('原片 ' + time(event.originalTimeMs));
    if (event.originalFrameIndex != null) source.push('幀 ' + event.originalFrameIndex);
    detail.replaceChildren(heading, element('h3', event.title), element('p', event.detail),
      element('p', source.join('　·　'), 'source-locators'));
  }

  function scrollToCurrent() {
    if (!follow.checked) return;
    const row = [shown, ...group].flatMap(item => item ? [rows.get(item.sequence)] : [])
      .find(item => !item.parentElement.hidden);
    if (!row) return;
    const viewport = list.getBoundingClientRect();
    const visible = row.getBoundingClientRect();
    if (visible.top < viewport.top || visible.bottom > viewport.bottom) {
      list.scrollTop += visible.top - viewport.top - (viewport.height - visible.height) / 2;
    }
  }

  function render(ms = video.currentTime * 1000) {
    const durationMs = Number.isFinite(video.duration) ? video.duration * 1000 : 0;
    timeline.value = ms;
    clock.replaceChildren(element('b', time(ms)), element('span', '/'), document.createTextNode(' ' + time(durationMs)));
    const latest = lastEventAt(ms);
    const previousLatest = group.at(-1);
    const nextLatest = events[latest];
    let changed = false;
    if (previousLatest !== nextLatest) {
      for (const row of group) rows.get(row.sequence).classList.remove('is-current');
      let first = latest;
      while (first > 0 && events[first - 1].timeMs === nextLatest.timeMs) first--;
      group = nextLatest ? events.slice(first, latest + 1) : [];
      for (const row of group) rows.get(row.sequence).classList.add('is-current');
      changed = true;
    }

    if (exactChoice && Math.abs(ms - exactChoice.timeMs) > frameToleranceMs) exactChoice = null;
    const event = exactChoice ?? nextLatest ?? null;
    if (event !== shown) {
      showDetail(event);
      changed = true;
    }
    if (changed) scrollToCurrent();
  }

  function seek(ms, event = null) {
    if (!Number.isFinite(video.duration)) {
      pendingSeek = { ms, event };
      return;
    }
    const durationMs = video.duration * 1000;
    const requested = Math.max(0, Math.min(ms, durationMs));
    exactChoice = event;
    // A seek rounded down to the microsecond can display the previous frame.
    const target = event ? Math.min(requested + seekInsideFrameMs, durationMs) : requested;
    video.currentTime = target / 1000;
    render(requested);
  }

  const rows = new Map(events.map(event => {
    const item = element('li');
    const button = element('button', undefined, 'event-row');
    button.type = 'button';
    button.dataset.category = event.category;
    setLocators(button, event);
    const copy = element('span', undefined, 'row-copy');
    copy.append(element('small', event.label), element('strong', event.title));
    button.append(element('time', time(event.timeMs)), copy);
    button.addEventListener('click', () => seek(event.timeMs, event));
    item.append(button);
    list.append(item);
    return [event.sequence, button];
  }));

  for (const [category, label] of Object.entries(categories)) {
    if (!events.some(event => event.category === category)) continue;
    const option = element('option', label);
    option.value = category;
    filter.append(option);
  }
  const eventBySequence = new Map(events.map(event => [event.sequence, event]));
  for (const anchor of anchors) {
    const event = eventBySequence.get(anchor.sequence);
    const button = element('button', anchor.label);
    button.type = 'button';
    button.append(element('time', time(event.timeMs)));
    setLocators(button, event);
    button.addEventListener('click', () => {
      filter.value = 'all';
      applyFilter();
      seek(event.timeMs, event);
    });
    quickAnchors.append(button);
  }

  function applyFilter() {
    let visible = 0;
    for (const row of rows.values()) {
      row.parentElement.hidden = filter.value !== 'all' && filter.value !== row.dataset.category;
      if (!row.parentElement.hidden) visible++;
    }
    total.textContent = (filter.value === 'all' ? events.length : visible + ' / ' + events.length) + ' 筆';
    scrollToCurrent();
  }
  filter.addEventListener('change', applyFilter);
  follow.addEventListener('change', scrollToCurrent);
  list.addEventListener('wheel', () => { follow.checked = false; }, { passive: true });
  list.addEventListener('touchmove', () => { follow.checked = false; }, { passive: true });
  applyFilter();

  const ticks = events.map(event => {
    const node = element('i', undefined, 'mark');
    node.dataset.sequence = event.sequence;
    node.dataset.category = event.category;
    marks.append(node);
    return node;
  });

  video.addEventListener('loadedmetadata', () => {
    const durationMs = video.duration * 1000;
    play.disabled = false;
    timeline.disabled = false;
    timeline.max = durationMs;
    for (const [index, tick] of ticks.entries()) tick.style.left = Math.min(100, 100 * events[index].timeMs / durationMs) + '%';
    if (pendingSeek) {
      const { ms, event } = pendingSeek;
      pendingSeek = null;
      seek(ms, event);
    } else render();
  });

  play.addEventListener('click', async () => {
    try {
      if (video.paused) await video.play();
      else video.pause();
    } catch {
      mediaError.hidden = false;
    }
  });
  mute.addEventListener('click', () => {
    video.muted = !video.muted;
    mute.textContent = video.muted ? '開啟聲音' : '靜音';
    mute.setAttribute('aria-pressed', String(video.muted));
  });
  timeline.addEventListener('input', () => seek(Number(timeline.value)));

  function trackFrame() {
    if (frameCallback !== null || video.paused || !video.requestVideoFrameCallback) return;
    frameCallback = video.requestVideoFrameCallback((_, frame) => {
      frameCallback = null;
      if (!video.seeking) render(frame.mediaTime * 1000);
      trackFrame();
    });
  }
  video.addEventListener('seeked', () => render());
  video.addEventListener('timeupdate', () => {
    if (video.paused || !video.requestVideoFrameCallback) render();
  });
  video.addEventListener('play', () => {
    mediaError.hidden = true;
    play.textContent = '暫停';
    trackFrame();
  });
  video.addEventListener('pause', () => {
    play.textContent = '播放';
    if (frameCallback !== null) video.cancelVideoFrameCallback(frameCallback);
    frameCallback = null;
    render();
  });
  video.addEventListener('error', () => { mediaError.hidden = false; });
})();
