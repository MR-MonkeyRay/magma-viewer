(() => {
  'use strict';

  const $ = (sel) => document.querySelector(sel);
  const { i18n } = window;
  const { t } = i18n;
  const store = {
    get(k, d) { try { const v = localStorage.getItem('mv.' + k); return v === null ? d : v; } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem('mv.' + k, v); } catch (e) { /* private mode */ } },
  };
  const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const reduced = () => motion.matches;
  // The mascot's blink is SMIL inside the sprite, which the reduced-motion CSS cannot reach. Every <use> copy
  // follows the sprite's timeline, so pausing the sprite stills them all.
  function stillMascots() {
    const sprite = document.getElementById('sprite');
    if (reduced()) { sprite.pauseAnimations(); sprite.setCurrentTime(0); } else sprite.unpauseAnimations();
  }
  const VIEWS = ['grid', 'list'];

  const state = {
    board: '',
    page: 1,
    size: Number(store.get('size', 48)),
    sort: store.get('sort', 'desc'),
    view: VIEWS.includes(store.get('view')) ? store.get('view') : 'grid', // masonry was dropped
    group: store.get('group', '1') === '1',
    items: [],
    total: 0,
    pages: 1,
    admin: false,
    guestLimit: 10,
    task: null,
    selected: new Set(),
    selectMode: false,
    lastIndex: null, // anchor for shift-click range selection
    latest: undefined, // newest saved image; undefined until known, null when the archive is empty
    lbIndex: -1,
  };

  const el = {
    bar: $('#bar'), main: $('#main'), toTop: $('#to-top'),
    boardSwitch: $('#board-switch'), boardMenu: $('#board-menu'), currentBoard: $('#current-board'),
    history: $('#history'), historyBar: $('#history-bar'), gallery: $('#gallery'), summary: $('#summary'), empty: $('#empty'), emptyText: $('#empty-text'), emptyWarn: $('#empty-warn'), emptyAdmin: $('#empty-admin'), pager: $('#pager'),
    now: $('#now'), nowImg: $('#now-img'), nowTime: $('#now-time'), nowAgo: $('#now-ago'), nowDate: $('#now-date'), nowDay: $('#now-day'), nowFacts: $('#now-facts'), nowDl: $('#now-dl'),
    nowBadge: $('#now-badge'), nowView: $('#now-view'), nowPrev: $('#now-prev'), nowNext: $('#now-next'), nowBack: $('#now-back'), reel: $('#reel'), reelTrack: $('#reel-track'),
    reelHeat: $('#reel-heat'), reelFill: $('#reel-fill'), reelHead: $('#reel-head'), reelTip: $('#reel-tip'), reelPlay: $('#reel-play'),
    reelPos: $('#reel-pos'), reelSpeed: $('#reel-speed'), reelQuality: $('#reel-quality'), reelLoop: $('#reel-loop'), reelTimed: $('#reel-timed'),
    seg: $('.seg'), sort: $('#sort'), size: $('#size'), group: $('#group'), selectMode: $('#select-mode'),
    theme: $('#theme'), lang: $('#lang'), account: $('#account'), acctMenu: $('#acct-menu'), acctFetch: $('#acct-fetch'), noticeBtn: $('#notice-btn'), foot: $('.foot'), version: $('#version'),
    selbar: $('#selbar'), selCount: $('#sel-count'), fresh: $('#fresh'),
    toast: $('#toast'), toastText: $('#toast span'), toastIcon: $('#toast use'), announce: $('#announce'), alert: $('#alert'),
    lb: $('#lightbox'), lbStage: $('#lb-stage'), lbImg: $('#lb-img'), lbTime: $('#lb-time'), lbSub: $('#lb-sub'),
    lbCount: $('#lb-count'), lbPrev: $('#lb-prev'), lbNext: $('#lb-next'), lbDownload: $('#lb-download'),
    lbSelect: $('#lb-select'), lbZoom: $('#lb-zoom'), lbLink: $('#lb-link'), lbMenu: $('#lb-menu'), lbInfo: $('#lb-info'),
    lbpDate: $('#lbp-date'), lbpTime: $('#lbp-time'), lbpAgo: $('#lbp-ago'), lbpDownload: $('#lbp-download'),
    lbpSize: $('#lbp-size'), lbpSizeMenu: $('#lbp-size-menu'), lbpGrid: $('#lbp-grid'), lbpLine: $('#lbp-line'), lbpName: $('#lbp-name'), lbpZone: $('#lbp-zone'),
    loginDialog: $('#login-dialog'), loginForm: $('#login-form'), loginError: $('#login-error'), loginSubmit: $('#login-submit'),
    lbCompare: $('#lb-compare'), cmp: $('#lb-cmp'), cmpOld: $('#cmp-old'), cmpDiff: $('#cmp-diff'), cmpLine: $('#cmp-line'),
    cmpBar: $('#lb-cmpbar'), cmpNote: $('#cmp-note'), selCompare: $('#sel-compare'), selVideo: $('#sel-video'), reelVideo: $('#reel-video'),
    videoDialog: $('#video-dialog'), videoForm: $('#video-form'), videoFrame: $('#video-frame'), videoEst: $('#video-est'),
    videoProgress: $('#video-progress'), videoBar: $('#video-bar'), videoStep: $('#video-step'), videoError: $('#video-error'), videoStart: $('#video-start'),
    noticeDialog: $('#notice-dialog'), noticeList: $('#notice-list'), noticeActions: $('#notice-actions'),
    noticeBanner: $('#notice-banner'), noticeBannerTitle: $('#notice-banner-title'),
    keysDialog: $('#keys-dialog'), task: $('#task'), nowWarn: $('#now-warn'),
  };

  // ---------- formatting ----------
  const pad = (n) => String(n).padStart(2, '0');
  const fmtDate = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const fmtClock = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  const fmtFull = (d) => `${fmtDate(d)} ${fmtClock(d)}`;
  const fmtShort = (d) => `${fmtDate(d)} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const fmtHM = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const sameDay = (a, b) => fmtDate(a) === fmtDate(b);
  // Compact: the clock today, month/day before it.
  const fmtStamp = (d) => (sameDay(d, new Date()) ? fmtHM(d) : `${d.getMonth() + 1}/${d.getDate()} ${fmtHM(d)}`);
  // Tile labels drop the date when it is today; the date header or tooltip has the full time.
  const fmtTile = (d) => (state.group ? fmtHM(d) : fmtStamp(d));
  // Today or yesterday by name, '' for any other day.
  function dayName(d) {
    const today = new Date();
    const yest = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
    return sameDay(d, today) ? t('day.today') : sameDay(d, yest) ? t('day.yesterday') : '';
  }
  function fmtDay(d) {
    return t('day.full', { date: fmtMonthDay(d), label: dayName(d) || d.toLocaleDateString(i18n.locale, { weekday: 'short' }) });
  }
  // The year shows only when it is not this year.
  function fmtMonthDay(d) {
    const year = d.getFullYear() === new Date().getFullYear() ? undefined : 'numeric';
    return d.toLocaleDateString(i18n.locale, { year, month: i18n.lang === 'zh' ? 'long' : 'short', day: 'numeric' });
  }
  const fmtNum = (n, digits = 0) => Number(n).toLocaleString(i18n.locale, { minimumFractionDigits: digits, maximumFractionDigits: digits });
  function fmtSize(b) {
    if (b < 1024) return fmtNum(b) + ' B';
    if (b < 1024 * 1024) return fmtNum(b / 1024) + ' KB';
    if (b < 1024 ** 3) return fmtNum(b / 1024 / 1024, b < 10 * 1024 * 1024 ? 2 : 1) + ' MB';
    return fmtNum(b / 1024 ** 3, 1) + ' GB';
  }
  function fmtAgo(d, saved = true) {
    const s = Math.max(0, (Date.now() - d.getTime()) / 1000);
    const ago = s < 60 ? t('ago.now')
      : s < 3600 ? t('ago.minutes', { n: Math.floor(s / 60) })
        : s < 86400 ? t('ago.hours', { n: Math.floor(s / 3600) })
          : t('ago.days', { n: Math.floor(s / 86400) });
    return saved ? t('ago.saved', { ago }) : ago;
  }
  function fmtUntil(d) {
    const s = Math.ceil((d.getTime() - Date.now()) / 1000);
    if (s <= 0) return t('until.soon');
    if (s < 60) return t('until.seconds', { s });
    if (s < 3600) return t('until.minutes', { m: Math.floor(s / 60), s: pad(s % 60) });
    if (s < 86400) return t('until.hours', { h: Math.floor(s / 3600), m: Math.floor((s % 3600) / 60) });
    return fmtShort(d);
  }
  // Rounds before picking the unit, so 59.6 s reads "1 min" rather than "60 s".
  function fmtGap(s) {
    s = Math.round(s);
    if (s < 60) return t('gap.seconds', { n: s });
    const m = Math.round(s / 60);
    if (m < 60) return t('gap.minutes', { n: m });
    if (m < 1440) return m % 60 ? t('gap.hours', { h: Math.floor(m / 60), m: m % 60 }) : t('gap.wholeHours', { n: m / 60 });
    return t('gap.days', { n: Math.floor(m / 1440) });
  }
  const extOf = (name) => ((/\.([a-z0-9]+)$/i.exec(name) || [])[1] || '').toUpperCase().replace('JPEG', 'JPG');
  function ratioOf(w, h) {
    const gcd = (a, b) => (b ? gcd(b, a % b) : a);
    const d = gcd(w, h);
    return w / d <= 32 && h / d <= 32 ? `${w / d}:${h / d}` : `${(w / h).toFixed(2)}:1`;
  }
  // Mirrors store.fit (integer division included): the long edge shrinks to edge, small images keep their size.
  function fitEdge(w, h, edge) {
    if (w <= edge && h <= edge) return [w, h];
    return w >= h ? [edge, Math.max(1, Math.floor(h * edge / w))] : [Math.max(1, Math.floor(w * edge / h)), edge];
  }
  // Go encodes an unset time.Time as 0001-01-01.
  const validTime = (v) => !!v && !v.startsWith('0001');
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const enc = encodeURIComponent;

  // Keep the board in one place for API calls, files, downloads and shared links.
  function boardURL(path, id = state.board) {
    const url = new URL(path, location.href);
    url.searchParams.set('board', id);
    return url.pathname + url.search + url.hash;
  }

  // ---------- boards ----------
  const boards = { items: [], suggested: '', legacy_id: '', query: null, ready: false, loading: null };

  function picAlt(d) {
    const b = boards.items.find((x) => x.id === state.board);
    return b ? `${b.name} · ${fmtFull(d)}` : fmtFull(d);
  }

  function boardFromURL() {
    const url = new URL(location.href);
    const id = url.searchParams.get('board');
    if (boards.items.some((b) => b.id === id)) return id;
    const fallback = boards.items.some((b) => b.id === boards.suggested) ? boards.suggested : (boards.items[0]?.id || '');
    if (url.searchParams.has('board')) {
      url.searchParams.delete('board');
      if (fallback) url.searchParams.set('board', fallback);
      history.replaceState(null, '', url.pathname + url.search + url.hash);
      toast(t('board.notFound'), 'error');
    } else if (new URLSearchParams(url.hash.slice(1)).has('img') && boards.items.some((b) => b.id === boards.legacy_id)) {
      return boards.legacy_id;
    }
    return fallback;
  }

  const boardOrder = () => boards.items.slice().sort((a, b) => Number(b.id === boards.suggested) - Number(a.id === boards.suggested));

  function renderBoard() {
    const board = boards.items.find((b) => b.id === state.board);
    el.boardSwitch.hidden = boards.items.length < 2;
    el.boardSwitch.querySelector('span').textContent = board ? board.name : '';
    el.boardSwitch.title = board ? t('board.switch', { name: board.name }) : '';
    el.boardSwitch.setAttribute('aria-label', el.boardSwitch.title);
    el.currentBoard.textContent = board ? board.name : '';
    el.currentBoard.hidden = !board || !el.boardSwitch.hidden; // the switch already names it
    document.title = board ? `${board.name} · ${t('app.title')}` : t('app.title');
    $('#page-title').textContent = board ? board.name : t('app.title');
    // Without a board there is nothing to archive; an href of "#" plus the download attribute would save the page itself.
    const all = $('#download-all');
    if (board) { all.setAttribute('href', boardURL('/download/all')); all.removeAttribute('aria-disabled'); }
    else { all.removeAttribute('href'); all.setAttribute('aria-disabled', 'true'); }
    // Refreshing an open list should keep the keyboard on the same board.
    const focused = el.boardMenu.contains(document.activeElement) ? document.activeElement.dataset.board : '';
    const items = boardOrder();
    el.boardMenu.innerHTML = items.map((b) => {
      const current = b.id === state.board;
      const badge = (key) => `<em class="board-badge">${esc(t(key))}</em>`;
      return `<button type="button" role="menuitemradio" aria-checked="${current}"${current ? ' aria-current="true"' : ''} data-board="${esc(b.id)}">
        <svg class="board-check" aria-hidden="true"><use href="#i-ok"/></svg><span class="board-name">${esc(b.name)}</span>
        ${validTime(b.latest) ? `<time data-ago="${esc(b.latest)}">${fmtAgo(new Date(b.latest), false)}</time>` : ''}
        ${b.state !== 'syncing' ? badge('board.' + b.state) : ''}${b.id === boards.suggested ? badge('board.latest') : ''}${b.hidden ? badge('board.hidden') : ''}</button>`;
    }).join('');
    if (menuBtn === el.boardSwitch) {
      if (el.boardSwitch.hidden) closeMenu(true);
      else if (focused) [...el.boardMenu.querySelectorAll('button')].find((b) => b.dataset.board === focused)?.focus();
    }
  }

  function renderNoBoards() {
    render({ animate: false });
    el.historyBar.hidden = true;
    el.now.hidden = true;
    el.now.classList.remove('pending');
  }

  async function refreshBoards(signal) {
    // Naming the open board lets a guest keep a hidden one reached by direct link; other hidden boards stay unlisted.
    const from = state.board;
    const id = from || new URL(location.href).searchParams.get('board');
    const list = await api(id ? `/api/boards?board=${encodeURIComponent(id)}` : '/api/boards', { signal });
    if (from !== state.board) return; // switched meanwhile: this answer was about the board left
    Object.assign(boards, list);
    if (!boards.items.length) {
      // With no board, /api/images cannot supply the usual admin flag.
      try { await api('/api/admin/overview', { signal }); state.admin = true; } catch (e) { if (e.status === 401) state.admin = false; else throw e; }
    }
    boards.ready = true;
  }

  // again gives up on a request still under way, as when the network it was sent over is gone.
  async function startBoards(again = false) {
    if (boards.loading) {
      if (!again) return;
      boards.loading.abort();
    }
    const ctl = boards.loading = new AbortController();
    state.page = readHash().page; // the placeholder for the big picture shows on page one only
    renderSkeleton();
    busy(true);
    try {
      await refreshBoards(ctl.signal);
      if (ctl === boards.loading) switchBoard(boardFromURL());
    } catch (e) {
      if (ctl !== boards.loading) return;
      renderError(e);
      schedulePoll(); // tries again
    } finally {
      busy(false);
      if (ctl === boards.loading) boards.loading = null;
    }
  }

  async function openBoardMenu() {
    if (el.boardSwitch.hidden) return;
    if (menuBtn === el.boardSwitch) { closeMenu(true); return; }
    openMenu(el.boardSwitch);
    const from = state.board;
    try {
      await refreshBoards();
      if (from !== state.board) return;
      if (!boards.items.some((b) => b.id === state.board)) switchBoard(boardFromURL());
      else renderBoard();
    } catch (e) { if (from === state.board) toast(e.message, 'error'); }
  }

  function switchBoard(id, push = false) {
    if (push && id === state.board) { closeMenu(true); return; }
    const order = state.board && id && state.board !== id ? boardOrder().map((b) => b.id) : [];
    const nextSlide = order.length ? (Math.sign(order.indexOf(id) - order.indexOf(state.board)) || 1) : 0;
    if (push) {
      const url = new URL(boardURL(location.pathname + location.search, id), location.origin);
      history.pushState(null, '', url.pathname + url.search); // a new board starts on page one
    }
    boards.query = new URLSearchParams(location.search).get('board');
    closeMenu();
    closeCal();
    endTour();
    leaveRoute();
    closeLightbox(true);
    lbHistory = false;
    expectPop = false;
    loadSeq++;
    if (loadCtl) loadCtl.abort();
    stopMoves();
    revealKey = '';
    slideDir = nextSlide;
    aim = null;
    tilesRun++;
    nearTiles.disconnect();
    overviewSeq++;
    pollSeq++;
    nowVer++;
    if (nowPic) nowPic.drop();
    if (reel.warm) reel.warm.abort();
    olderGen++;
    olderItems.clear();
    cmp.diff = null;
    reelStop();
    reelForget(null, true);
    reel.failed.clear();
    Object.assign(reel, { items: [], times: [], heat: [], at: -1, from: 0, to: 0, warm: null });
    Object.assign(overview, { recent: null, first: '', days: new Map(), failed: false });
    clearTimeout(pollTimer);
    awaitRun = '';
    awaitUntil = 0;
    stopVideo();
    closeDialog(el.videoDialog, true);
    clearFx(); seen.total = 0; seen.latest = '';
    Object.assign(state, { board: id, page: 1, date: null, items: [], total: 0, pages: 1, latest: undefined, task: null, lastIndex: null });
    el.gallery.innerHTML = '';
    clearSelection();
    hide(el.fresh);
    el.now.hidden = true;
    el.nowImg.removeAttribute('src');
    el.nowTime.removeAttribute('datetime');
    el.nowImg.alt = '';
    nowShown = '';
    delete el.now.dataset.name;
    delete el.now.dataset.thumb;
    el.empty.hidden = true;
    el.historyBar.hidden = !id;
    renderBoard();
    renderAcct();
    renderReel();
    if (!id) { renderNoBoards(); return; }
    loadOverview();
    followHash();
    if (push) { el.boardSwitch.focus({ preventScroll: true }); scrollToTop(); }
  }

  // Elements with data-ago / data-until keep their relative time current.
  function tickTimes() {
    const set = (n, v) => { if (n.textContent !== v) n.textContent = v; };
    document.querySelectorAll('[data-ago]').forEach((n) => set(n, fmtAgo(new Date(n.dataset.ago), n.dataset.saved === '1')));
    document.querySelectorAll('[data-until]').forEach((n) => set(n, fmtUntil(new Date(n.dataset.until))));
    if (!el.now.hidden && el.nowTime.dateTime) renderNowDay(new Date(el.nowTime.dateTime));
  }
  // The day of the picture in the hero; the short form stands in the state row where the card has no room for a line.
  function renderNowDay(d) {
    const set = (n, v) => { if (n.textContent !== v) n.textContent = v; };
    set(el.nowDate, fmtDay(d));
    set(el.nowDay, dayName(d) || fmtMonthDay(d));
  }

  // ---------- motion helpers ----------
  const EASE = 'cubic-bezier(0.2, 0.8, 0.2, 1)';
  const EASE_OUT = 'cubic-bezier(0, 0, 0.2, 1)';
  const move = { seq: 0, layer: null, anims: [] };

  function replay(node, cls) {
    node.classList.remove(cls);
    void node.offsetWidth;
    node.classList.add(cls);
  }

  const galleryView = () => (el.gallery.matches('.skeleton') || el.gallery.querySelector('.load-error') ? ''
    : el.gallery.classList.contains('view-list') ? 'list' : el.gallery.classList.contains('view-grid') ? 'grid' : '');
  const inView = (r, pad = Math.max(240, innerHeight * 0.5)) => r.width > 0 && r.height > 0 && r.bottom > -pad && r.top < innerHeight + pad;
  const imgSrc = (img) => (img && img.complete && img.naturalWidth ? (img.currentSrc || img.getAttribute('src') || '') : '');
  const animFrom = (node, from, opts) => node.animate(
    [from, { ...(from.opacity !== undefined && { opacity: 1 }), ...(from.transform !== undefined && { transform: 'none' }) }],
    { easing: EASE, ...opts }
  );
  const placeBox = (node, rect, origin) => Object.assign(node.style, {
    left: `${rect.left - origin.left}px`, top: `${rect.top - origin.top}px`, width: `${rect.width}px`, height: `${rect.height}px`,
  });

  function makeLayer(cls) {
    const node = Object.assign(document.createElement('div'), { className: cls, inert: true });
    node.setAttribute('aria-hidden', 'true');
    return node;
  }

  function stopMoves() {
    clearTilt();
    move.seq++;
    for (const a of move.anims) a.cancel();
    move.anims = [];
    if (move.layer) { move.layer.remove(); move.layer = null; }
    el.gallery.querySelectorAll('.tile-open.flip-hide').forEach((n) => n.classList.remove('flip-hide'));
  }

  function trackMoves(anims, layer = null) {
    if (!anims.length) return;
    const seq = ++move.seq;
    move.layer = layer;
    move.anims = anims;
    Promise.allSettled(anims.map((a) => a.finished)).then(() => { if (seq === move.seq) stopMoves(); });
  }

  function picBox(tile, view) {
    const open = tile.querySelector('.tile-open');
    const img = open.querySelector('img');
    // Selected grid tiles shrink their image to 0.9 inside .tile-open; measure the visible picture.
    const r = view === 'grid' && tile.classList.contains('selected') ? img.getBoundingClientRect() : null;
    return { open, img, rect: r && r.width > 1 ? r : open.getBoundingClientRect() };
  }

  function captureFlip() {
    const oldView = galleryView();
    if (!oldView) return null;
    const viewChanged = oldView !== state.view;
    const rects = new Map();
    // Read mid-flight picture boxes first so rapid view toggles reverse from their visual position.
    if (viewChanged && move.layer?.classList.contains('gallery-flip')) {
      for (const fly of move.layer.querySelectorAll('.tile-fly[data-name]')) {
        const rect = fly.getBoundingClientRect();
        if (inView(rect)) rects.set(fly.dataset.name, { rect, src: fly.querySelector('img')?.getAttribute('src') || '' });
      }
    }
    for (const tile of el.gallery.querySelectorAll('.tile[data-name]')) {
      const name = tile.dataset.name;
      if (rects.has(name)) continue;
      const r = tile.getBoundingClientRect();
      if (!inView(r)) continue;
      if (!viewChanged) { rects.set(name, r); continue; }
      const pic = picBox(tile, oldView);
      if (pic.rect.width > 0) rects.set(name, { rect: pic.rect, src: imgSrc(pic.img) });
    }
    return rects.size ? { viewChanged, rects } : null;
  }

  function playFlip({ viewChanged, rects }) {
    const galleryRect = viewChanged ? el.gallery.getBoundingClientRect() : null;
    const moves = [];
    const enters = [];
    for (const tile of el.gallery.querySelectorAll('.tile[data-name]')) {
      const r = tile.getBoundingClientRect();
      if (!inView(r)) continue;
      const old = rects.get(tile.dataset.name);
      if (!old) {
        if (r.bottom > 0 && r.top < innerHeight) enters.push(tile);
      } else if (viewChanged) {
        const pic = picBox(tile, state.view);
        if (pic.rect.width > 0) moves.push({ tile, open: pic.open, from: old.rect, to: pic.rect, src: old.src || imgSrc(pic.img) });
      } else if (Math.abs(old.left - r.left) >= 0.5 || Math.abs(old.top - r.top) >= 0.5) {
        moves.push({ tile, dx: old.left - r.left, dy: old.top - r.top });
      }
    }

    const anims = [];
    let layer = null;
    if (viewChanged && moves.length) {
      // Grid and list aspect ratios differ sharply; fly only the pictures so text never scales.
      layer = makeLayer('gallery-flip');
      const toList = state.view === 'list';
      for (const m of moves) {
        const { from, to } = m;
        const fly = Object.assign(document.createElement('div'), { className: 'tile-fly' });
        fly.dataset.name = m.tile.dataset.name;
        placeBox(fly, to, galleryRect);
        if (m.src) fly.appendChild(Object.assign(document.createElement('img'), { src: m.src, alt: '' }));
        layer.appendChild(fly);
        m.open.classList.add('flip-hide');
        anims.push(animFrom(fly, { transform: `translate(${from.left - to.left}px, ${from.top - to.top}px) scale(${from.width / to.width}, ${from.height / to.height})` }, { duration: 340 }));
        anims.push(animFrom(m.tile, toList ? { opacity: 0, transform: 'translateX(-10px)' } : { opacity: 0 },
          { duration: toList ? 260 : 180, delay: toList ? 60 : 160, easing: toList ? EASE : EASE_OUT, fill: 'backwards' }));
      }
      el.gallery.appendChild(layer);
    } else {
      for (const m of moves) anims.push(animFrom(m.tile, { transform: `translate(${m.dx}px, ${m.dy}px)` }, { duration: 360 }));
    }
    for (const [k, tile] of enters.entries()) {
      anims.push(animFrom(tile, { opacity: 0, transform: 'translateY(12px) scale(0.97)' }, { duration: 280, delay: Math.min(k, 5) * 12, fill: 'backwards' }));
    }
    for (const m of moves) seenTiles.add(m.tile.dataset.name);
    for (const tile of enters) seenTiles.add(tile.dataset.name);
    trackMoves(anims, layer);
  }

  // Snapshot visible tiles/headers so old content slides out while new content enters immediately.
  function captureSlideExit() {
    const oldView = galleryView();
    if (!oldView) return null;
    const galleryRect = el.gallery.getBoundingClientRect();
    const { opacity, transform } = getComputedStyle(el.gallery);
    const op = parseFloat(opacity);
    const startX = transform && transform !== 'none' ? new DOMMatrixReadOnly(transform).m41 : 0;
    const exit = makeLayer(`gallery-exit view-${oldView}${el.gallery.classList.contains('selecting') ? ' selecting' : ''}`);
    exit.style.setProperty('--tile-ratio', el.gallery.style.getPropertyValue('--tile-ratio'));
    for (const node of el.gallery.querySelectorAll('.group-title, .tile')) {
      const r = node.getBoundingClientRect();
      if (!inView(r, 120)) continue;
      const clone = node.cloneNode(true);
      clone.classList.remove('landed', 'is-new');
      placeBox(clone, r, galleryRect);
      exit.appendChild(clone);
    }
    return exit.children.length ? { exit, startOpacity: Number.isFinite(op) ? op : 1, startX } : null;
  }

  function playSlide(exitSnap, dir, nowFresh) {
    const anims = [];
    let layer = null;
    if (exitSnap) {
      layer = exitSnap.exit;
      layer.style.top = `${el.gallery.offsetTop}px`;
      el.history.insertBefore(layer, el.gallery);
      anims.push(layer.animate(
        [{ opacity: exitSnap.startOpacity, transform: `translateX(${exitSnap.startX}px)` }, { opacity: 0, transform: `translateX(${-dir * 96}px)` }],
        { duration: 240, easing: EASE_OUT, fill: 'forwards' }
      ));
    }
    const slideIn = (node, dist, delay = 0) => {
      // End CSS fade-up early so it does not keep running after a directional WAAPI slide.
      node.getAnimations().forEach((a) => { if (a.animationName === 'fade-up') a.finish(); });
      anims.push(animFrom(node, { opacity: 0, transform: `translateX(${dir * dist}px)` },
        { duration: 340, delay, fill: delay ? 'backwards' : 'none' }));
    };
    if (nowFresh && !el.now.hidden) slideIn(el.now, 72);
    if (state.items.length) slideIn(el.gallery, 96, !exitSnap && nowFresh && !el.now.hidden ? 30 : 0);
    else if (!el.empty.hidden) slideIn(el.empty, 64);
    trackMoves(anims, layer);
  }

  const seenTiles = new Set();
  let revealKey = '';
  // Use IO's own geometry so render() adds no extra forced layout; tiles stay visible unless IO confirms it can reveal them.
  const revealObs = 'IntersectionObserver' in window ? new IntersectionObserver((entries) => {
    if (reduced()) { clearReveal(); return; }
    const show = [];
    for (const { target: tile, isIntersecting, boundingClientRect, rootBounds } of entries) {
      const name = tile.dataset.name;
      const below = boundingClientRect.top >= (rootBounds ? rootBounds.bottom : innerHeight);
      if (tile.classList.contains('tile-wait')) {
        if (!isIntersecting && below) continue;
        tile.classList.replace('tile-wait', 'tile-done');
        if (isIntersecting) show.push(tile);
      } else if (!isIntersecting && below && !seenTiles.has(name) && !tile.classList.contains('landed')) {
        tile.classList.add('tile-wait');
        continue;
      }
      seenTiles.add(name);
      revealObs.unobserve(tile);
    }
    for (const [k, tile] of show.entries()) {
      animFrom(tile, { opacity: 0, transform: 'translateY(18px) scale(0.96)' }, { duration: 340, delay: Math.min(k, 6) * 28, fill: 'backwards' });
    }
  }) : null;

  function clearReveal() {
    revealObs?.disconnect();
    el.gallery.querySelectorAll('.tile.tile-wait').forEach((t) => t.classList.replace('tile-wait', 'tile-done'));
  }

  function observeReveal() {
    if (!revealObs || reduced() || state.lbIndex >= 0) return;
    for (const tile of el.gallery.querySelectorAll('.tile[data-name]')) {
      if (!seenTiles.has(tile.dataset.name)) revealObs.observe(tile);
    }
  }

  const fineHover = window.matchMedia('(hover: hover) and (pointer: fine)');
  const tilt = { tile: null, rect: null, raf: 0, x: 0, y: 0, next: null };
  const canTilt = () => state.view === 'grid' && fineHover.matches && !reduced() && state.lbIndex < 0;
  const inRect = (r, x, y) => r && x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;

  function clearTilt(instant = false) {
    cancelAnimationFrame(tilt.raf);
    tilt.raf = 0;
    tilt.next = null;
    tilt.rect = null;
    const tile = tilt.tile;
    if (!tile) return;
    tilt.tile = null;
    tile.classList.remove('tilting');
    for (const p of ['--rx', '--ry', '--gx', '--gy']) tile.style.removeProperty(p);
    // Finish the return transition synchronously before FLIP or lightbox measures this card.
    if (instant) tile.getAnimations().forEach((a) => { if (a instanceof CSSTransition) a.finish(); });
  }

  function applyTilt() {
    tilt.raf = 0;
    const tile = tilt.next;
    if (!tile || !canTilt() || move.anims.length) { clearTilt(); return; }
    let r = tilt.rect;
    if (tile !== tilt.tile) {
      // Cache the flat rect once before tilting so perspective shrink never causes edge jitter.
      r = tile.getBoundingClientRect();
      if (!r.width || !r.height) return;
      if (tilt.tile) clearTilt();
      tilt.tile = tile;
      tilt.rect = r;
    }
    const nx = Math.max(-1, Math.min(1, ((tilt.x - r.left) / r.width) * 2 - 1));
    const ny = Math.max(-1, Math.min(1, ((tilt.y - r.top) / r.height) * 2 - 1));
    tile.classList.add('tilting');
    tile.style.setProperty('--rx', `${(-ny * 6).toFixed(2)}deg`);
    tile.style.setProperty('--ry', `${(nx * 6).toFixed(2)}deg`);
    tile.style.setProperty('--gx', `${(nx * 22).toFixed(1)}%`);
    tile.style.setProperty('--gy', `${(ny * 22).toFixed(1)}%`);
  }

  function onGalleryPointer(e) {
    if (e.type !== 'pointermove' || e.pointerType !== 'mouse' || !canTilt()) { clearTilt(); return; }
    let tile = e.target.closest('.tile[data-name]');
    if (!tile && tilt.tile && inRect(tilt.rect, e.clientX, e.clientY)) tile = tilt.tile;
    if (!tile) { clearTilt(); return; }
    tilt.next = tile;
    tilt.x = e.clientX;
    tilt.y = e.clientY;
    if (!tilt.raf) tilt.raf = requestAnimationFrame(applyTilt);
  }

  // Runs fn once node's own animation ends, with a timeout in case it never starts.
  function afterAnimation(node, fn, ms = 400) {
    let done = false;
    const onEnd = (e) => { if (e.target === node) finish(); };
    const timer = setTimeout(() => finish(), reduced() ? 0 : ms);
    function finish() {
      if (done) return;
      done = true;
      clearTimeout(timer);
      node.removeEventListener('animationend', onEnd);
      fn();
    }
    node.addEventListener('animationend', onEnd);
  }

  const hideSeq = new WeakMap(); // invalidates stale afterAnimation callbacks across show/hide cycles
  function show(node) {
    hideSeq.set(node, (hideSeq.get(node) || 0) + 1);
    node.classList.remove('leaving', 'launching');
    node.hidden = false;
  }

  // Plays the node's .leaving animation, then hides it unless it was shown again meanwhile.
  function hide(node, then) {
    if (node.hidden || node.classList.contains('leaving')) return;
    const seq = (hideSeq.get(node) || 0) + 1;
    hideSeq.set(node, seq);
    node.classList.add('leaving');
    afterAnimation(node, () => {
      if (hideSeq.get(node) !== seq) return;
      node.classList.remove('leaving', 'launching', 'arriving');
      node.hidden = true;
      if (then) then();
    }, node.classList.contains('launching') ? 1000 : undefined);
  }

  function openDialog(d) {
    d.classList.remove('closing');
    if (!d.open) d.showModal();
  }

  // A dialog may refuse to close (unsaved edits) through d.beforeClose; force skips the check.
  function closeDialog(d, force = false) {
    if (!d.open || d.classList.contains('closing')) return;
    if (!force && d.beforeClose && !d.beforeClose()) return;
    d.classList.add('closing');
    afterAnimation(d, () => {
      if (!d.classList.contains('closing')) return;
      d.classList.remove('closing');
      d.close();
    }, 250);
  }

  // ---------- burst & number roll ----------
  const BURST_SHAPES = ['var(--heart-img)', 'var(--star)', 'var(--sparkle)'];
  let burstLayer = null, hopTimer = 0;
  let landing = null; // pending hero celebration after clicking #fresh-btn: { armed, timer, onImg }
  let topLaunchTimer = 0, topFly = null, topFlySeq = 0; // #to-top click animation and upward exit state
  const bursts = [], rolls = new Map(), seen = { total: 0, latest: '' };
  function clearLanding() {
    if (!landing) return;
    clearTimeout(landing.timer);
    if (landing.onImg) el.nowImg.removeEventListener('load', landing.onImg);
    landing = null;
  }
  // Celebrates the hero once per pill click once at the top and once the new picture is drawn.
  function checkLanding() {
    if (!landing || !landing.armed) return;
    if (reduced() || document.hidden || !onFirstPage() || el.now.hidden) { clearLanding(); return; }
    if (window.scrollY > 8) return;
    if (!el.now.dataset.name || nowShown !== el.now.dataset.name) return;
    if (!el.nowImg.complete || !el.nowImg.naturalWidth) {
      if (!landing.onImg) { landing.onImg = checkLanding; el.nowImg.addEventListener('load', landing.onImg); }
      return;
    }
    markCached(el.now);
    clearLanding();
    celebrateNew();
  }
  function clearTopLaunch() {
    clearTimeout(topLaunchTimer);
    topLaunchTimer = 0;
    el.toTop.classList.remove('launch');
  }
  function clearTopFly() {
    if (!topFly) return;
    clearTimeout(topFly.timer);
    topFly = null;
  }
  function clearTopFx() {
    clearTopLaunch();
    clearTopFly();
    topFlySeq++;
    el.toTop.classList.remove('fly', 'hop');
  }
  function dropBurst(b) {
    clearTimeout(b.t); b.g.remove();
    const i = bursts.indexOf(b); if (i >= 0) bursts.splice(i, 1);
    if (!bursts.length && burstLayer) { burstLayer.remove(); burstLayer = null; }
  }
  function clearFx() {
    while (bursts.length) dropBurst(bursts[0]);
    clearTimeout(hopTimer);
    $('#brand .brand-mark')?.classList.remove('hop');
    for (const r of [...rolls.values()]) r.stop();
    clearLanding();
    el.fresh.classList.remove('arriving');
    if (el.fresh.classList.contains('launching')) {
      hideSeq.set(el.fresh, (hideSeq.get(el.fresh) || 0) + 1);
      el.fresh.classList.remove('leaving', 'launching');
      el.fresh.hidden = true;
    }
    clearTopFx();
  }
  function burst(x, y, count = 10, spread = 44) {
    if (reduced() || document.hidden) return;
    if (!burstLayer) { burstLayer = makeLayer('burst-layer'); document.body.appendChild(burstLayer); }
    while (bursts.length >= 4) dropBurst(bursts[0]);
    const g = Object.assign(document.createElement('div'), { className: 'burst' });
    g.style.transform = `translate(${x}px, ${y}px)`;
    let maxDur = 0;
    for (let k = 0; k < count; k++) {
      const p = Object.assign(document.createElement('i'), { className: 'burst-p' });
      const a = (Math.PI * 2 * k) / count + (Math.random() - 0.5) * 0.45, d = spread * (0.6 + Math.random() * 0.55);
      const dur = Math.round(520 + Math.random() * 200);
      maxDur = Math.max(maxDur, dur);
      p.style.cssText = `--dx:${(Math.cos(a) * d).toFixed(1)}px;--dy:${(Math.sin(a) * d - 10).toFixed(1)}px;--r:${((Math.random() - 0.5) * 90).toFixed(1)}deg;--s:${(11 + Math.random() * 7).toFixed(1)}px;--t:${dur}ms;--img:${BURST_SHAPES[k % 3]}`;
      g.appendChild(p);
    }
    burstLayer.appendChild(g);
    const b = { g };
    b.t = setTimeout(() => dropBurst(b), maxDur + 60);
    bursts.push(b);
  }
  // Keyboard-triggered clicks carry no pointer coordinates (detail === 0); burst from the control's centre then.
  function burstFrom(node, e, count, spread) {
    if (!node || !node.isConnected) return;
    if (e && e.detail > 0 && (e.clientX || e.clientY)) { burst(e.clientX, e.clientY, count, spread); return; }
    const r = node.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) burst(r.left + r.width / 2, r.top + r.height / 2, count, spread);
  }
  function celebrateNew() {
    if (reduced() || document.hidden) return;
    const mark = $('#brand .brand-mark');
    if (mark) { replay(mark, 'hop'); clearTimeout(hopTimer); hopTimer = setTimeout(() => mark.classList.remove('hop'), 600); }
    const r = state.lbIndex < 0 && !document.querySelector('dialog[open]') && visibleRect(el.nowImg);
    if (!r) return;
    const top = Math.max(r.top, el.bar.offsetHeight), bot = Math.min(r.bottom, innerHeight);
    if (bot - top >= 24) burst(r.left + r.width / 2, (top + bot) / 2, 12, 76);
  }
  // Keeps the final value in .sr-only so screen readers never read the outgoing number, then restores plain text.
  function rollText(node, from, to, dir = 1) {
    rolls.get(node)?.stop();
    if (reduced() || document.hidden || !from || from === to) { node.textContent = to; return; }
    node.innerHTML = `<i class="sr-only">${esc(to)}</i><i class="num-roll${dir < 0 ? ' num-down' : ''}" aria-hidden="true"><i class="num-old">${esc(from)}</i><i class="num-new">${esc(to)}</i></i>`;
    let done = false;
    const stop = () => { if (done) return; done = true; clearTimeout(t); rolls.delete(node); if (node.isConnected) node.textContent = to; };
    const t = setTimeout(stop, 340);
    rolls.set(node, { val: to, stop });
  }

  let busyCount = 0;
  function busy(on) {
    busyCount = Math.max(0, busyCount + (on ? 1 : -1));
    document.body.classList.toggle('busy', busyCount > 0);
  }

  function scrollToTop() {
    window.scrollTo({ top: 0, behavior: reduced() ? 'auto' : 'smooth' });
  }

  // Screen readers hear changes through two regions that are always in the page: a region inserted or unhidden
  // together with its text is often not announced. Clearing first lets the same message be announced again.
  // An open modal dialog makes the rest of the page inert, so each dialog carries a pair of its own.
  document.querySelectorAll('dialog.modal').forEach((d) => {
    d.insertAdjacentHTML('beforeend', '<div class="sr-only" role="status" aria-live="polite" data-announce></div><div class="sr-only" role="alert" aria-live="assertive" data-alert></div>');
  });
  const announceTimers = new Map();
  function announce(msg, urgent = false) {
    const d = document.querySelector('dialog.modal[open]:not(.closing)');
    const node = d ? d.querySelector(urgent ? '[data-alert]' : '[data-announce]') : urgent ? el.alert : el.announce;
    node.textContent = '';
    clearTimeout(announceTimers.get(node));
    announceTimers.set(node, setTimeout(() => { node.textContent = msg; }, 60));
  }

  const TOAST_ICON = { info: '#i-info', ok: '#i-ok', error: '#i-alert' };
  let toastTimer;
  function toast(msg, kind = 'info') {
    announce(msg, kind === 'error');
    const visible = !el.toast.hidden && !el.toast.classList.contains('leaving');
    el.toast.className = 'toast ' + kind;
    el.toastText.textContent = msg;
    el.toastIcon.setAttribute('href', TOAST_ICON[kind] || TOAST_ICON.info);
    el.toast.hidden = false;
    if (visible) { el.toast.style.animation = 'none'; void el.toast.offsetWidth; el.toast.style.animation = ''; }
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => hide(el.toast), kind === 'error' ? 4200 : 2600);
  }

  // Every request ends by itself: left to the browser, a connection gone silent keeps the page waiting for minutes.
  const READ_TIMEOUT = 15000;
  const WRITE_TIMEOUT = 120000; // "fetch now" answers only once the picture has been downloaded

  // Sends one request and hands the answer to read, all within timeout ms. A failure on the way there or back is
  // described in the page's language and marked passing: the same request may well work a moment later.
  async function request(path, { timeout = READ_TIMEOUT, signal, ...opts }, read) {
    const ctl = new AbortController();
    const abort = () => ctl.abort();
    if (signal && signal.aborted) abort();
    if (signal) signal.addEventListener('abort', abort);
    const timer = setTimeout(abort, timeout);
    try {
      return await read(await fetch(path, { credentials: 'same-origin', ...opts, signal: ctl.signal }));
    } catch (e) {
      throw Object.assign(new Error(t(ctl.signal.aborted ? 'err.timeout' : 'err.network')), { passing: true });
    } finally {
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', abort);
    }
  }

  // Reads are tried up to twice more when the network fails or a proxy answers in the server's place, as long as no
  // more than 8 s have passed: after that, as when a read timed out, the viewer has waited long enough. Writes never are.
  async function api(path, opts = {}) {
    const writes = !!opts.method;
    const start = Date.now();
    for (let attempt = 1; ; attempt++) {
      let error;
      try {
        const { res, text } = await request(path, { timeout: writes ? WRITE_TIMEOUT : READ_TIMEOUT, ...opts },
          async (r) => ({ res: r, text: await r.text() }));
        let body = null;
        try { body = JSON.parse(text); } catch (e) { /* not from the server: a proxy's error page */ }
        if (res.ok && body) return body;
        error = Object.assign(new Error(body ? errorText(body) || t('err.unavailable') : t('err.unavailable')),
          { status: res.status, passing: !body && (res.ok || res.status >= 502) });
      } catch (e) { error = e; }
      if (writes || !error.passing || attempt === 3 || !navigator.onLine || (opts.signal && opts.signal.aborted) || Date.now() - start > 8000) throw error;
      await new Promise((resolve) => {
        setTimeout(resolve, 800 * attempt ** 2);
        if (opts.signal) opts.signal.addEventListener('abort', resolve, { once: true });
      });
      if (opts.signal && opts.signal.aborted) throw error;
    }
  }

  // The server's message is Chinese; known codes are shown in the page's language instead.
  function errorText(body) {
    const key = 'err.' + body.code;
    return body.code && t(key) !== key ? t(key, { n: state.guestLimit }) : body.error;
  }

  function download(href, filename = '') {
    const a = document.createElement('a');
    a.href = href;
    a.download = filename;
    a.dataset.checked = ''; // already checked; the click below must not be checked again
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  // A file that is gone, or an archive the server refuses, would leave the browser saving the error as a file.
  // Downloads ask first: HEAD for a single file, ?check for an archive, which validates without streaming it.
  // Asking again while the answer is on its way is ignored, or a slow network would start the same download twice.
  const asking = new Set();
  async function preflight(url, opts) {
    if (asking.has(url)) return false;
    asking.add(url);
    busy(true);
    try {
      const { res, body } = await request(url, { timeout: 30000, ...opts },
        async (r) => ({ res: r, body: r.ok ? null : await r.json().catch(() => ({})) }));
      if (res.ok) return true;
      if (res.status === 401) { handleAuthError(res); return false; }
      toast(errorText(body) || t(res.status === 404 ? 'err.image_not_found' : 'download.failed'), 'error');
    } catch (e) {
      toast(t('download.failed'), 'error');
    } finally {
      asking.delete(url);
      busy(false);
    }
    return false;
  }

  async function downloadFile(href, filename) {
    const ok = await preflight(href, { method: 'HEAD' });
    if (ok) download(href, filename);
    return ok;
  }

  // Posted as a form, since a large selection outgrows a URL; the attachment downloads without leaving the page.
  async function downloadZip(names) {
    const action = boardURL('/download/zip');
    if (!(await preflight(action + '&check=1', { method: 'POST', body: new URLSearchParams(names.map((n) => ['f', n])) }))) return false;
    const form = document.createElement('form');
    form.method = 'post';
    form.action = action;
    form.hidden = true;
    for (const n of names) form.append(Object.assign(document.createElement('input'), { type: 'hidden', name: 'f', value: n }));
    document.body.appendChild(form);
    form.submit();
    form.remove();
    return true;
  }

  // navigator.clipboard needs a secure context; plain-http deployments fall back to execCommand.
  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch (e) {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.cssText = 'position:fixed;opacity:0;pointer-events:none';
      el.lb.appendChild(ta);
      ta.select();
      let ok = false;
      try { ok = document.execCommand('copy'); } catch (err) { /* unsupported */ }
      ta.remove();
      return ok;
    }
  }

  // ---------- images ----------
  // Data saver or a 2G connection: the big picture stays a thumbnail, playback defaults to thumbnails and nothing is
  // fetched far ahead. Not 3G: that estimate follows round-trip time, so a far-away server alone can report it.
  const conn = navigator.connection;
  const saveData = !!conn && (conn.saveData || /2g/.test(conn.effectiveType || ''));
  // Fetches src into the browser cache without decoding it; an <img> asking for it later gets it from there.
  const prefetch = (src, signal) => fetch(src, { priority: 'low', signal }).then((r) => r.blob());
  function imageDone(img, failed) {
    img.classList.add('loaded');
    const box = img.closest('.tile-open');
    if (!box) return;
    box.classList.add('ready');
    box.classList.toggle('failed', failed);
    if (failed) box.dataset.failed = t('tile.failed');
    else thumbsSeen.add(img.getAttribute('src'));
  }
  // A picture on the page that fails is asked for twice more before it counts as failed; recover() tries once again.
  const imageTries = new WeakMap(); // img -> { src, n }
  function retryImage(img) {
    const src = img.getAttribute('src');
    const last = imageTries.get(img);
    const n = last && last.src === src ? last.n + 1 : 1;
    if (!src || n > 2 || !navigator.onLine) return false;
    imageTries.set(img, { src, n });
    setTimeout(() => { if (img.isConnected && img.getAttribute('src') === src) img.src = src; }, 1000 * n * n);
    return true;
  }
  // A picture loading off screen, to be shown once it can appear whole. done resolves to whether it arrived; drop
  // ends a download no longer wanted, since on a slow network it would hold up the one that is.
  function offscreen(src, priority) {
    const img = new Image();
    img.fetchPriority = priority;
    img.src = src;
    return {
      src,
      done: img.decode().then(() => true, () => img.complete && img.naturalWidth > 0),
      drop: () => img.removeAttribute('src'),
    };
  }
  document.addEventListener('load', (e) => { if (e.target.tagName === 'IMG') imageDone(e.target, false); }, true);
  document.addEventListener('error', (e) => { if (e.target.tagName === 'IMG' && !retryImage(e.target)) imageDone(e.target, true); }, true);
  // Cached images show at once instead of fading in again on every re-render.
  function markCached(root) {
    root.querySelectorAll('img:not(.loaded)').forEach((img) => { if (img.complete && img.naturalWidth) imageDone(img, false); });
  }

  // ---------- data ----------
  // The address names the page (#p=), a day (#date=) or a picture (#img=), so any view can be shared or reloaded.
  function readHash() {
    const q = new URLSearchParams(location.hash.slice(1));
    const img = q.get('img') || '';
    const date = /^\d{4}-\d{2}-\d{2}$/.test(q.get('date') || '') ? q.get('date') : '';
    return { img, date, page: Math.max(1, Math.floor(Number(q.get('p'))) || 1) };
  }
  const imgHash = (name) => `#img=${encodeURIComponent(name)}`;
  // History entries name the displayed board; a clean home URL stays clean until navigation.
  function setHash(hash, push = false, entry = null) {
    history[push ? 'pushState' : 'replaceState'](entry, '', boardURL(location.pathname + location.search + hash));
    boards.query = state.board;
  }
  // Shows what the address names while nothing is on screen: on start-up and when retrying a failed load. A retried
  // picture link that failed while being restored is restored again, so its entry is kept rather than doubled.
  function followHash(retry = false) {
    if (!boards.ready) return startBoards();
    if (!state.board) { renderNoBoards(); return; }
    const link = readHash();
    if (link.img) openLinked(link.img, { restore: retry && linkFailedRestore });
    else if (link.date) goDate(link.date, false);
    else { state.page = link.page; load(); }
  }
  // The address of the page on screen.
  const pageHash = () => (state.date && state.date.page === state.page ? `#date=${state.date.key}` : state.page > 1 ? `#p=${state.page}` : '');
  // Turning pages adds history entries (push); corrections replace the current one. While the lightbox is open its
  // own entry carries #img=, and closing it puts the page back.
  function writeHash(push = false) {
    if (!lbHistory && location.hash !== pageHash()) setHash(pageHash(), push);
  }
  const viewerZone = () => {
    try { return Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch (e) { return ''; } // server time then
  };

  const onFirstPage = () => state.sort === 'desc' && state.page === 1;

  let loadSeq = 0;
  let loadCtl = null; // ends the request of a load once another one takes over
  let aim = null; // what the load under way asks for, see load
  let foreground = 0; // non-silent loads in flight; polling must not supersede one (a link being looked up, a page turn)
  // silent reloads come from polling: no skeleton, no progress bar, new tiles are highlighted.
  // Resolves true once the page is shown, false when the request failed, null when it was superseded.
  // to says what to show other than the page on screen: another page, size or sort. turn ends the day being shown, and
  // hash is what happens to the address: 'write' corrects it, 'push' adds a history entry, 'keep' leaves it alone.
  // state and the address change only once the pictures are there, so after a failure they still match the screen.
  // A load that replaces another takes over what that one asked for, unless it says otherwise.
  // around names a picture whose page to show instead; guard, when given, must still hold when the
  // answer arrives or nothing is shown.
  // date (YYYY-MM-DD in the viewer's zone) does the same for the first picture of a day.
  async function load({ scroll = false, silent = false, flip = false, around = '', date = '', guard = null, to = {} } = {}) {
    if (!state.board) { renderNoBoards(); return false; }
    const seq = ++loadSeq;
    if (loadCtl) loadCtl.abort();
    const { signal } = loadCtl = new AbortController();
    const want = { page: state.page, size: state.size, sort: state.sort, turn: false, hash: 'write', ...aim, ...to };
    // An address whose page failed to load (Back, Forward) outlives a quiet refresh of the page still on screen.
    if (silent && location.hash !== pageHash()) want.hash = 'keep';
    if (!silent) {
      aim = want;
      foreground++;
      if (!state.items.length) renderSkeleton();
      else {
        el.gallery.classList.add('stale');
        el.gallery.classList.toggle('stale-left', slideDir > 0 && !reduced());
        el.gallery.classList.toggle('stale-right', slideDir < 0 && !reduced());
      }
      busy(true);
    }
    const before = silent ? new Set(state.items.map((it) => it.name)) : null;
    const viewing = state.lbIndex >= 0 && state.items[state.lbIndex] ? state.items[state.lbIndex].name : null;
    const anchor = state.lastIndex !== null && state.items[state.lastIndex] ? state.items[state.lastIndex].name : null;
    try {
      const at = around ? `&around=${enc(around)}` : date ? `&date=${date}&tz=${enc(viewerZone())}` : '';
      const d = await api(boardURL(`/api/images?page=${want.page}&size=${want.size}&sort=${want.sort}${at}`), { signal });
      if (seq !== loadSeq || (guard && !guard())) return null;
      if (want.sort !== state.sort) store.set('sort', want.sort);
      if (want.size !== state.size) store.set('size', want.size);
      Object.assign(state, { items: d.items, total: d.total, page: d.page, size: d.size, sort: want.sort, pages: d.pages, admin: d.admin, guestLimit: d.guest_limit, task: d.task });
      if (date) state.date = { key: date, page: d.page, focus: d.focus || '' };
      // A refresh that pushed the day off this page ends the day's address; the page number takes over.
      else if (want.turn || (state.date && !state.items.some((it) => fmtDate(new Date(it.time)) === state.date.key))) state.date = null;
      checkNotices(d.notice);
      if (d.version) { el.version.textContent = 'v' + d.version; show(el.version); }
      // New pictures shift indexes; keep the shift-click anchor on the same picture.
      if (anchor) { const j = state.items.findIndex((it) => it.name === anchor); state.lastIndex = j >= 0 ? j : null; }
      if (onFirstPage()) {
        const top = d.items[0] || null;
        // Polling refreshes the overview itself; a newer picture found any other way (fetch now, a reload) must too.
        const newer = state.latest !== undefined && (top && top.name) !== (state.latest && state.latest.name);
        state.latest = top;
        hide(el.fresh);
        if (newer) loadOverview();
      }
      if (want.hash !== 'keep') writeHash(want.hash === 'push');
      olderItems.clear();
      olderGen++;
      // Keep an open lightbox on the same picture even though indexes shifted.
      let lost = false;
      if (viewing && state.lbIndex >= 0) {
        const i = state.items.findIndex((it) => it.name === viewing);
        if (i >= 0) { state.lbIndex = i; updateLightboxMeta(); renderCmp(); } // its older neighbour may have changed
        else { state.lbIndex = Math.max(0, Math.min(state.lbIndex, state.items.length - 1)); lost = true; }
      }
      render({ animate: !silent, flip: silent || flip, slide: silent ? 0 : slideDir });
      if (before && before.size) markNew(before);
      if (scroll) scrollToTop();
      // The picture left this page: step() opens the right one itself; otherwise show the nearest one.
      if (lost && !stepping) { if (state.items.length) openLightbox(state.lbIndex); else closeLightbox(); }
      maybeTour();
      return true;
    } catch (e) {
      if (seq !== loadSeq || (guard && !guard())) return null;
      if (silent) return false;
      if (!state.items.length) { renderError(e); return false; }
      toast(t('load.failed', { msg: e.message }), 'error'); // the pictures on screen stay
      return false;
    } finally {
      if (!silent) { busy(false); foreground--; }
      if (seq === loadSeq) {
        aim = null;
        slideDir = 0;
        el.gallery.classList.remove('stale', 'stale-left', 'stale-right');
        renderControls(); // the size menu shows what was picked, loaded or not
      }
      schedulePoll();
    }
  }

  let slideDir = 0; // pages slide in from the side they were reached from
  function go(page, to = {}, { flip = false } = {}) {
    leaveRoute();
    slideDir = flip ? 0 : Math.sign(page - state.page);
    state.lastIndex = null;
    return load({ scroll: true, flip: flip || slideDir === 0, to: { page, turn: true, hash: 'push', ...to } });
  }

  // Every change of route bumps this, so a day or picture still being looked up is dropped once the viewer moved on.
  let routeSeq = 0;
  let lbRestore = 0; // the routeSeq of the picture link being restored into the current entry, 0 for none
  let linking = false; // openLinked is opening the lightbox, as opposed to a click
  let linkFailedRestore = false; // the last picture link failed to load while being restored
  function leaveRoute() {
    clearLanding();
    ++routeSeq;
    if (state.lbIndex < 0) { lbHistory = false; lbRestore = 0; } // a link still being restored no longer owns the entry
  }

  // Shows the page holding a day, scrolled to its first picture.
  async function goDate(key, push = true) {
    leaveRoute();
    if (state.items.length) slideDir = 0; // keep switchBoard's slide direction when landing on a board's #date=
    const seq = routeSeq;
    state.lastIndex = null;
    const ok = await load({ date: key, guard: () => seq === routeSeq, to: { hash: push ? 'push' : 'write' } });
    // Another load on the same route (signing in or out) replaced it: show the day again.
    if (ok === null && seq === routeSeq) return goDate(key, push);
    if (!ok) return false;
    const focus = state.date && state.date.focus;
    const node = el.gallery.querySelector(`.group-title[data-date="${key}"]`)
      || (focus && el.gallery.querySelector(`.tile[data-i="${state.items.findIndex((it) => it.name === focus)}"]`));
    if (node) {
      measureBars(); // a link opened just now may get here before the toolbar has been measured
      // Further down the page a heading above it sticks under the toolbar, which is not where its pictures are.
      node.style.position = 'static';
      const y = node.getBoundingClientRect().top + scrollY;
      node.style.position = '';
      const top = y - el.bar.offsetHeight - (el.historyBar.offsetHeight - histShift) - 8;
      window.scrollTo({ top: Math.max(0, top), behavior: reduced() ? 'auto' : 'smooth' });
      replay(node, 'landed'); // near the end of the page it cannot reach the top, so it is pointed out as well
    }
    // The server lands on the nearest picture when the day has none.
    const hit = state.items.find((it) => it.name === focus);
    if (hit && fmtDate(new Date(hit.time)) !== key) toast(t('date.none'));
    return true;
  }

  // Opens the picture a link names; its page is found by around=, as when stepping across pages. restore means the
  // current history entry already names the picture (Forward into it): it is kept rather than replaced and pushed again.
  // push gives the picture an entry of its own once it is found, on top of the one left.
  async function openLinked(name, { restore = false, push = false } = {}) {
    const seq = ++routeSeq;
    if (restore) { lbHistory = true; lbBase = null; lbRestore = seq; } // keeps load() from rewriting the entry
    // Gives the entry back unless a newer restore has taken it over.
    const release = () => { if (lbRestore === seq) { lbRestore = 0; if (state.lbIndex < 0) lbHistory = false; } };
    const ok = await load({ around: name, guard: () => seq === routeSeq, to: { turn: true, hash: push ? 'keep' : 'write' } });
    if (seq !== routeSeq) { release(); return; }
    // Another load on the same route (signing in or out) replaced the lookup: look the picture up again.
    if (ok === null) return openLinked(name, { restore, push });
    linkFailedRestore = restore && !ok;
    const i = ok ? state.items.findIndex((it) => it.name === name) : -1;
    if (i < 0) {
      release();
      // The address goes back to the page shown; after a failure it is kept, for Retry or for Back and Forward.
      if (ok) { writeHash(); toast(t('err.image_not_found'), 'error'); }
      return;
    }
    if (lbRestore === seq) lbRestore = 0;
    if (push) { setHash(imgHash(name), true, { lightbox: true }); lbHistory = true; lbBase = null; }
    linking = true;
    try { openLightbox(i, 0, el.gallery.querySelector(`.tile[data-i="${i}"] .tile-open img`)); } finally { linking = false; }
  }

  // The newest pictures: page one, newest first.
  function goNewest() {
    return go(1, { sort: 'desc' });
  }

  // ---------- rendering ----------
  function renderSkeleton() {
    stopMoves();
    revealObs?.disconnect();
    el.gallery.className = `gallery view-${state.view} skeleton`;
    const n = Math.min(state.size, 12);
    el.gallery.innerHTML = `<div class="tiles">${'<figure class="tile"><div class="tile-open"></div></figure>'.repeat(n)}</div>`;
    if (onFirstPage() && !el.now.dataset.name) { el.now.hidden = false; el.now.classList.add('pending'); }
  }

  function renderError(e) {
    stopMoves();
    revealObs?.disconnect();
    el.gallery.className = 'gallery';
    el.gallery.innerHTML = `<div class="load-error"><svg class="mascot" aria-hidden="true"><use href="#mascot-oops"/></svg>
      <p>${esc(t('load.failed', { msg: e.message }))}</p>
      <button type="button" class="btn primary" data-retry><svg><use href="#i-refresh"/></svg>${t('load.retry')}</button></div>`;
    el.summary.textContent = '';
    const active = document.activeElement;
    const lost = !active || active === document.body || el.pager.contains(active);
    el.pager.innerHTML = '';
    announce(t('load.failed', { msg: e.message }), true);
    if (lost) el.gallery.querySelector('[data-retry]').focus({ preventScroll: true });
    // A hero that never got a picture must not keep shimmering above the error.
    if (!el.now.dataset.name) { el.now.classList.remove('pending'); el.now.hidden = true; }
  }

  // Tiles load as they come near the screen. The browser's own lazy loading reaches much further ahead the slower the
  // network is, so that a whole page of thumbnails would compete with what is on screen.
  const nearTiles = new IntersectionObserver((entries) => {
    for (const { target: box, isIntersecting } of entries) {
      if (!isIntersecting) continue;
      nearTiles.unobserve(box);
      const img = box.querySelector('img');
      img.src = img.dataset.src;
      img.removeAttribute('data-src');
    }
  }, { rootMargin: '600px 0px' });
  const thumbsSeen = new Set(); // thumbnails that have loaded: drawn at once when the gallery is drawn again
  let tilesRun = 0; // the gallery drawn last; an earlier one still waiting for its big picture starts nothing
  function loadTiles() {
    nearTiles.disconnect();
    const run = ++tilesRun;
    const start = () => run === tilesRun && el.gallery.querySelectorAll('img[data-src]').forEach((img) => nearTiles.observe(img.parentElement)); // an image without src may have no size
    if (el.now.hidden) start(); else afterHero(start);
  }
  // The first big picture goes before everything else: on a slow network they would all arrive late together.
  function afterHero(fn) {
    if (el.nowImg.complete) { fn(); return; }
    let ran = false;
    const once = () => { if (!ran) { ran = true; fn(); } };
    for (const type of ['load', 'error']) el.nowImg.addEventListener(type, once, { once: true });
    setTimeout(once, 4000); // it may be stuck on a dead connection
  }
  function tileHTML(it, i) {
    const d = new Date(it.time);
    const sel = state.selected.has(it.name);
    const name = esc(it.name);
    const list = state.view === 'list';
    const thumb = boardURL(`/thumb/${enc(it.name)}`);
    return `<figure class="tile${sel ? ' selected' : ''}" data-i="${i}" data-name="${name}" style="--d:${i}">
      <button type="button" class="tile-check" aria-label="${esc(t('tile.selectAt', { time: fmtFull(d) }))}" aria-pressed="${sel}"><svg><use href="#i-check"/></svg></button>
      <button type="button" class="tile-open" aria-label="${esc(t('tile.view', { time: fmtFull(d) }))}" title="${esc(fmtFull(d))}"><img decoding="async" ${thumbsSeen.has(thumb) ? 'src' : 'data-src'}="${esc(thumb)}"${it.w ? ` width="${it.w}" height="${it.h}"` : ''} alt="${esc(picAlt(d))}"></button>
      <figcaption class="tile-cap">
        <time datetime="${esc(it.time)}">${list ? fmtFull(d) : fmtTile(d)}</time>
        ${list ? `<span class="name" title="${name}">${name}</span><span class="size">${it.w ? `<span class="dims">${it.w}×${it.h} · </span>` : ''}${fmtSize(it.size)}</span>` : ''}
        <a class="tile-dl" href="${esc(boardURL(`/download/${enc(it.name)}`))}" download title="${t('tile.download')}" aria-label="${t('tile.download')}"><svg><use href="#i-download"/></svg></a>
      </figcaption>
    </figure>`;
  }

  const tilesHTML = (entries) => `<div class="tiles">${entries.map(([it, i]) => tileHTML(it, i)).join('')}</div>`;

  // The hero follows state.latest, which polling keeps current even when the gallery below is not reloaded.
  // While the reel is scrubbed it shows reel.at instead; leaving the reel returns to the newest picture.
  function renderNow() {
    const latest = onFirstPage() ? state.latest : null;
    if (latest === undefined) return; // the first page has not arrived: keep the placeholder
    const wasHidden = el.now.hidden || el.now.classList.contains('pending');
    el.now.classList.remove('pending');
    el.now.hidden = !latest;
    if (!latest) {
      if (reel.playing) reelStop();
      // Out of sight its preview gives way to the tiles; the picture is drawn afresh when it comes back.
      if (nowWaits) { nowVer++; if (nowPic) nowPic.drop(); nowWaits = false; delete el.now.dataset.name; }
      return;
    }
    const shown = (reel.at >= 0 && reel.items[reel.at]) || latest;
    const live = shown.name === latest.name;
    const d = new Date(shown.time);
    el.now.classList.toggle('past', !live);
    el.nowBadge.textContent = live ? t('now.latest') : t('now.past');
    // On phones the way back and "more" take turns in the same place; the keyboard focus goes along.
    const more = $('#now-more');
    const focused = document.activeElement;
    el.nowBack.hidden = live;
    if (!live && focused === more) el.nowBack.focus({ preventScroll: true });
    if (live && focused === el.nowBack) (more.offsetParent ? more : $('#now-zoom')).focus({ preventScroll: true });
    renderNowDay(d);
    const arrived = live && !reel.playing && !reel.dragging && !!seen.latest && seen.latest !== latest.name;
    if (live) seen.latest = latest.name;
    const nextTime = fmtHM(d), prevRoll = rolls.get(el.nowTime), prevTime = prevRoll ? prevRoll.val : el.nowTime.textContent;
    el.nowTime.dateTime = shown.time;
    el.nowTime.title = fmtFull(d);
    el.nowImg.alt = picAlt(d);
    if (arrived && !wasHidden && prevTime && prevTime !== nextTime) rollText(el.nowTime, prevTime, nextTime, 1);
    else if (!(prevRoll && prevRoll.val === nextTime && !wasHidden)) { prevRoll?.stop(); el.nowTime.textContent = nextTime; }
    el.nowAgo.dataset.ago = shown.time;
    el.nowAgo.textContent = fmtAgo(d, false); // the short form tickTimes keeps it in (no data-saved)
    const idx = reel.items.findIndex((it) => it.name === shown.name);
    const prev = idx >= 0 ? reel.items[idx - 1] : null;
    el.nowFacts.innerHTML = `
      <div><dt>${t('now.gap')}</dt><dd>${prev ? fmtGap((new Date(shown.time) - new Date(prev.time)) / 1000) : '—'}</dd></div>
      <div><dt>${t('now.dims')}</dt><dd>${shown.w ? `${shown.w}×${shown.h}` : '—'}</dd></div>
      <div><dt>${t('now.size')}</dt><dd>${fmtSize(shown.size)}</dd></div>
      <div><dt>${t('now.recent')}</dt><dd>${overview.recent === null ? '—' : t('now.recentCount', { n: overview.recent })}</dd></div>`;
    el.nowDl.href = boardURL(`/download/${enc(shown.name)}`);
    renderReelHead();
    // Playback shows frames of the chosen quality, which reelTick has already loaded and decoded. A quality change or a
    // thumbnail fallback swaps the frame of the same picture too.
    if (reel.playing && el.now.dataset.name) {
      nowVer++; // drops a preview still loading from before playback
      if (nowPic) nowPic.drop();
      nowWaits = false;
      const frame = reelSrc(shown);
      if (frame.startsWith('/thumb/')) el.now.dataset.thumb = shown.name; else delete el.now.dataset.thumb;
      if (el.now.dataset.name === shown.name && el.nowImg.getAttribute('src') === frame) return;
      el.now.dataset.name = shown.name;
      if (shown.w) { el.nowImg.width = shown.w; el.nowImg.height = shown.h; }
      el.nowImg.src = frame;
      nowShown = shown.name;
      return;
    }
    // A thumbnail shown by scrubbing or smooth playback is replaced by the preview once the picture holds still.
    const upgrade = !reel.playing && el.now.dataset.thumb === shown.name;
    if (el.now.dataset.name === shown.name && !upgrade) return;
    // Every change of picture gets a version; a preview still loading for an earlier one is dropped.
    const ver = ++nowVer;
    if (nowPic) nowPic.drop();
    const first = !el.now.dataset.name;
    const scrubbing = reel.at >= 0 || reel.playing;
    el.now.dataset.name = shown.name;
    // The first picture and scrubbing show the small thumbnail at once; the preview replaces it once decoded. On the
    // first picture the fade-in hides that swap when the preview comes straight from the cache.
    const thumb = boardURL(`/thumb/${enc(shown.name)}`);
    const src = saveData ? thumb : boardURL(`/preview/${enc(shown.name)}`);
    const swap = () => {
      if (ver !== nowVer) return;
      nowWaits = false;
      if (shown.w) { el.nowImg.width = shown.w; el.nowImg.height = shown.h; }
      el.nowImg.src = src;
      nowShown = shown.name;
      if (first || scrubbing || upgrade || !live) { markCached(el.now); checkLanding(); return; }
      replay(el.now, 'updated');
      if (!reduced()) {
        el.nowImg.animate([{ opacity: 0.3, filter: 'blur(8px)' }, { opacity: 1, filter: 'blur(0)' }], { duration: 700, easing: 'ease-out' });
      }
      // While a pill click is in flight or scrolling up, defer celebration to checkLanding() so it plays once at the top.
      if (landing) checkLanding();
      else if (arrived) celebrateNew();
    };
    if (first) {
      if (shown.w) { el.nowImg.width = shown.w; el.nowImg.height = shown.h; }
      el.nowImg.src = thumb;
      nowShown = shown.name;
    } else if (scrubbing && !upgrade) { el.nowImg.src = thumb; nowShown = shown.name; }
    // Dragging along the strip passes many pictures: the preview waits until it is let go (see endReelDrag).
    nowWaits = !reel.dragging;
    if (reel.dragging) { el.now.dataset.thumb = shown.name; return; }
    delete el.now.dataset.thumb;
    const loadPreview = () => {
      if (ver !== nowVer) return;
      nowPic = offscreen(src, 'high');
      nowPic.done.then((ok) => {
        if (ok) { swap(); return; }
        if (ver !== nowVer) return;
        // The thumbnail stands in until recover() asks for the preview again.
        nowWaits = false;
        el.now.dataset.thumb = shown.name;
        if (el.nowImg.getAttribute('src') !== thumb) el.nowImg.src = thumb;
        nowShown = shown.name;
        checkLanding();
      });
    };
    if (first) afterHero(loadPreview); else loadPreview();
  }

  // ---------- reel: the last 24 hours as a heat strip, oldest on the left ----------
  const overview = { recent: null, first: '', days: new Map(), failed: false }; // days: YYYY-MM-DD -> { count }
  let nowVer = 0; // see renderNow
  let nowPic = null; // the preview loading for the big picture
  let nowWaits = false; // that preview, or its turn to load, is still to come
  let nowShown = ''; // picture currently assigned to el.nowImg.src
  const REEL_SPEEDS = [0.5, 1, 2, 4];
  const REEL_FRAME = 140; // ms per picture at 1×
  // Playback quality: the 480px thumbnail, the 1600px preview (default) or the original file. Larger frames take
  // longer to arrive, so more of them are loaded ahead.
  const REEL_QUALITY = { thumb: { path: '/thumb/', ahead: 3 }, preview: { path: '/preview/', ahead: 6 }, original: { path: '/img/', ahead: 4 } };
  // Beyond those, about this much playback is downloaded (not decoded) ahead, so fast speeds do not outrun the network;
  // a few at a time, so starting playback does not fire a burst of requests.
  const REEL_FETCH_MS = 3000;
  const REEL_FETCH_MAX = 40;
  const REEL_FETCH_PARALLEL = 3;
  const REEL_FRAME_TIMEOUT = 15000; // a frame that takes longer counts as failed, so its thumbnail shows instead
  const reelDefault = saveData ? 'thumb' : 'preview';
  const reel = {
    items: [], times: [], heat: [], at: -1, playing: false, timer: 0, dragging: false, resume: false, from: 0, to: 0,
    speed: REEL_SPEEDS.includes(+store.get('reelSpeed')) ? +store.get('reelSpeed') : 1,
    quality: store.get('reelQuality', reelDefault) in REEL_QUALITY ? store.get('reelQuality', reelDefault) : reelDefault,
    loop: store.get('reelLoop') === '1',
    timed: store.get('reelTimed') === '1', // space pictures by their real gaps instead of evenly
    run: 0, // bumped whenever playback stops or restarts, so a frame still loading cannot advance an old run
    frames: new Map(), // src -> promise settled once that frame is decoded or failed
    failed: new Set(), // frame URLs that did not load; playback shows that picture's thumbnail instead
    fetches: new Map(), // src -> AbortController while downloading ahead, null once done
    fetchWant: [], // frames to download ahead, nearest first
    warm: null, // AbortController of the strip's thumbnails, fetched once per board
    misses: 0, // pictures in a row of which nothing loaded, not even the thumbnail
    warming: null, // the frames reelWarm is loading one by one; replaced or cleared to end that run
  };
  let overviewSeq = 0;
  async function loadOverview() {
    if (!state.board) return;
    const seq = ++overviewSeq;
    overview.failed = false;
    try {
      const tz = viewerZone();
      const o = await api(boardURL(`/api/overview${tz ? `?tz=${enc(tz)}` : ''}`));
      if (seq !== overviewSeq) return; // a later request is on its way; an older answer must not overwrite it
      // A rolling 24 hours (the reel's window) rather than since midnight, so the count does not drop to zero
      // overnight; the server's heat counts are not capped like the recent pictures.
      overview.recent = o.heat ? o.heat.reduce((a, b) => a + b, 0) : o.recent.length;
      overview.first = validTime(o.first) ? o.first : '';
      overview.days = new Map(o.days.map((x) => [x.date, x]));
      // The window slides as pictures arrive, so a held or playing position is found again by name; once it has slid
      // out, the oldest picture left is the nearest.
      const held = reel.at >= 0 ? reel.items[reel.at].name : '';
      reel.items = o.recent.slice().reverse();
      reel.times = reel.items.map((it) => new Date(it.time).getTime());
      // Saves per slice of the whole 24 hours, counted by the server past the cap on recent pictures.
      reel.heat = o.heat || [];
      if (held) {
        reel.at = reel.items.findIndex((it) => it.name === held);
        if (reel.at < 0) reel.at = 0;
      }
      reel.to = o.recent.length ? new Date(o.last).getTime() : 0;
      reel.from = reel.to - 864e5;
      renderReel();
      renderOverview();
      maybeTour();
    } catch (e) { if (seq === overviewSeq) overview.failed = true; } // the reel is optional; recover() asks again
  }
  const reelX = (ms) => (ms - reel.from) / (reel.to - reel.from);
  const reelPct = (ms) => `${(Math.max(0, Math.min(1, reelX(ms))) * 100).toFixed(3)}%`;
  function renderReel() {
    el.reel.hidden = reel.items.length < 2;
    // A refresh can leave too few pictures to replay; playback must not carry on behind the hidden bar.
    if (el.reel.hidden) { reelStop(); reel.at = -1; return; }
    el.reelTrack.setAttribute('aria-valuemax', reel.items.length - 1);
    // One hard-edged gradient stop per slice; the square root keeps a lone save visible beside a busy hour.
    const counts = reel.heat;
    const peak = Math.max(1, ...counts);
    const w = 100 / counts.length;
    el.reelHeat.style.backgroundImage = !counts.length ? '' : `linear-gradient(to right, ${counts.map((c, i) => {
      const color = c ? `color-mix(in srgb, var(--pigment) ${Math.round(25 + 75 * Math.sqrt(c / peak))}%, transparent)` : 'transparent';
      return `${color} ${(i * w).toFixed(3)}% ${((i + 1) * w).toFixed(3)}%`;
    }).join(', ')})`;
    el.reelSpeed.value = String(reel.speed);
    el.reelQuality.value = reel.quality;
    el.reelLoop.setAttribute('aria-pressed', String(reel.loop));
    el.reelTimed.setAttribute('aria-pressed', String(reel.timed));
  }
  function renderReelHead() {
    const i = reel.at >= 0 ? reel.at : reel.items.length - 1;
    const it = reel.items[i];
    el.nowPrev.disabled = !it || i <= 0;
    el.nowNext.disabled = !it || i >= reel.items.length - 1;
    if (!it) return;
    const x = reelPct(reel.times[i]);
    el.reelHead.style.left = x;
    el.reelFill.style.width = x;
    el.reelPos.textContent = `${fmtStamp(new Date(it.time))} · ${i + 1}/${reel.items.length}`;
    el.reelTrack.setAttribute('aria-valuenow', i);
    el.reelTrack.setAttribute('aria-valuetext', fmtFull(new Date(it.time)));
  }
  function reelSeek(i) {
    i = Math.max(0, Math.min(reel.items.length - 1, i));
    reel.at = i === reel.items.length - 1 && !reel.playing ? -1 : i;
    renderNow();
  }
  function reelNearest(clientX) {
    const r = el.reelTrack.getBoundingClientRect();
    const ms = reel.from + ((clientX - r.left) / r.width) * (reel.to - reel.from);
    let best = 0;
    reel.times.forEach((t, i) => { if (Math.abs(t - ms) < Math.abs(reel.times[best] - ms)) best = i; });
    return best;
  }
  function reelStop() {
    clearTimeout(reel.timer);
    reel.run++;
    setReelBuffering(false);
    reelForget();
    reel.playing = false;
    el.reelPlay.setAttribute('aria-pressed', 'false');
    el.reelPlay.querySelector('use').setAttribute('href', '#i-play');
  }
  // Failures are kept per URL, so one at another quality never downgrades the frame chosen now.
  function reelSrc(it) {
    const src = boardURL(REEL_QUALITY[reel.quality].path + enc(it.name));
    return reel.failed.has(src) ? boardURL(`/thumb/${enc(it.name)}`) : src;
  }

  // Loads and decodes the frame of picture it once. A failed frame falls back to the thumbnail, unless its load was
  // cancelled meanwhile (see reelForget), which ends it there. Resolves to whether there is anything to show.
  function reelFrame(it) {
    if (!it) return Promise.resolve(true);
    const src = reelSrc(it);
    let entry = reel.frames.get(src);
    if (!entry) {
      const img = new Image();
      img.src = src;
      entry = { img };
      const own = entry;
      // Another source ends the download and fails decode(); removing src would leave it pending for good.
      const late = setTimeout(() => { img.src = 'data:,'; }, REEL_FRAME_TIMEOUT);
      entry.done = img.decode().then(() => { clearTimeout(late); return true; }, () => {
        clearTimeout(late);
        own.failed = true;
        if (reel.frames.get(src) !== own || src.startsWith('/thumb/')) return false;
        reel.failed.add(src);
        return reelFrame(it);
      });
      reel.frames.set(src, entry);
    }
    return entry.done;
  }

  // Frames that could not be loaded are asked for again: once the network is back, and each time round a loop.
  function reelRetry() {
    reel.failed.clear();
    for (const [src, entry] of reel.frames) if (entry.failed) reel.frames.delete(src);
  }

  // Lets go of the frames not in keep (all of them without it). A frame still downloading finishes into the browser
  // cache first, since playback usually resumes; cancel aborts it instead (removing src aborts the download).
  function reelForget(keep, cancel = false) {
    for (const [src, entry] of reel.frames) {
      if (keep && keep.has(src)) continue;
      reel.frames.delete(src);
      if (cancel || entry.img.complete) entry.img.removeAttribute('src');
      else entry.done.then(() => entry.img.removeAttribute('src'));
    }
    if (!keep) {
      reel.warming = null;
      reelFetch(-1, cancel);
    }
  }

  // Downloads the frames after i covering REEL_FETCH_MS of playback at the current speed into the browser cache,
  // nearest first. i < 0 starts no more; the downloads under way finish unless cancel aborts them.
  function reelFetch(i, cancel = false) {
    const want = [];
    const n = reel.items.length;
    const count = i < 0 || saveData ? 0 : Math.min(REEL_FETCH_MAX, Math.ceil((REEL_FETCH_MS * reel.speed) / REEL_FRAME));
    for (let k = 1; k <= count; k++) {
      const j = reel.loop ? (i + k) % n : i + k;
      if (j >= n) break;
      want.push(reelSrc(reel.items[j]));
    }
    reel.fetchWant = want;
    for (const [src, ctl] of reel.fetches) {
      if (ctl && cancel) ctl.abort();
      if ((ctl && cancel) || (!ctl && !want.includes(src))) reel.fetches.delete(src);
    }
    reelPump();
  }
  // Keeps up to REEL_FETCH_PARALLEL of the wanted downloads going; a failed one is not retried here, its frame falls
  // back to the thumbnail when it is shown.
  function reelPump() {
    let busy = [...reel.fetches.values()].filter(Boolean).length;
    for (const src of reel.fetchWant) {
      if (busy >= REEL_FETCH_PARALLEL) break;
      if (reel.fetches.has(src) || reel.frames.has(src)) continue;
      const ctl = new AbortController();
      reel.fetches.set(src, ctl);
      busy++;
      prefetch(src, ctl.signal).catch(() => {}).then(() => {
        if (reel.fetches.get(src) !== ctl) return; // cancelled meanwhile
        reel.fetches.set(src, null);
        reelPump();
      });
    }
  }

  // The first time the strip is used, the thumbnails around the picture shown (at most 50) are fetched a few at a
  // time, so scrubbing and the hover preview there show at once.
  function warmReelThumbs() {
    if (reel.warm || saveData || el.reel.hidden) return;
    const { signal } = reel.warm = new AbortController();
    const at = reel.at >= 0 ? reel.at : reel.items.length - 1;
    const from = Math.max(0, Math.min(at - 25, reel.items.length - 50));
    const queue = reel.items.slice(from, from + 50).map((it) => boardURL(`/thumb/${enc(it.name)}`));
    const next = () => { const src = queue.shift(); if (src && !signal.aborted) prefetch(src, signal).catch(() => {}).finally(next); };
    for (let k = 0; k < 3; k++) next();
  }

  // Keeps the frames from i to i + ahead loading (wrapping round when looping) and lets go of the rest, so the decoded
  // images held stay few even for originals. They load one after another, the frame due first at once, while
  // reelFetch downloads the ones after it; a later call takes over from one still under way.
  function reelWarm(i) {
    const n = reel.items.length;
    const keep = new Set();
    const queue = [];
    for (let k = 0; k <= REEL_QUALITY[reel.quality].ahead; k++) {
      const j = reel.loop ? (i + k) % n : i + k;
      if (j >= n) break;
      keep.add(reelSrc(reel.items[j]));
      queue.push(reel.items[j]);
    }
    reelForget(keep);
    reel.warming = keep;
    reelFetch(i);
    const next = () => { const it = queue.shift(); if (it && reel.warming === keep) reelFrame(it).then(next); };
    next();
  }

  let reelBufferTimer = 0;
  function setReelBuffering(on) {
    clearTimeout(reelBufferTimer);
    el.reel.classList.toggle('buffering', on);
    if (on) el.reelPlay.setAttribute('aria-busy', 'true'); else el.reelPlay.removeAttribute('aria-busy');
  }

  // Slow networks pause playback (showing the buffering ring) instead of skipping frames: a frame's time starts once
  // it has been decoded, and the next frame shows only when its time is up and it has been decoded as well. The step
  // after is read from reel.at when it is due, so a refreshed window or a speed change applies to it.
  function reelTick(i) {
    if (!reel.playing) return;
    reelSeek(i);
    if (!reel.at) reelRetry();
    reelWarm(reel.at);
    const last = reel.items.length - 1;
    if (reel.at >= last && !reel.loop) { reelPause(); return; }
    const run = reel.run;
    const live = () => run === reel.run && reel.playing;
    // Linger on the newest picture before starting over. Timed playback spaces pictures by their real gaps, scaled
    // so the whole window takes as long as it does at one frame time per picture.
    const gap = () => Math.max(30, ((reel.times[reel.at + 1] - reel.times[reel.at]) / (reel.to - reel.from)) * reel.items.length * REEL_FRAME);
    const wait = reel.at < last ? (reel.timed ? gap() : REEL_FRAME) / reel.speed : 1200;
    // Only a step clearly longer than its frame time shows the ring, so it does not flicker on fast connections.
    clearTimeout(reelBufferTimer);
    reelBufferTimer = setTimeout(() => { if (live()) setReelBuffering(true); }, wait + 200);
    const cur = reel.items[reel.at];
    reelFrame(cur).then((ok) => {
      if (!live()) return;
      // Without a network the frames fail at once; playback stops rather than race through broken pictures.
      reel.misses = ok ? 0 : reel.misses + 1;
      if (reel.misses >= 3) {
        reelPause();
        reelForget(null, true); // downloads stuck on a dead connection would hold up the next playback
        toast(t('load.failedLater'), 'error');
        return;
      }
      // A refresh that dropped this picture moved reel.at to another one, which has to be waited for in turn.
      if (reel.items[reel.at]?.name !== cur.name) { reelTick(reel.at); return; }
      renderNow(); // shows the thumbnail if the frame fell back to it
      const due = new Promise((resolve) => { reel.timer = setTimeout(resolve, wait); });
      const n = reel.items.length;
      reelAdvance(cur, reel.items[reel.at < n - 1 ? reel.at + 1 : 0], due, live);
    });
  }

  // Shows target once it has been decoded and due has passed. When the wait is over but a refresh changed the
  // pictures around cur, or looping was turned off on the newest picture, playback carries on from where reel.at
  // stands instead.
  function reelAdvance(cur, target, due, live) {
    Promise.all([due, reelFrame(target)]).then(() => {
      if (!live()) return;
      const n = reel.items.length;
      const next = reel.at < n - 1 ? reel.at + 1 : 0;
      if (reel.items[reel.at]?.name !== cur.name || reel.items[next]?.name !== target.name || (next === 0 && !reel.loop)) {
        reelTick(reel.at);
        return;
      }
      setReelBuffering(false);
      reelTick(next);
    });
  }
  function reelStart(from) {
    if (reel.items.length < 2) return; // a refresh during a drag can leave nothing to replay

    clearTimeout(reel.timer);
    reel.run++;
    setReelBuffering(false);
    reel.playing = true;
    reel.misses = 0;
    el.reelPlay.setAttribute('aria-pressed', 'true');
    el.reelPlay.querySelector('use').setAttribute('href', '#i-pause');
    reelTick(from);
  }
  // Stopping on the newest picture counts as being back at the latest.
  function reelPause() {
    reelStop();
    reelSeek(reel.at >= 0 ? reel.at : reel.items.length - 1);
  }
  // From the newest picture playback starts over; elsewhere it carries on from where it stands.
  const reelFrom = () => (reel.at >= 0 && reel.at < reel.items.length - 1 ? reel.at : 0);
  function reelPlay() {
    // During a drag the press only decides whether playback carries on after the release.
    if (reel.dragging) { reel.resume = !reel.resume; return; }
    if (reel.playing) reelPause(); else reelStart(reelFrom());
  }
  function reelToLatest() {
    reelStop();
    reelSeek(reel.items.length - 1);
  }
  function setReelSpeed(v) {
    reel.speed = v;
    el.reelSpeed.value = String(v);
    store.set('reelSpeed', v);
  }
  // A new quality applies from the next frame; playback that is running warms the new frames from where it stands.
  function setReelQuality(v) {
    if (!(v in REEL_QUALITY)) return;
    reel.quality = v;
    el.reelQuality.value = v;
    store.set('reelQuality', v);
    reelForget(null, true); // frames of the old quality are no longer wanted
    if (reel.playing) reelStart(reel.at >= 0 ? reel.at : 0);
  }
  function stepReelSpeed(d) {
    const i = REEL_SPEEDS.indexOf(reel.speed) + d;
    if (i >= 0 && i < REEL_SPEEDS.length) setReelSpeed(REEL_SPEEDS[i]);
  }
  // The tip previews any point of the strip without moving the big picture.
  function reelTip(i) {
    const it = reel.items[i];
    const img = el.reelTip.querySelector('img');
    const src = boardURL(`/thumb/${enc(it.name)}`);
    if (img.getAttribute('src') !== src) img.src = src;
    const time = el.reelTip.querySelector('time');
    time.dateTime = it.time;
    time.textContent = fmtStamp(new Date(it.time));
    el.reelTip.hidden = false;
    // Near either end the tip slides inward instead of hanging past the strip.
    const w = el.reelTrack.clientWidth;
    const half = el.reelTip.offsetWidth / 2;
    el.reelTip.style.left = `${Math.max(half, Math.min(w - half, reelX(reel.times[i]) * w))}px`;
  }
  const hideReelTip = () => { el.reelTip.hidden = true; };
  // Only a press moves the picture: click a point, or hold and drag along the strip. Hovering only previews.
  el.reelTrack.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    reel.resume = reel.playing;
    reelStop();
    reel.dragging = true;
    el.reel.classList.add('dragging');
    el.reelTrack.setPointerCapture(e.pointerId);
    const i = reelNearest(e.clientX);
    reelSeek(i);
    reelTip(i);
  });
  el.reelTrack.addEventListener('pointermove', (e) => {
    if (!reel.dragging && e.pointerType !== 'mouse') return;
    const i = reelNearest(e.clientX);
    if (reel.dragging) reelSeek(i);
    reelTip(i);
  });
  // Releasing a drag that interrupted playback carries on from the new spot; at the newest picture only a loop
  // starts over.
  const endReelDrag = (e) => {
    if (!reel.dragging) return;
    reel.dragging = false;
    el.reel.classList.remove('dragging');
    if (e.pointerType !== 'mouse') hideReelTip();
    if (reel.resume && (reel.at >= 0 || reel.loop)) reelStart(reelFrom());
    else renderNow(); // the sharp picture, left out while dragging
  };
  // A capture can also end without a pointerup, for example when the reel is hidden mid-drag.
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) el.reelTrack.addEventListener(type, endReelDrag);
  el.reelTrack.addEventListener('pointerleave', () => { if (!reel.dragging) hideReelTip(); });
  el.reelTrack.addEventListener('keydown', (e) => {
    if (e.key === ' ') { e.preventDefault(); e.stopPropagation(); reelPlay(); return; }
    const cur = reel.at >= 0 ? reel.at : reel.items.length - 1;
    const step = { ArrowLeft: -1, ArrowRight: 1, Home: -cur, End: reel.items.length }[e.key];
    if (step === undefined) return;
    e.preventDefault();
    e.stopPropagation();
    reelStop();
    reelSeek(cur + step);
  });
  el.reelPlay.addEventListener('click', reelPlay);
  // Resting on or tabbing to the play button loads the first frame and starts downloading the next ones; passing over
  // it loads nothing, and leaving it without playing ends those downloads.
  let reelIntentTimer = 0;
  const reelIntent = (on) => () => {
    clearTimeout(reelIntentTimer);
    if (reel.playing || reel.dragging) return;
    if (!on) { reelForget(null, true); return; }
    reelIntentTimer = setTimeout(() => {
      if (reel.playing || reel.dragging) return;
      const from = reelFrom();
      reelFrame(reel.items[from]);
      reelFetch(from);
    }, 150);
  };
  el.reelPlay.addEventListener('pointerenter', reelIntent(true));
  el.reelPlay.addEventListener('focus', reelIntent(true));
  el.reelPlay.addEventListener('pointerleave', reelIntent(false));
  el.reelPlay.addEventListener('blur', reelIntent(false));
  let reelWarmTimer = 0;
  el.reelTrack.addEventListener('pointerenter', () => { reelWarmTimer = setTimeout(warmReelThumbs, 150); });
  el.reelTrack.addEventListener('pointerleave', () => clearTimeout(reelWarmTimer));
  for (const type of ['pointerdown', 'focus']) el.reelTrack.addEventListener(type, warmReelThumbs);
  el.reelSpeed.addEventListener('change', () => setReelSpeed(+el.reelSpeed.value));
  el.reelQuality.addEventListener('change', () => setReelQuality(el.reelQuality.value));
  el.reelLoop.addEventListener('click', () => {
    reel.loop = !reel.loop;
    el.reelLoop.setAttribute('aria-pressed', String(reel.loop));
    store.set('reelLoop', reel.loop ? '1' : '0');
    toast(t(reel.loop ? 'reel.loopOn' : 'reel.loopOff'));
  });
  el.reelTimed.addEventListener('click', () => {
    reel.timed = !reel.timed;
    el.reelTimed.setAttribute('aria-pressed', String(reel.timed));
    store.set('reelTimed', reel.timed ? '1' : '0');
    toast(t(reel.timed ? 'reel.timedOn' : 'reel.timedOff'));
  });
  // Side buttons step through the same 24 hours as the reel; the newest picture is the last step.
  function nowStep(d) {
    if (reel.items.length < 2) return;
    reelStop();
    reelSeek((reel.at >= 0 ? reel.at : reel.items.length - 1) + d);
  }
  el.nowPrev.addEventListener('click', () => nowStep(-1));
  el.nowNext.addEventListener('click', () => nowStep(1));
  // A mouse near either edge of the picture reveals that side's button; touch screens always show them.
  el.nowView.addEventListener('pointermove', (e) => {
    if (e.pointerType !== 'mouse') return;
    const r = el.nowView.getBoundingClientRect();
    const zone = Math.min(160, r.width * 0.22);
    el.nowView.classList.toggle('near-prev', e.clientX - r.left < zone);
    el.nowView.classList.toggle('near-next', r.right - e.clientX < zone);
  });
  el.nowView.addEventListener('pointerleave', () => el.nowView.classList.remove('near-prev', 'near-next'));
  el.nowBack.addEventListener('click', reelToLatest);

  function failCardHTML(task, guestKey) {
    if (!state.admin) {
      return `<p class="now-warn-title"><svg aria-hidden="true"><use href="#i-alert"/></svg>${esc(t(guestKey))}</p>`;
    }
    const key = `fail.${task.code}`;
    return `<p class="now-warn-title"><svg aria-hidden="true"><use href="#i-alert"/></svg>${esc(t('fail.title', { n: task.failures }))}</p>
      <p>${esc(t(key) !== key ? t(key) : t('fail.other'))}</p>
      <a class="linkish" href="/admin#boards/${encodeURIComponent(state.board)}/history">${esc(t('fail.details'))}</a>`;
  }

  const failCardMarkup = new WeakMap();

  function setFailCard(node, task, guestKey, show) {
    const focused = node.contains(document.activeElement);
    node.hidden = !show;
    if (!show) {
      if (failCardMarkup.has(node)) {
        node.innerHTML = '';
        failCardMarkup.delete(node);
      }
      return;
    }
    const html = failCardHTML(task, guestKey);
    if (failCardMarkup.get(node) !== html) {
      failCardMarkup.set(node, html);
      node.innerHTML = html;
      if (focused) node.querySelector('a')?.focus({ preventScroll: true });
    }
  }

  // Repeated failures mean the picture may be out of date. Guests are told just that; admins get the reason and a
  // link to the run history in the admin console.
  function renderFail(task) {
    const failing = !!task && task.result === 'error' && task.failures > 0;
    setFailCard(el.nowWarn, task, 'fail.guest', failing);
    renderEmpty();
  }

  function renderEmpty() {
    const title = el.empty.querySelector('.empty-title');
    title.textContent = t(state.board ? 'empty.title' : 'board.empty');
    title.dataset.i18n = state.board ? 'empty.title' : 'board.empty';
    const task = state.task;
    const sync = task ? taskState(task) : '';
    const paused = !!state.board && sync === 'paused';
    const failing = !!state.board && !!task && sync === 'syncing' && task.result === 'error' && task.failures > 0;
    el.emptyText.hidden = !state.board || failing;
    if (state.board && !failing) {
      const textKey = paused ? 'empty.paused' : 'empty.text';
      el.emptyText.textContent = t(textKey);
      el.emptyText.dataset.i18n = textKey;
    }
    setFailCard(el.emptyWarn, task, 'fail.guestEmpty', failing);
    const showAdmin = state.admin && (!state.board || paused);
    el.emptyAdmin.hidden = !showAdmin;
    if (showAdmin) {
      const link = el.emptyAdmin.querySelector('a');
      const linkKey = state.board ? 'empty.manage' : 'board.manage';
      link.href = state.board ? `/admin#boards/${encodeURIComponent(state.board)}` : '/admin';
      link.textContent = t(linkKey);
      link.dataset.i18n = linkKey;
    }
  }

  function renderTask() {
    const task = state.task;
    renderFail(task);
    renderAcct();
    el.task.hidden = !task;
    if (!task) return;
    const at = validTime(task.last_fetched) ? new Date(task.last_fetched) : null;
    // Next run and retry only matter while the board is inside its sync window and not paused.
    const sync = taskState(task);
    const active = sync === 'syncing';
    const next = active && validTime(task.next_run) ? task.next_run : '';
    const retry = active && backingOff(task) ? task.retry_at : '';
    el.task.classList.toggle('paused', !active);
    el.task.innerHTML = `<dt>${t('task.title')}</dt><dd><span class="task-state"><span class="task-dot" aria-hidden="true"></span>${t(active ? 'task.running' : sync === 'paused' ? 'task.paused' : `board.${sync}`)}</span></dd>
      <dt>${t('task.lastFetched')}</dt><dd title="${at ? esc(fmtFull(at)) : t('task.none')}">${at ? `<span data-ago="${esc(task.last_fetched)}">${fmtAgo(at, false)}</span>` : t('task.none')}</dd>
      ${retry ? `<dt>${t('task.retry')}</dt><dd title="${esc(fmtFull(new Date(retry)))}"><span data-until="${esc(retry)}">${fmtUntil(new Date(retry))}</span></dd>`
    : next ? `<dt>${t('task.next')}</dt><dd title="${esc(fmtFull(new Date(next)))}"><span data-until="${esc(next)}">${fmtUntil(new Date(next))}</span></dd>` : ''}`;
  }

  // paused, pending (before sync_from), ended (after sync_until) or syncing; older responses only carry paused.
  function taskState(task) {
    return ['paused', 'pending', 'ended', 'syncing'].includes(task.state) ? task.state : task.paused ? 'paused' : 'syncing';
  }
  // After repeated failures scheduled runs before retry_at are skipped (the server allows 2 s of slack), so the next
  // scheduled run is not the next attempt.
  function backingOff(task) {
    return validTime(task.retry_at) && validTime(task.next_run) && new Date(task.retry_at) - 2000 > new Date(task.next_run);
  }

  function renderSummary() {
    el.empty.hidden = state.total > 0;
    renderEmpty();
    el.summary.hidden = state.total === 0;
    const from = (state.page - 1) * state.size + 1;
    const to = from + state.items.length - 1;
    const since = overview.first ? new Date(overview.first) : null;
    const prevTotal = seen.total, prevStrong = el.summary.firstElementChild, active = prevStrong && rolls.get(prevStrong);
    seen.total = state.total;
    const num = state.total ? fmtNum(state.total) : '';
    const rest = state.total ? ` ${t('summary.images', { n: state.total })}${since ? `<span>${t('summary.since', { date: fmtMonthDay(since) })}</span>` : ''}${state.pages > 1 ? `<span>${t('summary.range', { from: fmtNum(from), to: fmtNum(to) })}</span>` : ''}` : '';
    // Keep a rolling <strong> connected when loadOverview() refreshes the suffix right after load().
    if (active && active.val === num) { while (prevStrong.nextSibling) prevStrong.nextSibling.remove(); prevStrong.insertAdjacentHTML('afterend', rest); return; }
    active?.stop();
    el.summary.innerHTML = state.total ? `<strong>${num}</strong>${rest}` : '';
    if (prevStrong && prevTotal > 0 && state.total > 0 && state.total !== prevTotal) rollText(el.summary.firstElementChild, fmtNum(prevTotal), num, state.total - prevTotal);
  }

  // A day can run across pages: the header gives the whole day's count and this page's share of it.
  function dayCount(key, n) {
    const total = (overview.days.get(key) || { count: 0 }).count;
    return total > n ? t('day.pageOfTotal', { n: fmtNum(n), total: fmtNum(total) }) : t('day.count', { n: fmtNum(n) });
  }

  // New overview data only changes the hero, the summary and the day headers; the tiles stay as they are.
  function renderOverview() {
    renderNow();
    if (!state.items.length || el.gallery.matches('.skeleton') || el.gallery.querySelector('.load-error')) return;
    renderSummary();
    el.gallery.querySelectorAll('.group-title').forEach((h) => {
      const c = h.querySelector('.gt-count');
      const text = dayCount(h.dataset.date, Number(h.dataset.to) - Number(h.dataset.from) + 1);
      if (c.textContent !== text) c.textContent = text;
    });
  }

  // slide is the direction a new page or board arrives from; flip moves surviving cards across layout changes.
  function render({ animate = false, slide = 0, flip = false } = {}) {
    clearTilt(true);
    revealObs?.disconnect();
    const key = `${state.board}|${state.page}`;
    if (key !== revealKey) { revealKey = key; seenTiles.clear(); }
    const canMove = !reduced() && state.lbIndex < 0;
    const useSlide = canMove && !!slide;
    const exitSnap = useSlide ? captureSlideExit() : null;
    const flipSnap = canMove && !useSlide && flip ? captureFlip() : null;
    stopMoves();
    // Also true after renderSkeleton() unhid #now with .pending during a board switch.
    const nowFresh = el.now.hidden || el.now.classList.contains('pending');
    el.gallery.style.setProperty('--sx', `${slide * 28}px`);
    renderTask();
    renderNow();
    renderSummary();
    // Avoid stacking CSS .animate tile-in on top of FLIP or directional slide transitions.
    el.gallery.className = `gallery view-${state.view}${selecting() ? ' selecting' : ''}${animate && !useSlide && !flipSnap ? ' animate' : ''}`;
    // Grid tiles follow the page's typical aspect ratio (magma canvases are 16:9).
    const ratios = state.items.filter((it) => it.w).map((it) => it.w / it.h).sort((x, y) => x - y);
    const ratio = ratios.length ? ratios[ratios.length >> 1] : 1;
    el.gallery.style.setProperty('--tile-ratio', Math.min(Math.max(ratio, 0.6), 2).toFixed(3));
    if (!state.group) {
      el.gallery.innerHTML = tilesHTML(state.items.map((it, i) => [it, i]));
    } else {
      const groups = [];
      state.items.forEach((it, i) => {
        const key = fmtDate(new Date(it.time));
        let g = groups[groups.length - 1];
        if (!g || g.key !== key) groups.push(g = { key, d: new Date(it.time), entries: [] });
        g.entries.push([it, i]);
      });
      el.gallery.innerHTML = groups.map((g) => {
        const first = g.entries[0][1];
        const last = g.entries[g.entries.length - 1][1];
        const n = g.entries.length;
        const t0 = fmtHM(new Date(g.entries[0][0].time));
        const t1 = fmtHM(new Date(g.entries[n - 1][0].time));
        // Visitors may pick only part of a long day; the tooltip says so up front.
        const pick = esc(state.admin ? t('day.selectAll') : t('day.selectAllGuest', { n: state.guestLimit }));
        return `<h2 class="group-title" data-from="${first}" data-to="${last}" data-date="${g.key}">
          <button type="button" class="group-check" aria-label="${pick}" title="${pick}"><svg><use href="#i-check"/></svg></button>
          <span class="gt-day">${fmtDay(g.d)}</span><span class="gt-count">${dayCount(g.key, n)}</span><span class="gt-range">${n > 1 ? `${state.sort === 'desc' ? t1 : t0}–${state.sort === 'desc' ? t0 : t1}` : t0}</span></h2>${tilesHTML(g.entries)}`;
      }).join('');
    }
    markCached(el.gallery);
    loadTiles();
    renderPager();
    renderControls();
    renderSelection();

    if (useSlide) playSlide(exitSnap, slide, nowFresh);
    else if (flipSnap) playFlip(flipSnap);
    if (animate || useSlide || flip) observeReveal();
    onScroll();
  }

  function markNew(before) {
    el.gallery.querySelectorAll('.tile[data-i]').forEach((t) => {
      if (!before.has(state.items[t.dataset.i].name)) t.classList.add('is-new');
    });
  }

  function pageList(cur, total) {
    const set = new Set([1, total, cur - 2, cur - 1, cur, cur + 1, cur + 2]);
    const list = [...set].filter((p) => p >= 1 && p <= total).sort((a, b) => a - b);
    const out = [];
    list.forEach((p, i) => {
      if (i && p - list[i - 1] > 1) out.push(null);
      out.push(p);
    });
    return out;
  }

  function renderPager() {
    if (state.pages <= 1) { el.pager.innerHTML = ''; return; }
    const btn = (p, label, extra = '') => `<button type="button" data-page="${p}" ${extra}>${label}</button>`;
    el.pager.innerHTML =
      btn(state.page - 1, '<svg><use href="#i-left"/></svg>', `class="step prev" aria-label="${t('pager.prev')}" title="${t('pager.prevTip')}"${state.page <= 1 ? ' disabled' : ''}`) +
      pageList(state.page, state.pages).map((p) => p === null
        ? '<span class="gap">…</span>'
        : btn(p, p, p === state.page ? 'aria-current="page"' : '')).join('') +
      btn(state.page + 1, '<svg><use href="#i-right"/></svg>', `class="step next" aria-label="${t('pager.next')}" title="${t('pager.nextTip')}"${state.page >= state.pages ? ' disabled' : ''}`) +
      `<label class="jump" title="${t('pager.jumpTip')}"><input type="number" min="1" max="${state.pages}" placeholder="${state.page}" aria-label="${t('pager.jump')}"><span>/ ${state.pages}</span></label>`;
  }

  function renderControls() {
    document.querySelectorAll('.seg [data-view]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.view === state.view)));
    el.seg.style.setProperty('--seg-i', Math.max(0, VIEWS.indexOf(state.view)));
    const sortLabel = t(state.sort === 'desc' ? 'sort.desc' : 'sort.asc');
    el.sort.querySelector('use').setAttribute('href', state.sort === 'desc' ? '#i-sort-desc' : '#i-sort-asc');
    el.sort.title = t('sort.tip', { label: sortLabel });
    el.sort.setAttribute('aria-label', t('sort.label', { label: sortLabel }));
    el.size.value = String(state.size);
    el.group.setAttribute('aria-pressed', String(state.group));
    el.selectMode.setAttribute('aria-pressed', String(selecting()));
    const account = t(state.admin ? 'acct.manage' : 'acct.login');
    el.account.title = account;
    el.account.setAttribute('aria-label', account);
    if (state.admin) {
      el.account.setAttribute('aria-haspopup', 'menu');
      if (menuBtn !== el.account) el.account.setAttribute('aria-expanded', 'false');
    } else {
      if (menuBtn === el.account) closeMenu();
      el.account.removeAttribute('aria-haspopup');
      el.account.removeAttribute('aria-expanded');
    }
    el.account.querySelector('use').setAttribute('href', state.admin ? '#i-shield' : '#i-user');
    el.account.classList.toggle('is-admin', state.admin);
    renderFail(state.task); // admins see the reason, guests only that the picture may be stale
    el.reelVideo.hidden = !state.admin;
    if (!state.admin && el.videoDialog.open) { stopVideo(); closeDialog(el.videoDialog, true); }
  }

  // Reading computed styles forces a style pass, so the theme is read only when it may have changed, not per render.
  function renderTheme() {
    const root = getComputedStyle(document.documentElement);
    el.theme.querySelector('use').setAttribute('href', root.colorScheme === 'dark' ? '#i-sun' : '#i-moon');
    const board = root.getPropertyValue('--board').trim();
    document.querySelectorAll('meta[name="theme-color"]').forEach((m) => { m.content = board; });
  }

  function setView(v) {
    if (state.view === v) return;
    state.view = v;
    store.set('view', v);
    render({ animate: true, flip: true });
  }

  async function toggleSort() {
    if (await go(1, { sort: (aim || state).sort === 'desc' ? 'asc' : 'desc' }, { flip: true })) toast(t(state.sort === 'desc' ? 'sort.desc' : 'sort.asc'));
  }

  function toggleGroup() {
    state.group = !state.group;
    store.set('group', state.group ? '1' : '0');
    render({ animate: true, flip: true });
  }

  function toggleTheme() {
    const dark = getComputedStyle(document.documentElement).colorScheme === 'dark';
    const apply = () => {
      document.documentElement.dataset.theme = dark ? 'light' : 'dark';
      store.set('theme', document.documentElement.dataset.theme);
      renderTheme();
    };
    if (!document.startViewTransition || reduced()) return apply();
    // Reveal the new theme as a circle growing from the toggle button.
    const r = el.theme.getBoundingClientRect();
    const x = r.left + r.width / 2;
    const y = r.top + r.height / 2;
    const radius = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y));
    document.startViewTransition(apply).ready.then(() => {
      document.documentElement.animate(
        { clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${radius}px at ${x}px ${y}px)`] },
        { duration: 480, easing: 'cubic-bezier(.4, 0, .2, 1)', pseudoElement: '::view-transition-new(root)' });
    }).catch(() => {});
  }

  // Everything on screen is redrawn in place, so open dialogs, the lightbox and the selection stay as they are.
  function toggleLang() {
    i18n.set(i18n.lang === 'zh' ? 'en' : 'zh');
    i18n.apply();
    renderBoard();
    if (!el.now.hidden && el.nowTime.dateTime) el.nowImg.alt = picAlt(new Date(el.nowTime.dateTime));
    renderReel();
    // A skeleton or an error has nothing to relabel yet; the next load renders in the new language.
    if (el.gallery.matches('.skeleton') || el.gallery.querySelector('.load-error')) renderControls(); else render();
    renderBell();
    renderAcct();
    tickTimes();
    if (state.lbIndex >= 0) { updateLightboxMeta(); applyZoom(); renderSelection(); renderCmp(); }
    setPasswordVisible(el.loginForm.elements.password.type === 'text');
    if (el.noticeDialog.open) renderNotices();
    if (el.videoDialog.open) renderVideoText();
  }

  // ---------- selection ----------
  const limit = () => (state.admin ? Infinity : state.guestLimit);

  function toggleSelect(name) {
    if (state.selected.has(name)) {
      state.selected.delete(name);
    } else {
      if (state.selected.size >= limit()) {
        toast(t('sel.guestLimit', { n: state.guestLimit }), 'error');
        return false;
      }
      state.selected.add(name);
    }
    return true;
  }

  function selectRange(from, to) {
    const [a, b] = from < to ? [from, to] : [to, from];
    for (let i = a; i <= b; i++) {
      const name = state.items[i].name;
      if (!state.selected.has(name) && !toggleSelect(name)) break;
    }
  }

  // Picking a single picture starts selecting just as the button does: from then on a click picks instead of opening.
  const selecting = () => state.selectMode || state.selected.size > 0;
  function renderSelection() {
    const n = state.selected.size;
    const bar = selecting();
    if (bar && !el.gallery.classList.contains('selecting')) clearTilt();
    el.gallery.classList.toggle('selecting', bar);
    el.selectMode.setAttribute('aria-pressed', String(bar));
    if (bar) show(el.selbar); else hide(el.selbar);
    document.body.classList.toggle('has-selbar', bar);
    if (bar && !tourSeen('select')) maybeTour();
    el.selCount.textContent = state.admin ? t('sel.count', { n }) : t('sel.countGuest', { n, max: state.guestLimit });
    if (Number(el.selCount.dataset.n || 0) !== n) replay(el.selCount, 'bump');
    el.selCount.dataset.n = n;
    $('#sel-zip').disabled = n === 0;
    el.selCompare.hidden = n !== 2;
    el.selVideo.hidden = !state.admin || n < 2;
    el.gallery.querySelectorAll('.tile[data-i]').forEach((t) => {
      const it = state.items[t.dataset.i];
      const on = state.selected.has(it.name);
      t.classList.toggle('selected', on);
      t.querySelector('.tile-check').setAttribute('aria-pressed', String(on));
    });
    el.gallery.querySelectorAll('.group-title').forEach((h) => {
      let all = true;
      for (let i = Number(h.dataset.from); i <= Number(h.dataset.to) && all; i++) all = state.selected.has(state.items[i].name);
      h.classList.toggle('selected', all);
      h.querySelector('.group-check').setAttribute('aria-pressed', String(all));
    });
    if (state.items[state.lbIndex]) {
      const on = state.selected.has(state.items[state.lbIndex].name);
      el.lbSelect.setAttribute('aria-pressed', String(on));
      el.lbSelect.setAttribute('aria-label', t(on ? 'lb.unselect' : 'lb.select'));
    }
  }

  function setSelectMode(on) {
    state.selectMode = on;
    renderControls();
    renderSelection();
  }

  function clearSelection() {
    state.selected.clear();
    state.lastIndex = null;
    setSelectMode(false);
  }
  const toggleSelecting = () => { if (selecting()) clearSelection(); else setSelectMode(true); };

  // ---------- lightbox ----------
  let lbSeq = 0;
  let lbReturn = null;
  let lbFrom = null; // page image the lightbox opened from, for the zoom-out on close
  let lbHistory = false; // an entry was pushed so the Back button closes the lightbox
  let lbBase = null; // the address of the entry under the lightbox's
  let expectPop = false;
  const zoom = { on: false, s: 1, x: 0, y: 0 };
  const MAX_ZOOM = 5;

  function setInert(on) {
    [el.bar, el.main, el.foot, el.selbar, el.fresh, el.toTop].forEach((n) => { n.inert = on; });
  }

  // Sizing the box from the stored dimensions lets a cached thumbnail stand in at full size while the sharp image loads.
  function fitImage() {
    const it = state.items[state.lbIndex];
    const img = el.lbImg;
    if (!it || !it.w) {
      img.style.width = img.style.height = '';
    } else {
      const cs = getComputedStyle(el.lbStage);
      const aw = el.lbStage.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
      const ah = el.lbStage.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
      const s = Math.min(aw / it.w, ah / it.h, 1);
      img.style.width = Math.round(it.w * s) + 'px';
      img.style.height = Math.round(it.h * s) + 'px';
    }
    if (cmp.on) placeCmp();
  }

  // The 1600px preview covers most screens; HiDPI displays and deep zoom get the original. With data saver on, only
  // zooming does.
  function fullSrc(it, scale = 1) {
    if (saveData && scale === 1) return boardURL(`/preview/${enc(it.name)}`);
    const need = el.lbImg.offsetWidth * scale * (window.devicePixelRatio || 1);
    return it.w > 1600 && need > 1600 ? boardURL(`/img/${enc(it.name)}`) : boardURL(`/preview/${enc(it.name)}`);
  }

  function updateLightboxMeta() {
    const i = state.lbIndex;
    const it = state.items[i];
    // Phones have room for a short time only; the detail panel and the tooltip keep the full one.
    el.lbTime.textContent = narrow.matches ? fmtStamp(new Date(it.time)) : fmtFull(new Date(it.time));
    el.lbTime.title = fmtFull(new Date(it.time));
    el.lbSub.textContent = `${it.w ? `${it.w}×${it.h} · ` : ''}${fmtSize(it.size)}`;
    el.lbCount.textContent = `${fmtNum((state.page - 1) * state.size + i + 1)} / ${fmtNum(state.total)}`;
    el.lbDownload.href = boardURL(`/download/${enc(it.name)}`);
    el.lbPrev.disabled = i === 0 && state.page === 1;
    el.lbNext.disabled = i === state.items.length - 1 && state.page === state.pages;

    const d = new Date(it.time);
    el.lbImg.alt = picAlt(d);
    el.lbpDate.textContent = fmtDay(d);
    el.lbpTime.textContent = fmtClock(d);
    el.lbpAgo.dataset.ago = it.time;
    el.lbpAgo.dataset.saved = '1';
    el.lbpAgo.textContent = fmtAgo(d);
    el.lbpDownload.href = boardURL(`/download/${enc(it.name)}`);
    el.lbpName.textContent = it.name;
    const zone = nameZone(it);
    el.lbpZone.hidden = !zone;
    el.lbpZone.textContent = zone ? t('lbp.zoneHint', { zone }) : '';
    renderGrid(i);
    // Sizes the server already keeps, both JPEG: the 1600px preview, and the 480px thumbnail scaled down from it.
    // GIFs are served as-is for the preview, so only the thumbnail is offered.
    const dims = it.w ? `${it.w} × ${it.h}` : t('lbp.unknown');
    const base = it.name.replace(/\.[^.]+$/, '');
    const sizes = [[boardURL(`/download/${enc(it.name)}`), t('lbp.original'), `${extOf(it.name)} · ${dims} · ${fmtSize(it.size)}`, '']];
    const preview = it.w ? fitEdge(it.w, it.h, 1600) : null;
    if (preview && Math.max(it.w, it.h) > 1600 && extOf(it.name) !== 'GIF') {
      const [w, h] = preview;
      sizes.push([boardURL(`/preview/${enc(it.name)}`), t('lbp.large'), `JPG · ${w} × ${h}`, `${base}-${w}.jpg`]);
    }
    if (preview && Math.max(it.w, it.h) > 480) {
      const [w, h] = fitEdge(...preview, 480);
      sizes.push([boardURL(`/thumb/${enc(it.name)}`), t('lbp.thumb'), `JPG · ${w} × ${h}`, `${base}-${w}.jpg`]);
    }
    el.lbpSizeMenu.innerHTML = sizes.map(([href, label, sub, file]) =>
      `<a role="menuitem" href="${href}" download="${esc(file)}"><strong>${label}</strong><span>${esc(sub)}</span></a>`).join('');
  }

  // File names carry the archive's clock time. When this browser's clock differs, the panel names the zone the file
  // name uses, so a name that reads 08:00 beside a picture taken at 09:00 does not look wrong. '' when they agree.
  function nameZone(it) {
    const m = /^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})_/.exec(it.name);
    if (!m) return '';
    const at = new Date(it.time);
    const off = Math.round((Date.UTC(m[1], m[2] - 1, m[3], m[4], m[5], m[6]) - at.getTime()) / 60000);
    if (Number.isNaN(off) || off === -at.getTimezoneOffset()) return '';
    const a = Math.abs(off);
    return `UTC${off < 0 ? '−' : '+'}${Math.floor(a / 60)}${a % 60 ? ':' + pad(a % 60) : ''}`;
  }

  function renderGrid(i) {
    const it = state.items[i];
    // At the edge of a page the older picture takes requests to find: only while the panel naming the gap is open.
    const prior = el.lb.classList.contains('info-open') ? olderItem(i) : undefined;
    const older = prior && prior.time;
    const gap = older ? (new Date(it.time) - new Date(older)) / 1000 : 0;
    // The sheet on narrow screens has the marked ones on one line instead.
    el.lbpLine.textContent = [it.w && `${it.w}×${it.h}`, fmtSize(it.size), it.w && ratioOf(it.w, it.h)].filter(Boolean).join(' · ');
    el.lbpGrid.innerHTML = [
      [t('lbp.dims'), it.w ? `${it.w} × ${it.h}` : t('lbp.unknown'), true], [t('lbp.size'), fmtSize(it.size), true], [t('lbp.format'), extOf(it.name) || '—'],
      [t('lbp.ratio'), it.w ? ratioOf(it.w, it.h) : '—', true], [t('lbp.gap'), prior === undefined ? '…' : gap > 0 ? fmtGap(gap) : '—'],
      [t('lbp.position'), el.lbCount.textContent],
    ].map(([k, v, inLine]) => `<div${inLine ? ' class="in-line"' : ''}><dt>${k}</dt><dd>${esc(v)}</dd></div>`).join('');
  }

  // The picture before the oldest one on a page sits on the neighbouring page: it is looked up by name, as when
  // stepping, since pictures saved meanwhile shift every position. Returns it, null when there is none, or undefined
  // while it is being looked up. Every load starts a new generation; an answer from an older one is dropped.
  const olderItems = new Map();
  let olderGen = 0;
  function olderItem(i) {
    const older = state.items[state.sort === 'desc' ? i + 1 : i - 1];
    if (older) return older;
    const { name } = state.items[i];
    if (olderItems.has(name)) return olderItems.get(name);
    const gen = olderGen;
    olderItems.set(name, undefined);
    neighbour(name, state.sort === 'desc' ? 1 : -1).then((n) => (n ? findItem(n) : n)).then((o) => {
      if (gen !== olderGen) return;
      // A failure is not redrawn, which would ask again at once; the next view of this picture does.
      if (o === undefined) { olderItems.delete(name); return; }
      olderItems.set(name, o);
      const shown = state.items[state.lbIndex];
      if (shown && shown.name === name) { renderGrid(state.lbIndex); renderCmp(); }
    }, () => { if (gen === olderGen) olderItems.delete(name); });
    return undefined;
  }

  // ---------- compare ----------
  // The picture shown is compared with the one before it, or with the other of two picked pictures: the older one
  // lies over it, cut at the slider, or the difference is drawn with the changed pixels marked.
  const cmp = { on: false, mode: 'slide', pos: 50, pin: null, seq: 0, diff: null, failed: false };
  const cmpBase = (i) => (cmp.pin && cmp.pin.for === state.items[i].name ? cmp.pin.item : olderItem(i));

  // The overlay covers the picture exactly.
  function placeCmp() {
    const img = el.lbImg;
    Object.assign(el.cmp.style, { left: img.offsetLeft + 'px', top: img.offsetTop + 'px', width: img.offsetWidth + 'px', height: img.offsetHeight + 'px' });
  }

  function setCmpPos(p) {
    cmp.pos = Math.min(100, Math.max(0, p));
    el.cmp.style.setProperty('--pos', cmp.pos + '%');
    el.cmpLine.setAttribute('aria-valuenow', String(Math.round(cmp.pos)));
  }

  const decoded = (src) => { const img = new Image(); img.src = src; return img.decode().then(() => img); };

  // The newer picture dimmed with the changed pixels in pink, worked out at most DIFF_EDGE wide; also the share of
  // pixels that changed. The last pair is kept, so switching modes back and forth does not redo it.
  const DIFF_EDGE = 800;
  async function diffOf(older, newer) {
    const key = state.board + '|' + older + '|' + newer;
    if (cmp.diff && cmp.diff.key === key) return cmp.diff;
    const [a, b] = await Promise.all([older, newer].map((n) => decoded(boardURL(`/preview/${enc(n)}`))));
    const s = Math.min(1, DIFF_EDGE / Math.max(b.naturalWidth, b.naturalHeight));
    const w = Math.max(1, Math.round(b.naturalWidth * s));
    const h = Math.max(1, Math.round(b.naturalHeight * s));
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const g = c.getContext('2d', { willReadFrequently: true });
    g.drawImage(a, 0, 0, w, h);
    const pa = g.getImageData(0, 0, w, h).data;
    g.drawImage(b, 0, 0, w, h);
    const out = g.getImageData(0, 0, w, h);
    const pb = out.data;
    let changed = 0;
    for (let p = 0; p < pb.length; p += 4) {
      // JPEG previews differ a little even where nothing changed.
      if (Math.max(Math.abs(pa[p] - pb[p]), Math.abs(pa[p + 1] - pb[p + 1]), Math.abs(pa[p + 2] - pb[p + 2])) > 40) {
        changed++;
        pb[p] = 255; pb[p + 1] = 46; pb[p + 2] = 110;
      } else {
        pb[p] *= 0.3; pb[p + 1] *= 0.3; pb[p + 2] *= 0.3;
      }
    }
    g.putImageData(out, 0, 0);
    cmp.diff = { key, canvas: c, ratio: changed / (w * h) };
    return cmp.diff;
  }

  function renderCmp() {
    const on = cmp.on && state.lbIndex >= 0;
    const seq = ++cmp.seq;
    cmp.failed = false;
    const base = on ? cmpBase(state.lbIndex) : null;
    el.lb.classList.toggle('comparing', on);
    el.lbCompare.setAttribute('aria-pressed', String(on));
    el.lbZoom.disabled = on;
    el.cmpBar.hidden = !on;
    el.cmp.hidden = !base;
    if (cmp.pic && !base) { cmp.pic.drop(); cmp.pic = null; }
    if (!on) return;
    for (const b of el.cmpBar.querySelectorAll('[data-mode]')) b.setAttribute('aria-pressed', String(b.dataset.mode === cmp.mode));
    if (!base) { el.cmpNote.textContent = t(base === null ? 'cmp.none' : 'cmp.loading'); return; }
    const label = t('cmp.with', { time: fmtStamp(new Date(base.time)) });
    $('#cmp-tag-old').textContent = fmtStamp(new Date(base.time));
    $('#cmp-tag-new').textContent = fmtStamp(new Date(state.items[state.lbIndex].time));
    placeCmp();
    setCmpPos(cmp.pos);
    const src = boardURL(`/preview/${enc(base.name)}`);
    if (el.cmpOld.getAttribute('src') !== src && !(cmp.pic && cmp.pic.src === src)) {
      // Its thumbnail stands in, so that the divider has the older picture to show from the start.
      const thumb = boardURL(`/thumb/${enc(base.name)}`);
      if (el.cmpOld.getAttribute('src') !== thumb) el.cmpOld.src = thumb;
      if (cmp.pic) cmp.pic.drop();
      const pic = cmp.pic = offscreen(src, 'high');
      pic.done.then((ok) => {
        if (cmp.pic !== pic) return;
        cmp.pic = null;
        if (ok) el.cmpOld.src = src; else cmp.failed = true; // recover() asks again
      });
    }
    el.cmpOld.alt = t('cmp.old', { time: fmtFull(new Date(base.time)) });
    const diff = cmp.mode === 'diff';
    el.cmp.classList.toggle('diff', diff);
    el.cmpNote.textContent = diff ? `${label} · ${t('cmp.working')}` : label;
    if (!diff) return;
    el.cmpDiff.width = 0; // the previous pair's difference must not show meanwhile
    diffOf(base.name, state.items[state.lbIndex].name).then((d) => {
      if (seq !== cmp.seq) return;
      el.cmpDiff.width = d.canvas.width;
      el.cmpDiff.height = d.canvas.height;
      el.cmpDiff.getContext('2d').drawImage(d.canvas, 0, 0);
      el.cmpNote.textContent = `${label} · ${t('cmp.changed', { pct: fmtNum(d.ratio * 100, 1) + '%' })}`;
    }, () => { if (seq === cmp.seq) el.cmpNote.textContent = `${label} · ${t('cmp.failed')}`; });
  }

  // A picture by name: from this page, or from the page around it.
  async function findItem(name) {
    const here = state.items.find((it) => it.name === name);
    if (here) return here;
    const d = await api(boardURL(`/api/images?around=${enc(name)}&size=12&sort=${state.sort}`));
    return (d.focus === name && d.items.find((it) => it.name === name)) || null;
  }

  // Two picked pictures: the newer one opens, compared with the older one.
  let pairing = null; // tells whether the pair being looked up is still wanted
  async function comparePicked() {
    if (state.selected.size !== 2 || (pairing && pairing())) return;
    // Moving on (another page, a picture opened, a different selection) while the pair is looked up drops it.
    let seq = routeSeq;
    const names = [...state.selected];
    const current = () => seq === routeSeq && state.selected.size === 2 && names.every((n) => state.selected.has(n));
    pairing = current;
    busy(true);
    try { if (!(await findPair(names, current, () => { leaveRoute(); seq = routeSeq; }))) return; }
    finally { busy(false); if (pairing === current) pairing = null; }
    maybeTour();
  }
  async function findPair(names, current, leave) {
    let pair;
    try { pair = await Promise.all(names.map(findItem)); } catch (e) { if (current()) toast(t('load.failedLater'), 'error'); return false; }
    if (!current()) return false;
    if (pair.includes(null)) { toast(t('err.image_not_found'), 'error'); return false; }
    const [older, newer] = pair.sort((a, b) => new Date(a.time) - new Date(b.time));
    let i = state.items.findIndex((it) => it.name === newer.name);
    if (i < 0) {
      // Its page is shown first, as when a link is opened; the same checks keep a stale pair from showing it. A day
      // being shown stays until that page arrives, which ends it unless the day is on the page.
      leave();
      if (!(await load({ around: newer.name, guard: current, to: { hash: 'write' } }))) return false;
      i = state.items.findIndex((it) => it.name === newer.name);
      if (i < 0) return false;
    }
    openLightbox(i, 0, imgFor(i));
    cmp.pin = { for: newer.name, item: older };
    cmp.on = true;
    resetZoom();
    renderCmp();
    return true;
  }

  const wideScreen = window.matchMedia('(min-width: 1100px)');
  const narrow = window.matchMedia('(max-width: 640px)');
  const sheet = window.matchMedia('(max-width: 900px)'); // the detail panel is a sheet under the picture
  narrow.addEventListener('change', () => { if (state.lbIndex >= 0) updateLightboxMeta(); });
  sheet.addEventListener('change', () => {
    if (state.lbIndex < 0) return;
    if (sheet.matches) setInfo(false);
    // The sheet's own close button is gone now, and the focus with it.
    else if ([document.body, $('#lbp-close')].includes(document.activeElement)) el.lbInfo.focus({ preventScroll: true });
  });
  const sheetOpen = () => sheet.matches && el.lb.classList.contains('info-open');
  function setInfo(on, save, move = true) {
    closeMenu();
    if (on) el.lb.classList.remove('chrome-off');
    const inside = !on && $('#lb-panel').contains(document.activeElement);
    // The picture moves to its new size and place; the compare overlay and a zoomed picture are just redrawn.
    const from = move && state.lbIndex >= 0 && on !== el.lb.classList.contains('info-open') && !zoom.on && !cmp.on && el.lbImg.getBoundingClientRect();
    el.lb.classList.toggle('info-open', on);
    if (inside && state.lbIndex >= 0) el.lbInfo.focus({ preventScroll: true });
    el.lbInfo.setAttribute('aria-pressed', String(on));
    if (save) store.set('info', on ? '1' : '0');
    if (state.lbIndex < 0) return;
    if (on) renderGrid(state.lbIndex);
    fitImage();
    if (zoom.on) { clampPan(); applyZoom(); }
    if (from) flip(from);
  }

  function imgFor(i) {
    const it = state.items[i];
    if (it && lbFrom === el.nowImg && !el.now.hidden && el.now.dataset.name === it.name) return el.nowImg;
    return el.gallery.querySelector(`.tile[data-i="${i}"] .tile-open img`);
  }

  function visibleRect(node) {
    if (!node || !node.isConnected) return null;
    const r = node.getBoundingClientRect();
    return r.width && r.bottom > 0 && r.top < innerHeight ? r : null;
  }

  // A picture still on its way would be measured where it is, not where it belongs. The zoom's own transition goes on.
  const stopMoving = () => el.lbImg.getAnimations().forEach((a) => { if (!(a instanceof CSSTransition)) a.cancel(); });
  // Moves the lightbox image between its place on the page and the stage.
  function flip(rect, back) {
    stopMoving();
    const to = el.lbImg.getBoundingClientRect();
    if (!rect || !rect.width || !to.width || reduced()) return null;
    const s = rect.width / to.width;
    const dx = rect.left + rect.width / 2 - (to.left + to.width / 2);
    const dy = rect.top + rect.height / 2 - (to.top + to.height / 2);
    const frames = [{ transform: `translate(${dx}px, ${dy}px) scale(${s})` }, { transform: 'none' }];
    if (back) frames.reverse();
    return el.lbImg.animate(frames, { duration: back ? 260 : 340, easing: 'cubic-bezier(.4, 0, .22, 1)', fill: back ? 'forwards' : 'none' });
  }

  let lbRun = 0; // bumped by every sharpen(), so an earlier one ends
  let lbPic = null; // the picture it is loading
  let lbSrcs = []; // what it was asked to load
  let lbFailed = false; // it did not get them all; recover() asks again
  const lbAhead = new Map(); // preview URL -> neighbour loading ahead
  // Loads srcs one after another, each sharper than the last, and shows each once it is there. Whatever is on screen
  // stays until then, and stays for good when nothing sharper arrives. shown is called after the first one.
  async function sharpen(srcs, shown) {
    const run = ++lbRun;
    lbSrcs = srcs;
    lbFailed = false;
    // A picture that is not there at once has the network to itself; its neighbours wait for shown.
    const spin = setTimeout(() => { if (run === lbRun) { el.lbStage.classList.add('loading'); loadAhead([]); } }, 250);
    for (const src of srcs) {
      const before = lbPic;
      lbPic = offscreen(src, 'high');
      if (before) before.drop(); // only now, so that a download both want carries on
      const ok = await lbPic.done;
      if (run !== lbRun) { clearTimeout(spin); return; }
      const first = src === srcs[0];
      if (first) { clearTimeout(spin); if (!stepping) el.lbStage.classList.remove('loading'); } // step() shows its own
      if (!ok) { lbFailed = true; if (first) toast(t('lb.blurry'), 'error'); return; }
      el.lbImg.src = src;
      if (first && shown) shown();
    }
  }
  function endSharpen() {
    ++lbRun;
    if (lbPic) lbPic.drop();
    lbPic = null;
    lbSrcs = [];
    lbFailed = false;
    loadAhead([]);
  }
  // Previews of the pictures likely next, at low priority; those no longer likely are dropped.
  function loadAhead(indexes) {
    const want = saveData ? [] : indexes.filter((k) => state.items[k]).map((k) => boardURL(`/preview/${enc(state.items[k].name)}`));
    for (const [src, pic] of lbAhead) if (!want.includes(src)) { pic.drop(); lbAhead.delete(src); }
    for (const src of want) if (!lbAhead.has(src)) lbAhead.set(src, offscreen(src, 'low'));
  }

  function openLightbox(i, dir = 0, from = null) {
    const it = state.items[i];
    if (!it) return;
    const opening = state.lbIndex < 0;
    state.lbIndex = i;
    resetZoom();
    closeMenu();
    updateLightboxMeta();
    const img = el.lbImg;
    ++lbSeq;
    if (opening) {
      clearTilt(true); // clear tilt synchronously so visibleRect() measures the flat tile
      stopMoves(); // settle in-flight gallery transitions before measuring the launch tile rect
      // Reopened before the closing flip ended: its forwards fill would pin the image to the old tile.
      stopMoving();
      el.lb.classList.remove('flipping');
      lbFrom = from;
      lbReturn = document.activeElement;
      el.lb.classList.remove('chrome-off');
      show(el.lb);
      // The detail panel starts open on wide screens unless the viewer closed it last time.
      setInfo(wideScreen.matches && store.get('info', '1') === '1', false, false);
      setInert(true);
      document.body.style.overflow = 'hidden';
      document.documentElement.classList.add('lb-open');
      // A picture opened by hand ends any link still being looked up. Its entry is the one being restored, if any;
      // otherwise the address is put back to the page (a link given up on may still be in it) and a new entry pushed.
      if (!linking) { ++routeSeq; lbRestore = 0; }
      if (lbHistory) setHash(imgHash(it.name), false, history.state);
      else { writeHash(); lbBase = location.hash; setHash(imgHash(it.name), true, { lightbox: true }); lbHistory = true; }
      $('#lb-close').focus({ preventScroll: true });
      maybeTour();
    } else if (lbHistory) {
      setHash(imgHash(it.name), false, history.state); // the address follows the picture shown
    }
    // Show the image already on the page at once, then swap in the sharp one when it is decoded.
    img.src = from && from.currentSrc ? from.currentSrc : boardURL(`/thumb/${enc(it.name)}`);
    img.alt = picAlt(new Date(it.time));
    fitImage();
    if (opening) {
      if (!flip(visibleRect(from)) && !reduced()) {
        img.animate([{ opacity: 0, transform: 'scale(0.94)' }, { opacity: 1, transform: 'none' }], { duration: 300, easing: 'cubic-bezier(.2, .8, .2, 1)' });
      }
    } else if (dir && !reduced()) {
      img.animate([{ opacity: 0, transform: `translateX(${dir * 56}px)` }, { opacity: 1, transform: 'none' }],
        { duration: 300, easing: 'cubic-bezier(.2, .8, .2, 1)' });
    }
    el.lbStage.classList.remove('loading');
    const preview = boardURL(`/preview/${enc(it.name)}`);
    const full = fullSrc(it);
    // Once the picture itself is there both neighbours load ahead, and two more in the direction of travel.
    sharpen(full === preview ? [preview] : [preview, full],
      () => loadAhead(dir ? [i + dir, i - dir, i + 2 * dir, i + 3 * dir] : [i + 1, i - 1]));
    renderSelection();
    renderCmp();
  }

  function closeLightbox(fromHistory = false) {
    if (state.lbIndex < 0) return;
    const shown = imgFor(state.lbIndex);
    const rect = zoom.on ? null : visibleRect(shown);
    // A reload re-renders the tiles, so the button that opened the lightbox may be gone.
    const back = lbReturn && lbReturn.isConnected ? lbReturn : shown && shown.closest('button');
    ++lbSeq;
    endSharpen();
    state.lbIndex = -1;
    cmp.on = false;
    cmp.pin = null;
    renderCmp();
    closeMenu();
    resetZoom();
    setInert(false);
    document.body.style.overflow = '';
    el.lbStage.classList.remove('loading');
    const anim = flip(rect, true);
    el.lb.classList.toggle('flipping', !!anim);
    hide(el.lb, () => {
      if (anim) anim.cancel();
      el.lb.classList.remove('flipping');
      if (state.lbIndex < 0) document.documentElement.classList.remove('lb-open');
      el.lbImg.removeAttribute('src');
      el.lbImg.style.width = el.lbImg.style.height = '';
    });
    if (back) back.focus({ preventScroll: true });
    lbReturn = null;
    lbFrom = null;
    maybeTour();
    if (lbHistory) {
      lbHistory = false;
      if (!fromHistory) { expectPop = true; history.back(); }
    }
  }

  // Pictures saved since this page loaded shift every page boundary, so stepping off the page looks up the neighbour
  // of the current picture by name, then shows the page holding that neighbour (around=) and opens it by name;
  // stepping by position would skip a picture or show one twice. Resolves to the neighbour's name, null when there
  // is none, or undefined when it could not be found (the caller then falls back to the next page).
  async function neighbour(name, delta) {
    const board = state.board;
    const list = (q) => api(boardURL(`/api/images?${q}&size=${state.size}&sort=${state.sort}`, board));
    try {
      for (let attempt = 0; attempt < 3; attempt++) {
        const d = await list(`around=${enc(name)}`);
        if (board !== state.board) return undefined;
        const j = d.focus === name ? d.items.findIndex((it) => it.name === name) : -1;
        if (j < 0) return undefined;
        if (d.items[j + delta]) return d.items[j + delta].name;
        const page = d.page + delta;
        if (page < 1 || page > d.pages) return null;
        const e = await list(`page=${page}`);
        if (board !== state.board) return undefined;
        if (e.page !== page) return undefined;
        // A picture saved between the two requests can bring the current one onto this page as well.
        const k = e.items.findIndex((it) => it.name === name);
        if (k >= 0) { const it = e.items[k + delta]; if (it) return it.name; continue; }
        // Otherwise the edge of this page is the neighbour only if nothing was saved or removed in between.
        if (e.total === d.total) { const it = e.items[delta > 0 ? 0 : e.items.length - 1]; return it ? it.name : undefined; }
      }
    } catch (e) { /* fall back below */ }
    return undefined;
  }

  let stepping = false;
  async function step(delta) {
    if (state.lbIndex < 0 || stepping) return;
    const i = state.lbIndex + delta;
    if (i >= 0 && i < state.items.length) return openLightbox(i, delta);
    if (state.page + delta < 1 || state.page + delta > state.pages) return;
    stepping = true;
    // Closing or reopening the lightbox meanwhile bumps lbSeq; this step then leaves the new view alone.
    const seq = lbSeq;
    const current = () => seq === lbSeq && state.lbIndex >= 0;
    const spin = setTimeout(() => { if (current()) el.lbStage.classList.add('loading'); }, 250);
    try {
      const name = await neighbour(state.items[state.lbIndex].name, delta);
      if (name === null || !current()) return;
      // With the neighbour's name its page is found by around=; without it, the next page is the best guess.
      slideDir = delta;
      state.lastIndex = null;
      // The guard keeps a page that arrives after the lightbox was closed or reopened from replacing the gallery.
      if (await load({ scroll: true, around: name || '', guard: current, to: name ? {} : { page: state.page + delta } })) {
        const k = name ? state.items.findIndex((it) => it.name === name) : delta < 0 ? state.items.length - 1 : 0;
        if (k >= 0) openLightbox(k, delta);
      }
    } finally {
      clearTimeout(spin);
      if (current()) el.lbStage.classList.remove('loading');
      stepping = false;
    }
  }

  function applyZoom() {
    el.lbImg.style.transform = zoom.on ? `translate(${zoom.x}px, ${zoom.y}px) scale(${zoom.s})` : '';
    el.lbStage.classList.toggle('zoomed', zoom.on);
    el.lbZoom.setAttribute('aria-pressed', String(zoom.on));
    el.lbZoom.setAttribute('aria-label', t(zoom.on ? 'lb.unzoom' : 'lb.zoom'));
    el.lbZoom.querySelector('use').setAttribute('href', zoom.on ? '#i-zoom-out' : '#i-zoom');
  }

  // How far the zoomed picture can be moved each way; 0 while it still fits the screen.
  const panRoom = () => [(el.lbImg.offsetWidth * zoom.s - el.lbStage.clientWidth) / 2, (el.lbImg.offsetHeight * zoom.s - el.lbStage.clientHeight) / 2].map((v) => Math.max(0, v));
  function clampPan() {
    const [mx, my] = panRoom();
    zoom.x = Math.min(mx, Math.max(-mx, zoom.x));
    zoom.y = Math.min(my, Math.max(-my, zoom.y));
  }

  function resetZoom() {
    Object.assign(zoom, { on: false, s: 1, x: 0, y: 0 });
    applyZoom();
  }

  // Scales to s while keeping the point (cx, cy) under the pointer.
  function zoomTo(s, cx, cy) {
    const img = el.lbImg;
    if (state.lbIndex < 0 || cmp.on || !img.offsetWidth) return;
    s = Math.min(MAX_ZOOM, Math.max(1, s));
    if (s < 1.02) return resetZoom();
    stopMoving();
    const r = img.getBoundingClientRect();
    const mx = r.left + r.width / 2 - zoom.x;
    const my = r.top + r.height / 2 - zoom.y;
    const px = (cx ?? mx) - mx;
    const py = (cy ?? my) - my;
    zoom.x = px - (px - zoom.x) * (s / zoom.s);
    zoom.y = py - (py - zoom.y) * (s / zoom.s);
    zoom.s = s;
    zoom.on = true;
    clampPan();
    const it = state.items[state.lbIndex];
    const want = fullSrc(it, s);
    if (want.startsWith('/img/') && !img.getAttribute('src').startsWith('/img/') && (lbFailed || lbSrcs[lbSrcs.length - 1] !== want)) {
      sharpen(/\/thumb\//.test(img.src) ? [boardURL(`/preview/${enc(it.name)}`), want] : [want]);
    }
    applyZoom();
  }

  function toggleZoom(cx, cy) {
    if (state.lbIndex < 0 || cmp.on) return;
    if (zoom.on) return resetZoom();
    const it = state.items[state.lbIndex];
    const img = el.lbImg;
    if (!img.offsetWidth) return;
    zoomTo(Math.min(4, Math.max(2, (it.w || img.naturalWidth) / img.offsetWidth)), cx, cy);
  }

  function panBy(dx, dy) {
    zoom.x += dx;
    zoom.y += dy;
    clampPan();
    applyZoom();
  }

  function lbToggleSelect(e) {
    if (state.lbIndex < 0) return;
    const name = state.items[state.lbIndex].name;
    if (toggleSelect(name) && state.selected.has(name)) burstFrom(el.lbSelect, e instanceof MouseEvent ? e : null);
    state.lastIndex = state.lbIndex;
    renderSelection();
  }

  // ---------- link menu ----------
  function linkText(fmt, it) {
    const url = new URL(boardURL(`/img/${enc(it.name)}`), location.href).href;
    const alt = fmtFull(new Date(it.time));
    const page = new URL(boardURL(location.pathname) + imgHash(it.name), location.origin).href; // this page with the picture open
    return { url, page, md: `![${alt}](${url})`, html: `<img src="${url}" alt="${alt}">`, bb: `[img]${url}[/img]` }[fmt];
  }

  let menuBtn = null; // the trigger of the open menu; its menu is the next sibling
  function openMenu(btn) {
    closeMenu();
    const menu = btn.nextElementSibling;
    menu.hidden = false;
    btn.setAttribute('aria-expanded', 'true');
    menuBtn = btn;
    (menu.querySelector('[aria-current="true"]') || menu.querySelector('button, a'))?.focus();
  }

  function closeMenu(refocus) {
    if (!menuBtn) return;
    const btn = menuBtn;
    menuBtn = null;
    btn.nextElementSibling.hidden = true;
    btn.setAttribute('aria-expanded', 'false');
    if (refocus) btn.focus();
  }

  function menuKey(e) {
    const items = [...menuBtn.nextElementSibling.querySelectorAll('button:not(:disabled), a[href]')];
    const at = items.indexOf(document.activeElement);
    if (e.key === 'Escape' || e.key === 'Tab') closeMenu(e.key === 'Escape');
    else if (e.key === 'ArrowDown') items[(at + 1) % items.length].focus();
    else if (e.key === 'ArrowUp') items[(at - 1 + items.length) % items.length].focus();
    else if (e.key === 'Home') items[0]?.focus();
    else if (e.key === 'End') items[items.length - 1]?.focus();
    // Links ignore Space natively; click both kinds so Enter and Space behave alike.
    else if ((e.key === 'Enter' || e.key === ' ') && at >= 0) items[at].click();
    else return false;
    if (e.key !== 'Tab') e.preventDefault();
    return true;
  }

  async function copyLink(fmt, label) {
    const it = state.items[state.lbIndex];
    if (!it) return false;
    const ok = await copyText(linkText(fmt, it));
    toast(ok ? (fmt === 'url' ? t('copy.url') : fmt === 'page' ? t('copy.page') : t('copy.fmt', { label })) : t('copy.failed'), ok ? 'ok' : 'error');
    return ok;
  }

  // ---------- account menu ----------
  const fetchingBoards = new Set();

  function renderAcct() {
    $('#acct-sub').textContent = t('acct.archived', { n: fmtNum(state.total) });
    const fetching = fetchingBoards.has(state.board);
    el.acctFetch.disabled = !state.board || fetching;
    el.acctFetch.classList.toggle('loading', fetching);
    el.acctFetch.querySelector('svg').toggleAttribute('hidden', fetching);
    const label = el.acctFetch.querySelector('[data-i18n]');
    label.dataset.i18n = fetching ? 'acct.fetching' : 'acct.fetchBoard';
    label.textContent = t(label.dataset.i18n);
    const result = state.task && state.task.result;
    const res = $('#acct-result');
    // Only a failure is worth a hint here; a fetch that worked already showed a toast.
    res.textContent = result === 'error' ? t('status.error') : '';
    res.className = result === 'error' ? 'bad' : '';
  }

  function openAcctMenu() {
    renderAcct();
    openMenu(el.account);
  }

  function handleAuthError(e) {
    if (e.status === 401) {
      state.admin = false;
      closeMenu();
      closeDialog(el.videoDialog, true);
      renderControls();
      toast(t('login.expired'), 'error');
    } else {
      toast(e.message, 'error');
    }
  }

  // ---------- timelapse video ----------
  // Recorded in the browser, for admins only: each picture is drawn on a canvas whose stream a MediaRecorder encodes,
  // so recording takes as long as the video lasts.
  const FRAME_MS = [100, 200, 500, 1000];
  let videoJob = null; // { stop, wake } while recording
  const videoType = () => (window.MediaRecorder && HTMLCanvasElement.prototype.captureStream
    && ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm', 'video/mp4'].find((m) => MediaRecorder.isTypeSupported(m))) || '';
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  // Oldest first: the last 24 hours, or the picked pictures. File names start with the time they were saved, so
  // sorting the names sorts by time; a picture known from a page or the reel also brings its time and size.
  function videoFrames(range) {
    if (range === 'recent') return reel.items.slice();
    const known = new Map([...reel.items, ...state.items].map((it) => [it.name, it]));
    return [...state.selected].sort().map((name) => known.get(name) || { name });
  }

  // The archive's clock time a file name carries, for a picture whose saved time is not known here.
  function nameClock(name) {
    const m = /^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})/.exec(name);
    return m ? `${m[1]}-${m[2]}-${m[3]} ${m[4]}:${m[5]}` : name;
  }

  function drawFrame(g, img, f) {
    const { width: W, height: H } = g.canvas;
    g.fillStyle = '#000';
    g.fillRect(0, 0, W, H);
    const s = Math.min(W / img.naturalWidth, H / img.naturalHeight);
    const w = img.naturalWidth * s;
    const h = img.naturalHeight * s;
    g.drawImage(img, (W - w) / 2, (H - h) / 2, w, h);
    // The time in the corner, on a dark plate so it reads over any picture.
    const label = f.time ? fmtFull(new Date(f.time)) : nameClock(f.name);
    const fs = Math.max(12, Math.round(H / 28));
    const pad = Math.round(fs / 2);
    g.font = `600 ${fs}px system-ui, sans-serif`;
    g.fillStyle = 'rgba(0, 0, 0, 0.55)';
    g.fillRect(pad, H - fs - pad * 3, g.measureText(label).width + pad * 2, fs + pad * 2);
    g.fillStyle = '#fff';
    g.textBaseline = 'middle';
    g.fillText(label, pad * 2, H - pad * 2 - fs / 2);
  }

  // Resolves the video, or null when stopped. Pictures load a few ahead; one that is late holds the one before it
  // longer rather than being skipped, and one that fails to load is left out.
  async function recordVideo(frames, size, frameMs, job, progress) {
    const type = videoType();
    const board = state.board;
    // Every wait gives way to Cancel or to the recorder failing, so a picture that never finishes loading cannot hold
    // the recording open. A wait listens only while it lasts: one raced against a promise that stays pending would keep
    // every decoded picture alive until the end.
    let failure = null;
    const until = (p) => new Promise((resolve, reject) => {
      if (failure) { reject(failure); return; }
      if (job.stop) { resolve(undefined); return; }
      const wake = (err) => (err ? reject(err) : resolve(undefined));
      job.wake.add(wake);
      p.then(resolve, reject).finally(() => job.wake.delete(wake));
    });
    const fail = (err) => { failure = err; for (const wake of job.wake) wake(err); };
    const loads = new Map();
    const get = (k) => {
      if (!loads.has(k)) loads.set(k, decoded(boardURL(`/${size}/${enc(frames[k].name)}`, board)).catch(() => null));
      return loads.get(k);
    };
    // The first picture that loads sets the size; encoders want even sides.
    let first = null;
    for (let k = 0; k < frames.length && !first && !job.stop; k++) first = await until(get(k));
    if (job.stop) return null;
    if (!first) throw new Error(t('video.empty'));
    const c = document.createElement('canvas');
    c.width = Math.max(2, first.naturalWidth & ~1);
    c.height = Math.max(2, first.naturalHeight & ~1);
    const g = c.getContext('2d');
    const stream = c.captureStream(30);
    const chunks = [];
    let skipped = 0;
    try {
      const rec = new MediaRecorder(stream, { mimeType: type, videoBitsPerSecond: size === 'preview' ? 8e6 : 3e6 });
      rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
      let ending = false;
      const stopped = new Promise((resolve, reject) => {
        // Stopping before it was asked to means it failed.
        rec.onstop = () => { if (!ending) fail(new Error('MediaRecorder stopped')); resolve(); };
        rec.onerror = (e) => { const err = e.error || new Error('MediaRecorder'); fail(err); reject(err); };
      });
      stopped.catch(() => {}); // awaited below; an early error must not be reported as unhandled meanwhile
      rec.start(1000);
      let last = null;
      try {
        for (let k = 0; k < frames.length && !job.stop; k++) {
          for (let j = k + 1; j < Math.min(frames.length, k + 4); j++) get(j);
          const img = await until(get(k));
          loads.delete(k);
          if (job.stop) break;
          progress(k + 1, frames.length);
          if (!img) { skipped++; continue; }
          drawFrame(g, img, frames[k]);
          last = [img, frames[k]];
          await until(sleep(frameMs));
        }
        // Drawn once more, so the last picture is held for its full time instead of ending the video at once.
        if (last && !job.stop) { drawFrame(g, ...last); await sleep(100); }
      } finally {
        ending = true;
        if (rec.state !== 'inactive') rec.stop();
      }
      await stopped;
      if (failure) throw failure;
    } finally {
      stream.getTracks().forEach((tr) => tr.stop());
    }
    if (job.stop) return null;
    return { blob: new Blob(chunks, { type: type.split(';')[0] }), ext: type.startsWith('video/mp4') ? 'mp4' : 'webm', skipped };
  }

  function saveBlob(blob, name) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }

  function renderVideoEst() {
    const f = el.videoForm.elements;
    const s = (videoFrames(f.range.value).length * Number(f.frame.value)) / 1000;
    // Short videos keep a tenth of a second, which fmtGap would round away.
    const dur = s < 60 ? t('video.sec', { n: fmtNum(s, s < 10 && s % 1 ? 1 : 0) }) : fmtGap(s);
    el.videoEst.textContent = t('video.est', { dur });
  }

  function showVideoError(msg) {
    el.videoError.hidden = !msg;
    el.videoError.textContent = msg;
    if (msg) announce(msg, true);
  }

  function setVideoBusy(on) {
    el.videoProgress.hidden = !on;
    el.videoStart.classList.toggle('loading', on);
    el.videoStart.disabled = on || !videoType();
    for (const n of el.videoForm.querySelectorAll('.video-range, .video-opts')) n.inert = on;
    if (on) { el.videoBar.value = 0; el.videoStep.textContent = ''; }
  }

  // The dialog's text that depends on the language or the counts.
  function renderVideoText() {
    const frame = el.videoFrame.value || '200';
    el.videoFrame.innerHTML = FRAME_MS.map((ms) => `<option value="${ms}">${esc(t('video.sec', { n: ms / 1000 }))}</option>`).join('');
    el.videoFrame.value = frame;
    $('#video-recent').textContent = t('video.recent', { n: reel.items.length });
    $('#video-picked').textContent = t('video.picked', { n: state.selected.size });
    renderVideoEst();
  }

  function openVideo(range) {
    if (!state.admin || videoJob) return;
    const f = el.videoForm.elements;
    renderVideoText();
    const recent = reel.items.length;
    const picked = state.selected.size;
    f.range[0].disabled = recent < 2;
    f.range[1].disabled = picked < 2;
    f.range.value = (range === 'picked' && picked >= 2) || recent < 2 ? 'picked' : 'recent';
    setVideoBusy(false);
    showVideoError(!videoType() ? t('video.unsupported') : recent < 2 && picked < 2 ? t('video.empty') : '');
    if (recent < 2 && picked < 2) el.videoStart.disabled = true;
    renderVideoEst();
    openDialog(el.videoDialog);
    if (!el.videoStart.disabled) el.videoStart.focus();
  }

  el.videoForm.addEventListener('change', renderVideoEst);
  el.videoForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (videoJob || !state.admin) return;
    const f = el.videoForm.elements;
    const frames = videoFrames(f.range.value);
    if (frames.length < 2) { showVideoError(t('video.empty')); return; }
    showVideoError('');
    const job = { stop: false, wake: new Set() }; // wake: the waits Cancel ends early
    videoJob = job;
    setVideoBusy(true);
    try {
      const out = await recordVideo(frames, f.quality.value, Number(f.frame.value), job, (k, n) => {
        el.videoBar.value = k / n;
        el.videoStep.textContent = k < n ? t('video.progress', { k: fmtNum(k), n: fmtNum(n) }) : t('video.finishing');
      });
      if (!out || job.stop) return;
      const stamp = (fr) => (/^\d{8}-\d{4}/.exec(fr.name) || ['video'])[0];
      saveBlob(out.blob, `magma-${stamp(frames[0])}_${stamp(frames[frames.length - 1])}.${out.ext}`);
      toast(out.skipped ? t('video.doneSkipped', { n: out.skipped }) : t('video.done'), 'ok');
      closeDialog(el.videoDialog, true);
    } catch (err) {
      if (!job.stop) showVideoError(t('video.failed', { msg: err.message }));
    } finally {
      if (videoJob === job) videoJob = null;
      setVideoBusy(false);
    }
  });
  // Closing the dialog (Cancel, Esc, signing out) stops the recording at once, not when the closing animation ends,
  // so a recording finishing meanwhile is not saved.
  function stopVideo() {
    if (videoJob) { videoJob.stop = true; for (const wake of videoJob.wake) wake(); }
    return true;
  }
  el.videoDialog.beforeClose = stopVideo;
  el.videoDialog.addEventListener('close', stopVideo);
  el.reelVideo.addEventListener('click', () => openVideo('recent'));
  el.selVideo.addEventListener('click', () => openVideo('picked'));
  el.selCompare.addEventListener('click', comparePicked);

  // ---------- notices ----------
  // Visitors only see published notices. The bell glows while one is newer than the last
  // "mark as read", which each browser keeps for itself; nothing ever opens on its own.
  const notices = { items: [], stamp: undefined, seen: Date.parse(store.get('noticeSeen', '')) || 0 };
  const noticeTime = (n) => new Date(n.published).getTime();
  const isUnread = (n) => noticeTime(n) > notices.seen;

  // stamp is the newest publish time the image list reports; a change means the list is stale.
  async function checkNotices(stamp) {
    if (stamp === notices.stamp) return;
    const before = notices.stamp;
    notices.stamp = stamp;
    if (!(await loadNotices()) && notices.stamp === stamp) notices.stamp = before; // the next answer asks again
  }

  async function loadNotices() {
    try {
      notices.items = (await api('/api/notices')).items;
    } catch (e) { return false; }
    renderBell();
    if (el.noticeDialog.open) renderNotices();
    return true;
  }

  function renderBell() {
    const n = notices.items.filter(isUnread).length;
    const label = n ? t('bell.unread', { n }) : t('bell.label');
    el.noticeBtn.classList.toggle('unread', n > 0);
    el.noticeBtn.title = t('bell.tip', { label });
    el.noticeBtn.setAttribute('aria-label', label);
    renderBanner();
  }

  // The newest unread notice also shows as a strip above the picture until it is read or dismissed.
  function renderBanner() {
    const n = notices.items.find(isUnread);
    el.noticeBanner.hidden = !n;
    if (n) el.noticeBannerTitle.textContent = n.title;
  }
  // Opening the notices from the strip reads them; they are marked once the dialog closes, so its "new" tags still show.
  let readOnClose = false;
  $('#notice-banner-open').addEventListener('click', () => { readOnClose = true; openNotices(); });
  $('#notice-banner-close').addEventListener('click', () => { if (notices.items.length) setNoticesSeen(noticeTime(notices.items[0])); });
  el.noticeDialog.addEventListener('close', () => {
    if (readOnClose && notices.items.length) setNoticesSeen(noticeTime(notices.items[0]));
    readOnClose = false;
  });

  // Plain text with line breaks kept; only http(s) addresses become links.
  function linkify(text) {
    let out = '';
    let last = 0;
    for (const m of text.matchAll(/https?:\/\/[^\s<>"'，。；！？、）》」]+/g)) {
      const url = m[0].replace(/[.,;:!?)\]]+$/, '');
      out += esc(text.slice(last, m.index)) + `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(url)}</a>`;
      last = m.index + url.length;
    }
    return out + esc(text.slice(last));
  }

  function noticeHTML(n, lead = false) {
    const d = new Date(n.published);
    const unread = isUnread(n);
    const edited = new Date(n.updated) - d > 60000;
    return `<article class="notice${lead ? ' lead' : ''}${unread ? ' unread' : ''}">
      <p class="notice-meta">${unread ? `<span class="notice-new">${t('notice.new')}</span>` : ''}<time datetime="${esc(n.published)}" title="${esc(fmtFull(d))}">${fmtDay(d)} ${fmtHM(d)}</time>${edited ? `<span title="${esc(fmtFull(new Date(n.updated)))}">${t('notice.edited')}</span>` : ''}</p>
      <h3>${esc(n.title)}</h3>
      ${n.body ? `<div class="notice-text">${linkify(n.body)}</div>` : ''}
    </article>`;
  }

  // The newest notice is shown in full; earlier ones fold away, opened when one of them is unread.
  function renderNotices() {
    const [lead, ...older] = notices.items;
    el.noticeActions.hidden = !notices.items.some(isUnread);
    if (!lead) {
      el.noticeList.innerHTML = `<p class="notice-empty"><svg class="mascot" aria-hidden="true"><use href="#mascot-sleep"/></svg>${t('notice.empty')}</p>`;
      return;
    }
    const wasOpen = el.noticeList.querySelector('.notice-history')?.open;
    el.noticeList.innerHTML = noticeHTML(lead, true) + (older.length
      ? `<details class="notice-history"${wasOpen || older.some(isUnread) ? ' open' : ''}><summary><svg><use href="#i-right"/></svg>${t('notice.history', { n: older.length })}</summary>${older.map((n) => noticeHTML(n)).join('')}</details>`
      : '');
  }

  function openNotices() {
    renderNotices();
    openDialog(el.noticeDialog);
    el.noticeList.scrollTop = 0;
    loadNotices();
  }

  function setNoticesSeen(t) {
    notices.seen = Math.max(notices.seen, t);
    store.set('noticeSeen', new Date(notices.seen).toISOString());
    renderBell();
    if (el.noticeDialog.open) renderNotices();
  }

  // ---------- events: header & gallery ----------
  document.querySelectorAll('.seg [data-view]').forEach((b) => b.addEventListener('click', () => setView(b.dataset.view)));
  el.sort.addEventListener('click', toggleSort);
  el.size.addEventListener('change', () => go(1, { size: Number(el.size.value) }));
  el.group.addEventListener('click', toggleGroup);
  el.selectMode.addEventListener('click', toggleSelecting);
  el.theme.addEventListener('click', toggleTheme);
  el.lang.addEventListener('click', toggleLang);
  el.noticeBtn.addEventListener('click', openNotices);
  $('#notice-read').addEventListener('click', () => {
    if (!notices.items.length) return;
    setNoticesSeen(noticeTime(notices.items[0]));
    toast(t('notice.markedRead'), 'ok');
  });
  // Another tab marked the notices read.
  window.addEventListener('storage', (e) => {
    if (e.key !== 'mv.noticeSeen') return;
    notices.seen = Date.parse(e.newValue || '') || 0;
    renderBell();
    if (el.noticeDialog.open) renderNotices();
  });
  $('#brand').addEventListener('click', (e) => {
    e.preventDefault();
    goNewest();
  });

  el.gallery.addEventListener('click', (e) => {
    if (e.target.closest('[data-retry]')) { followHash(true); return; }
    const head = e.target.closest('.group-check');
    if (head) {
      const h = head.closest('.group-title');
      const from = Number(h.dataset.from);
      const to = Number(h.dataset.to);
      if (h.classList.contains('selected')) {
        for (let i = from; i <= to; i++) state.selected.delete(state.items[i].name);
      } else {
        selectRange(from, to);
      }
      state.lastIndex = to;
      renderSelection();
      return;
    }
    const tile = e.target.closest('.tile[data-i]');
    if (!tile) return;
    const i = Number(tile.dataset.i);
    const it = state.items[i];
    if (e.target.closest('.tile-check') || (e.target.closest('.tile-open') && selecting())) {
      if (e.shiftKey && state.lastIndex !== null && state.lastIndex !== i && state.items[state.lastIndex]) selectRange(state.lastIndex, i);
      else if (toggleSelect(it.name) && state.selected.has(it.name)) burstFrom(e.target.closest('.tile-check, .tile-open') || tile, e);
      state.lastIndex = i;
      renderSelection();
    } else if (e.target.closest('.tile-open')) {
      openLightbox(i, 0, tile.querySelector('.tile-open img'));
    }
  });

  // On touch screens a long press on a picture starts selecting with it, as in a phone's photo gallery.
  let press = null;
  let swallowClick = false; // the press selected; the click that ends the same gesture is not a tap
  el.gallery.addEventListener('pointerdown', (e) => {
    endPress();
    swallowClick = false;
    if (e.pointerType !== 'touch' || selecting() || !e.target.closest('.tile-open')) return;
    const tile = e.target.closest('.tile[data-i]');
    if (!tile) return;
    press = { x: e.clientX, y: e.clientY, timer: setTimeout(() => {
      press = null;
      const i = Number(tile.dataset.i);
      const it = state.items[i];
      if (!it || !tile.isConnected) return;
      swallowClick = true;
      setSelectMode(true);
      if (!state.selected.has(it.name) && toggleSelect(it.name)) {
        state.lastIndex = i;
        burstFrom(tile.querySelector('.tile-check'));
      }
      renderSelection();
      if (navigator.vibrate) navigator.vibrate(15);
    }, 500) };
  });
  function endPress() {
    if (press) clearTimeout(press.timer);
    press = null;
  }
  el.gallery.addEventListener('pointermove', (e) => { if (press && Math.hypot(e.clientX - press.x, e.clientY - press.y) > 10) endPress(); });
  el.gallery.addEventListener('pointermove', onGalleryPointer);
  el.gallery.addEventListener('pointerleave', onGalleryPointer);
  el.gallery.addEventListener('pointerup', endPress);
  el.gallery.addEventListener('pointercancel', () => { endPress(); swallowClick = false; });
  // The click that ends a long press must not toggle the picture straight back, nor the press open a context menu.
  el.gallery.addEventListener('click', (e) => {
    if (swallowClick) { swallowClick = false; e.stopImmediatePropagation(); e.preventDefault(); }
  }, true);
  el.gallery.addEventListener('contextmenu', (e) => { if (press || swallowClick) e.preventDefault(); });

  // The hero may already show a newer picture than the gallery holds; catch the gallery up first.
  async function openLatest() {
    const name = el.now.dataset.name;
    if (!name) return;
    reelStop();
    let i = state.items.findIndex((it) => it.name === name);
    // A picture entry being restored (or whose restore failed) is taken over rather than a new one added.
    const takeover = state.lbIndex < 0 && (lbHistory || (linkFailedRestore && location.hash.startsWith('#img=')));
    if (i >= 0 && takeover) lbHistory = true; // openLightbox renames the entry
    if (i < 0) {
      // Renamed to this picture and restored like a link, so a failure leaves Retry on it.
      if (takeover) {
        setHash(imgHash(name), false, history.state);
        openLinked(name, { restore: true });
        return;
      }
      // On page one the hero is usually just newer than the gallery: a quiet refresh catches it up. A route taken
      // meanwhile (a day, a page) wins over this click; polling waits for it, as for any foreground load.
      if (onFirstPage() && !aim) {
        leaveRoute();
        const seq = routeSeq;
        foreground++;
        busy(true);
        let ok;
        try { ok = await load({ silent: true, guard: () => seq === routeSeq }); } finally { foreground--; busy(false); }
        if (ok === false) toast(t('load.failedLater'), 'error');
        if (!ok) return;
        i = state.items.findIndex((it) => it.name === name);
      }
      // Not on this page (an older reel frame, say) the picture gets an entry of its own: its page is shown under it,
      // and closing goes back to the entry left, which shows its page again.
      if (i < 0) { openLinked(name, { push: true }); return; }
    }
    openLightbox(i, 0, el.nowImg);
  }
  $('#now-open').addEventListener('click', openLatest);
  $('#now-zoom').addEventListener('click', openLatest);

  // Paging redraws the pager; focus returns to the same control so Enter keeps paging, and the new page is announced.
  // focus names that control: 'prev', 'next', 'jump', 'current', or null when paging started elsewhere.
  async function turnPage(page, focus = null) {
    if (!(await go(page))) return;
    announce(t('pager.at', { page: fmtNum(state.page), pages: fmtNum(state.pages) }));
    const active = document.activeElement;
    if (!focus || (active && active !== document.body && !el.pager.contains(active))) return;
    const target = focus === 'jump' ? el.pager.querySelector('.jump input')
      : focus === 'current' ? null : el.pager.querySelector(`.step.${focus}:not(:disabled)`);
    const node = target && target.offsetParent ? target : el.pager.querySelector('[aria-current="page"]');
    if (node) node.focus({ preventScroll: true });
  }
  el.pager.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-page]');
    if (!b || b.disabled) return;
    turnPage(Number(b.dataset.page), b.classList.contains('prev') ? 'prev' : b.classList.contains('next') ? 'next' : 'current');
  });
  el.pager.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || !e.target.matches('.jump input')) return;
    turnPage(Math.min(Math.max(1, Number(e.target.value) || 1), state.pages), 'jump');
  });

  $('#sel-clear').addEventListener('click', clearSelection);
  $('#sel-page').addEventListener('click', () => {
    const names = state.items.map((it) => it.name);
    // With the whole page picked already, it takes the page back out, as a day's check does.
    if (names.every((n) => state.selected.has(n))) names.forEach((n) => state.selected.delete(n));
    else for (const n of names) if (!state.selected.has(n) && !toggleSelect(n)) break;
    renderSelection();
  });
  $('#sel-zip').addEventListener('click', async () => {
    const names = [...state.selected];
    if (!names.length) return;
    if (await (names.length === 1 ? downloadFile(boardURL(`/download/${enc(names[0])}`)) : downloadZip(names))) toast(t('sel.started', { n: names.length }), 'ok');
  });
  // Every download link is checked first, the smaller sizes in the detail panel included; clicks with a modifier keep
  // the browser's own handling (new tab, save as).
  document.addEventListener('click', (e) => {
    const a = e.target.closest('a[href^="/download/"]:not([data-checked]), a[download]:is([href^="/preview/"], [href^="/thumb/"]):not([data-checked])');
    if (!a || e.defaultPrevented || e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    const href = a.getAttribute('href');
    if (new URL(href, location.href).pathname === '/download/all') preflight(href + '&check=1').then((ok) => ok && download(href));
    else downloadFile(href, a.getAttribute('download') || '');
  });
  // Capture runs before a button removes or moves itself (e.g. Retry or tour steps); skip modal dialogs in the top layer.
  document.addEventListener('click', (e) => {
    const btn = e.button === 0 && e.target instanceof Element && e.target.closest('.btn.primary');
    if (!btn || btn.matches(':disabled') || btn.classList.contains('loading') || btn.getAttribute('aria-disabled') === 'true' || btn.getAttribute('aria-busy') === 'true' || btn.closest('dialog')) return;
    burstFrom(btn, e);
  }, true);

  // ---------- events: lightbox ----------
  $('#lb-close').addEventListener('click', () => closeLightbox());
  el.lbPrev.addEventListener('click', () => step(-1));
  el.lbNext.addEventListener('click', () => step(1));
  el.lbSelect.addEventListener('click', lbToggleSelect);
  el.lbZoom.addEventListener('click', () => toggleZoom());
  el.lbCompare.addEventListener('click', () => {
    cmp.on = !cmp.on;
    if (cmp.on) { resetZoom(); maybeTour(); }
    renderCmp();
  });
  el.cmpBar.addEventListener('click', (e) => {
    const b = e.target.closest('[data-mode]');
    if (!b) return;
    cmp.mode = b.dataset.mode;
    renderCmp();
  });
  // Dragging on the pictures moves the cut. Touches there stay there in either mode: a swipe would move the picture
  // under the overlay and change pictures.
  let cmpDrag = null;
  const cmpAt = (e) => { const r = el.cmp.getBoundingClientRect(); setCmpPos(((e.clientX - r.left) / r.width) * 100); };
  el.cmp.addEventListener('pointerdown', (e) => {
    if (cmp.mode !== 'slide' || e.button !== 0) return;
    e.preventDefault();
    cmpDrag = e.pointerId;
    el.cmp.setPointerCapture(e.pointerId);
    cmpAt(e);
    el.cmpLine.focus({ preventScroll: true });
  });
  el.cmp.addEventListener('pointermove', (e) => { if (e.pointerId === cmpDrag) cmpAt(e); });
  const endCmpDrag = (e) => { if (e.pointerId === cmpDrag) cmpDrag = null; };
  el.cmp.addEventListener('pointerup', endCmpDrag);
  el.cmp.addEventListener('pointercancel', endCmpDrag);
  el.cmp.addEventListener('touchstart', (e) => e.stopPropagation(), { passive: true });
  el.cmpLine.addEventListener('keydown', (e) => {
    const k = { ArrowLeft: -5, ArrowRight: 5, Home: -100, End: 100 }[e.key];
    if (k === undefined) return;
    e.preventDefault();
    e.stopPropagation(); // the arrows move the cut here, not to another picture
    setCmpPos(cmp.pos + (e.shiftKey ? k / 5 : k));
  });
  el.lbImg.addEventListener('load', () => { if (cmp.on) placeCmp(); });
  for (const btn of [el.lbLink, el.lbpSize]) {
    btn.addEventListener('click', () => (menuBtn === btn ? closeMenu(true) : openMenu(btn)));
  }
  el.lbMenu.addEventListener('click', (e) => {
    const b = e.target.closest('[data-fmt]');
    if (!b) return;
    closeMenu(true);
    copyLink(b.dataset.fmt, b.textContent);
  });
  el.lbpSizeMenu.addEventListener('click', (e) => { if (e.target.closest('a')) closeMenu(true); });
  $('#lbp-share').addEventListener('click', async (e) => {
    const chip = e.target.closest('.chip');
    if (chip && await copyLink(chip.dataset.fmt, chip.textContent)) replay(chip, 'done');
  });
  el.lbInfo.addEventListener('click', () => setInfo(!el.lb.classList.contains('info-open'), true));
  $('#lbp-close').addEventListener('click', () => setInfo(false));
  document.addEventListener('pointerdown', (e) => {
    if (menuBtn && !menuBtn.parentElement.contains(e.target) && !e.target.closest('#tour')) closeMenu();
  });
  el.lb.addEventListener('click', (e) => {
    if (zoom.on || !(e.target === el.lb || e.target === el.lbStage || e.target.classList.contains('lb-foot'))) return;
    // An open detail sheet is put away first, as with Esc.
    if (sheetOpen()) setInfo(false);
    else closeLightbox();
  });

  // Mouse: click zooms towards the pointer, the wheel zooms smoothly, drag pans while zoomed.
  let drag = null;
  let dragMoved = false;
  let lastTouch = 0; // clicks synthesized from taps are handled by the touch code
  el.lbImg.addEventListener('click', (e) => {
    if (Date.now() - lastTouch < 700) return;
    if (dragMoved) { dragMoved = false; return; }
    if (sheetOpen() && !zoom.on) setInfo(false); // as with a tap
    else toggleZoom(e.clientX, e.clientY);
  });
  let wheelTimer;
  el.lbStage.addEventListener('wheel', (e) => {
    if (state.lbIndex < 0) return;
    e.preventDefault();
    const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
    // Trackpad pinches arrive as ctrl+wheel with small deltas.
    const k = e.ctrlKey ? 0.01 : 0.002;
    el.lbStage.classList.add('wheeling');
    clearTimeout(wheelTimer);
    wheelTimer = setTimeout(() => el.lbStage.classList.remove('wheeling'), 160);
    zoomTo(zoom.s * Math.exp(-dy * k), e.clientX, e.clientY);
  }, { passive: false });
  el.lbImg.addEventListener('pointerdown', (e) => {
    dragMoved = false;
    if (!zoom.on || e.button !== 0) return;
    e.preventDefault();
    drag = { id: e.pointerId, x: e.clientX - zoom.x, y: e.clientY - zoom.y, sx: e.clientX, sy: e.clientY };
    el.lbImg.setPointerCapture(e.pointerId);
    el.lbStage.classList.add('dragging');
  });
  el.lbImg.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    if (Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy) > 4) dragMoved = true;
    zoom.x = e.clientX - drag.x;
    zoom.y = e.clientY - drag.y;
    clampPan();
    applyZoom();
  });
  const endDrag = (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    drag = null;
    el.lbStage.classList.remove('dragging');
  };
  el.lbImg.addEventListener('pointerup', endDrag);
  el.lbImg.addEventListener('pointercancel', endDrag);

  // Touch: swipe sideways to change pictures, swipe down to close, pinch or double tap to zoom,
  // a single tap on the picture hides or shows the controls.
  let touch = null;
  let pinch = null;
  let lastTap = 0;
  let tapTimer = 0;
  const span = (ts) => Math.hypot(ts[0].clientX - ts[1].clientX, ts[0].clientY - ts[1].clientY);
  el.lbStage.addEventListener('touchstart', (e) => {
    if (e.touches.length === 2) {
      touch = null;
      drag = null;
      pinch = { d: span(e.touches), s: zoom.s };
      el.lbStage.classList.add('dragging');
      return;
    }
    if (e.touches.length !== 1) { touch = null; return; }
    const t = e.touches[0];
    touch = { x: t.clientX, y: t.clientY, dx: 0, dy: 0, axis: null, swipe: !zoom.on, onImg: e.target === el.lbImg };
  }, { passive: true });
  el.lbStage.addEventListener('touchmove', (e) => {
    if (pinch && e.touches.length === 2) {
      const [a, b] = e.touches;
      zoomTo(pinch.s * span(e.touches) / pinch.d, (a.clientX + b.clientX) / 2, (a.clientY + b.clientY) / 2);
      return;
    }
    if (!touch) return;
    const t = e.touches[0];
    touch.dx = t.clientX - touch.x;
    touch.dy = t.clientY - touch.y;
    if (!touch.axis && Math.hypot(touch.dx, touch.dy) > 10) touch.axis = Math.abs(touch.dx) > Math.abs(touch.dy) ? 'x' : 'y';
    if (!touch.swipe || !touch.axis) return;
    el.lbStage.classList.add('dragging');
    if (touch.axis === 'x') {
      el.lbImg.style.transform = `translateX(${touch.dx}px)`;
    } else if (touch.dy > 0) {
      el.lbImg.style.transform = `translateY(${touch.dy}px) scale(${1 - Math.min(touch.dy / 1500, 0.15)})`;
      el.lb.style.setProperty('--lb-fade', String(1 - Math.min(touch.dy / 600, 0.5)));
    }
  }, { passive: true });
  const endTouch = (x, y) => {
    lastTouch = Date.now();
    if (!touch) return;
    const { dx, dy, axis, swipe, onImg } = touch;
    touch = null;
    el.lbStage.classList.remove('dragging');
    el.lb.style.removeProperty('--lb-fade');
    if (swipe) el.lbImg.style.transform = '';
    if (!axis) {
      const now = Date.now();
      clearTimeout(tapTimer);
      if (x !== undefined && now - lastTap < 300) {
        lastTap = 0;
        toggleZoom(x, y);
      } else {
        lastTap = now;
        // With the detail sheet open a tap gives the picture its space back; otherwise it hides the controls.
        if (onImg) tapTimer = setTimeout(() => { if (sheetOpen()) setInfo(false); else el.lb.classList.toggle('chrome-off'); }, 300);
      }
      return;
    }
    if (!swipe) return;
    if (axis === 'x' && Math.abs(dx) > 60) step(dx < 0 ? 1 : -1);
    else if (axis === 'y' && dy > 100) closeLightbox();
  };
  el.lbStage.addEventListener('touchend', (e) => {
    if (pinch) {
      if (e.touches.length < 2) { pinch = null; el.lbStage.classList.remove('dragging'); }
      lastTouch = Date.now();
      return;
    }
    const t = e.changedTouches[0];
    endTouch(t && t.clientX, t && t.clientY);
  });
  el.lbStage.addEventListener('touchcancel', () => {
    pinch = null;
    lastTap = 0;
    el.lbStage.classList.remove('dragging');
    endTouch();
  });

  window.addEventListener('popstate', () => {
    if (!boards.ready) return;
    if (new URLSearchParams(location.search).get('board') !== boards.query) {
      const id = boardFromURL();
      switchBoard(id);
      return;
    }
    if (expectPop) {
      expectPop = false;
    } else if (lbHistory) {
      lbHistory = false;
      closeLightbox(true);
    } else {
      return;
    }
    // Stepping across pages in the lightbox moved the page; keep it rather than the older entry's hash. A jump further
    // back through the history menu lands elsewhere, and hashchange shows that entry's page instead.
    if (location.hash === lbBase) writeHash();
  });

  // ---------- calendar: pictures per day, deeper = more; a day opens the page holding it ----------
  const cal = { month: null }; // first day of the month shown
  const calBtn = $('#cal-btn');
  const calBox = $('#cal');
  function monthStart(d) { return new Date(d.getFullYear(), d.getMonth(), 1); }
  function renderCal() {
    const m = cal.month;
    const first = overview.first ? monthStart(new Date(overview.first)) : m;
    const last = monthStart(new Date());
    $('#cal-title').textContent = new Intl.DateTimeFormat(i18n.locale, { year: 'numeric', month: 'long' }).format(m);
    $('#cal-prev').disabled = m <= first;
    $('#cal-next').disabled = m >= last;
    const days = new Date(m.getFullYear(), m.getMonth() + 1, 0).getDate();
    const counts = [];
    for (let d = 1; d <= days; d++) counts.push((overview.days.get(fmtDate(new Date(m.getFullYear(), m.getMonth(), d))) || { count: 0 }).count);
    const peak = Math.max(1, ...counts);
    const wd = new Intl.DateTimeFormat(i18n.locale, { weekday: 'narrow' });
    // Weeks start on Monday; 2024-01-01 was one.
    let html = [0, 1, 2, 3, 4, 5, 6].map((i) => `<span class="cal-wd" aria-hidden="true">${wd.format(new Date(2024, 0, 1 + i))}</span>`).join('');
    html += '<span></span>'.repeat((m.getDay() + 6) % 7);
    const today = fmtDate(new Date());
    counts.forEach((n, i) => {
      const d = new Date(m.getFullYear(), m.getMonth(), i + 1);
      const key = fmtDate(d);
      // The square root keeps a quiet day visible beside a busy one, as on the reel.
      const level = n ? Math.max(1, Math.ceil(Math.sqrt(n / peak) * 4)) : 0;
      const label = `${fmtDay(d)} · ${n ? t('cal.count', { n }) : t('cal.empty')}`;
      const shown = state.date && state.date.key === key;
      html += `<button type="button" class="cal-day l${level}${key === today ? ' today' : ''}"${shown ? ' aria-current="date"' : ''} data-date="${key}" aria-label="${esc(label)}" title="${esc(label)}"${n ? '' : ' disabled'}>${i + 1}</button>`;
    });
    $('#cal-grid').innerHTML = html;
  }
  function openCal() {
    const top = state.items[0];
    cal.month = monthStart(state.date ? new Date(state.date.key + 'T00:00') : top ? new Date(top.time) : new Date());
    renderCal();
    calBox.hidden = false;
    calBtn.setAttribute('aria-expanded', 'true');
    // Without overview data every day is disabled; focus the box itself so its keys stay in the calendar.
    (calBox.querySelector('.cal-day[aria-current]:not(:disabled)') || calBox.querySelector('.cal-day:not(:disabled), .cal-head .icon-btn:not(:disabled)') || calBox).focus();
    if (!overview.days.size) loadOverview().then(() => { if (!calBox.hidden) renderCal(); });
  }
  function closeCal(refocus = false) {
    if (calBox.hidden) return;
    calBox.hidden = true;
    calBtn.setAttribute('aria-expanded', 'false');
    if (refocus) calBtn.focus();
  }
  calBtn.addEventListener('click', () => (calBox.hidden ? openCal() : closeCal(true)));
  $('#cal-prev').addEventListener('click', () => { cal.month = new Date(cal.month.getFullYear(), cal.month.getMonth() - 1, 1); renderCal(); });
  $('#cal-next').addEventListener('click', () => { cal.month = new Date(cal.month.getFullYear(), cal.month.getMonth() + 1, 1); renderCal(); });
  $('#cal-grid').addEventListener('click', (e) => {
    const b = e.target.closest('.cal-day');
    if (!b || b.disabled) return;
    closeCal(true);
    goDate(b.dataset.date);
  });
  // Keys pressed in the calendar are its own; page shortcuts (arrows turn pages, L switches language) must not fire.
  calBox.addEventListener('keydown', (e) => {
    e.stopPropagation();
    const move = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[e.key];
    if (move && e.target.matches('.cal-day')) {
      e.preventDefault();
      // On to the next day with pictures that way; days without any are skipped.
      const days = [...calBox.querySelectorAll('.cal-day')];
      let i = days.indexOf(e.target) + move;
      while (days[i] && days[i].disabled) i += move;
      if (days[i]) days[i].focus();
    }
    if (e.key === 'Escape') { e.preventDefault(); closeCal(true); }
  });
  document.addEventListener('pointerdown', (e) => { if (!calBox.hidden && !e.target.closest('.cal-wrap')) closeCal(); });
  calBox.addEventListener('focusout', (e) => { if (e.relatedTarget && !e.relatedTarget.closest('.cal-wrap')) closeCal(); });

  // ---------- keyboard ----------
  function lightboxKey(e) {
    if (menuBtn && menuKey(e)) return;
    const pan = { ArrowLeft: [80, 0], ArrowRight: [-80, 0], ArrowUp: [0, 80], ArrowDown: [0, -80] }[e.key];
    const k = e.key.toLowerCase();
    // Zoomed so little that the picture still fits across, left and right go on changing pictures.
    if (pan && zoom.on && (!pan[0] || panRoom()[0] > 0)) panBy(...pan);
    // Esc undoes one layer at a time: the zoom, then the detail sheet, then the lightbox.
    else if (e.key === 'Escape') {
      if (zoom.on) resetZoom();
      else if (sheetOpen()) setInfo(false);
      else closeLightbox();
    }
    else if (e.key === 'ArrowLeft') step(-1);
    else if (e.key === 'ArrowRight') step(1);
    else if (k === 'z') toggleZoom();
    else if (k === 'x') lbToggleSelect();
    else if (k === 'i') setInfo(!el.lb.classList.contains('info-open'), true);
    else if (k === 'c') { if (el.lb.classList.contains('info-open')) copyLink('url'); else openMenu(el.lbLink); }
    else if (k === 'd') el.lbDownload.click();
    else return;
    e.preventDefault();
  }

  document.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented) return;
    if (state.lbIndex >= 0) { lightboxKey(e); return; }
    if (menuBtn && menuKey(e)) return;
    if (document.querySelector('dialog[open]') || (e.target instanceof Element && e.target.closest('input, select, textarea, [contenteditable]'))) return;
    const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    const at = (aim || state).page; // pressed again before the page is there, an arrow goes on from the page asked for
    if (k === 'ArrowLeft' && at > 1) turnPage(at - 1);
    else if (k === 'ArrowRight' && at < state.pages) turnPage(at + 1);
    else if (k === '1' || k === '2') setView(VIEWS[k - 1]);
    else if (k === 's') toggleSelecting();
    else if (k === 't') toggleTheme();
    else if (k === 'l') toggleLang();
    else if (k === 'o') toggleSort();
    else if (k === 'g') toggleGroup();
    else if (k === 'p' && !el.reel.hidden && !el.now.hidden) reelPlay();
    else if ((k === ',' || k === '.') && !el.reel.hidden && !el.now.hidden) { nowStep(k === ',' ? -1 : 1); }
    else if ((k === '[' || k === ']') && !el.reel.hidden && !el.now.hidden) stepReelSpeed(k === '[' ? -1 : 1);
    else if (k === '?') openDialog(el.keysDialog);
    else if (k === 'n') openNotices();
    else if (k === 'b' && !el.boardSwitch.hidden) openBoardMenu();
    else if (k === 'Escape' && selecting()) clearSelection();
    else return;
    e.preventDefault();
  });

  // ---------- first-visit tours ----------
  // Each part of the page explains itself once: a spotlight walks over its controls the first time the viewer gets
  // there. Closing it early counts as seen. Steps whose control is not on screen are left out. A step names its
  // control by selector, or by a function when it depends on where the viewer is.
  const firstTileInView = () => {
    const tiles = [...el.gallery.querySelectorAll('.tile')];
    return tiles.find((n) => { const r = n.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight; }) || tiles[0];
  };
  const TOURS = {
    home: [['#board-switch', 'board'], ['#now-view', 'home.now'], ['#reel', 'home.reel'], ['#history-bar .controls', 'home.history'], ['.bar-actions', 'home.bar']],
    admin: [['#acct-console', 'admin.console', { enter: openAcctMenu, leave: () => closeMenu() }],
      ['#acct-fetch', 'admin.fetch', { enter: openAcctMenu, leave: () => closeMenu() }],
      ['#acct-exports', 'admin.exports', { enter: openAcctMenu, leave: () => closeMenu() }], ['#board-switch', 'board']],
    select: [[firstTileInView, 'sel.pick'], ['#selbar', 'sel.bar']],
    lightbox: [['#lb-img', 'lb.stage'], ['#lb-compare', 'lb.compare'], ['.lb-actions', 'lb.tools']],
    compare: [['#lb-cmpbar .lb-seg', 'cmp.modes'], ['#cmp-line', 'cmp.line']],
  };
  const tourEl = { root: $('#tour'), hole: $('#tour-hole'), tip: $('#tour-tip'), title: $('#tour-title'), text: $('#tour-text'),
    dots: $('#tour-dots'), back: $('#tour-back'), next: $('#tour-next') };
  // A tour whose content changed gets a new revision, so viewers who saw the old one are shown it again.
  const TOUR_REV = { admin: '3' };
  const tourSeen = (n) => store.get('tour.' + n) === (TOUR_REV[n] || '1');
  let tour = null;
  let tourTimer = 0;
  let tourMoving = 0;
  const coarse = window.matchMedia('(pointer: coarse)'); // touch screens get wording without keys

  const pick = (sel) => (typeof sel === 'function' ? sel() : $(sel));
  const onScreen = (n) => { if (!n) return false; const r = n.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  function pendingTour() {
    const names = state.lbIndex >= 0 ? ['lightbox', ...(cmp.on ? ['compare'] : [])]
      : state.latest === undefined ? [] : ['home', ...(state.admin ? ['admin'] : []), ...(el.selbar.hidden ? [] : ['select'])];
    return names.find((n) => !tourSeen(n));
  }
  // Called whenever a part of the page may have appeared; waits for it to settle before looking.
  function maybeTour(delay = 800) {
    clearTimeout(tourTimer);
    if (tour) return;
    tourTimer = setTimeout(() => {
      const name = !tour && pendingTour();
      if (!name) return;
      // An open dialog, menu or calendar covers the page; look again once it is gone.
      if (document.querySelector('dialog[open]') || menuBtn || !calBox.hidden) { maybeTour(1000); return; }
      startTour(name);
    }, delay);
  }

  function startTour(name) {
    if (name === 'lightbox' || name === 'compare') el.lb.classList.remove('chrome-off');
    // A step that opens its own menu is checked once the menu is open.
    const steps = TOURS[name].filter(([sel, , hook]) => hook || onScreen(pick(sel)));
    if (!steps.length) return;
    tour = { name, steps, i: 0, target: null, key: '', raf: 0, back: document.activeElement, top: scrollY };
    show(tourEl.root);
    document.documentElement.classList.add('tour-open');
    tourStep(0);
    tourEl.next.focus({ preventScroll: true });
    const follow = () => { if (!tour) return; placeTour(); tour.raf = requestAnimationFrame(follow); };
    follow();
  }

  // done: the viewer closed or finished it, so it is not shown again; otherwise its controls went away and it waits.
  function endTour(done) {
    if (!tour) return;
    const { name, raf, back, top } = tour;
    leaveStep();
    tour = null;
    cancelAnimationFrame(raf);
    if (done) store.set('tour.' + name, TOUR_REV[name] || '1');
    hide(tourEl.root);
    document.documentElement.classList.remove('tour-open');
    if (done && name === 'home') window.scrollTo({ top, behavior: reduced() ? 'auto' : 'smooth' }); // its steps scroll the page
    if (back && back.isConnected) back.focus({ preventScroll: true });
    maybeTour(done ? 400 : 800); // the next part's tour, or this one again once its controls are back
  }

  function tourStep(i) {
    if (!tour) return;
    if (i >= tour.steps.length) { endTour(true); return; }
    leaveStep();
    tour.i = Math.max(0, i);
    const [sel, , hook] = tour.steps[tour.i];
    if (hook) { hook.enter(); tourEl.next.focus({ preventScroll: true }); } // the menu takes focus as it opens
    tour.target = pick(sel);
    // The page scrolls the control into view; the lightbox is fixed and needs none.
    const r = tour.target.getBoundingClientRect();
    if (!el.lb.contains(tour.target) && (r.top < el.bar.offsetHeight || r.bottom > innerHeight)) {
      const top = r.height > innerHeight * 0.6 ? r.top - el.bar.offsetHeight - 24 : r.top + r.height / 2 - innerHeight / 2;
      window.scrollBy({ top, behavior: reduced() ? 'auto' : 'smooth' });
    }
    renderTour();
    // The spotlight glides to the next control; between steps it follows scrolling at once.
    tourEl.root.classList.add('moving');
    clearTimeout(tourMoving);
    tourMoving = setTimeout(() => tourEl.root.classList.remove('moving'), 500);
    replay(tourEl.tip, 'step');
    placeTour(true);
  }

  function leaveStep() {
    const hook = tour && tour.target && tour.steps[tour.i][2];
    if (hook) hook.leave();
  }

  function renderTour() {
    const { steps, i } = tour;
    const key = steps[i][1];
    tourEl.title.textContent = t(key === 'board' ? 'board.tourTitle' : `tour.${key}.title`);
    const touch = coarse.matches && t(`tour.${key}.touch`);
    tourEl.text.textContent = key === 'board' ? t('board.tourText') : touch && touch !== `tour.${key}.touch` ? touch : t(`tour.${key}.text`);
    tourEl.dots.innerHTML = steps.map((s, k) => `<i${k === i ? ' class="on"' : ''}></i>`).join('');
    tourEl.dots.setAttribute('aria-label', t('tour.step', { k: i + 1, n: steps.length }));
    tourEl.dots.hidden = steps.length < 2;
    tourEl.back.hidden = i === 0;
    tourEl.next.textContent = t(i === steps.length - 1 ? 'tour.done' : 'tour.next');
  }

  // Runs every frame while open, so the spotlight stays on its control through scrolling, resizing and reflow.
  function placeTour(force = false) {
    if (!onScreen(tour.target)) { endTour(false); return; }
    const r = tour.target.getBoundingClientRect();
    const vw = innerWidth;
    const vh = innerHeight;
    const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), hi);
    const x = clamp(r.left - 6, 6, vw - 6);
    const y = clamp(r.top - 6, 6, vh - 6);
    const w = clamp(r.right + 6, 6, vw - 6) - x;
    const h = clamp(r.bottom + 6, 6, vh - 6) - y;
    const key = [x, y, w, h, vw, vh].map(Math.round).join();
    if (key === tour.key && !force) return;
    tour.key = key;
    Object.assign(tourEl.hole.style, { left: `${x}px`, top: `${y}px`, width: `${w}px`, height: `${h}px` });
    // Below the control if it fits, else above, else over the bottom of a control that fills the screen.
    const tip = tourEl.tip;
    const tw = tip.offsetWidth;
    const th = tip.offsetHeight;
    let side = 'below';
    let ty = y + h + 14;
    if (ty + th > vh - 16) {
      if (y - 14 - th >= 16) { side = 'above'; ty = y - 14 - th; } else { side = 'over'; ty = vh - th - 16; }
    }
    const tx = clamp(x + w / 2 - tw / 2, 16, vw - tw - 16);
    tip.dataset.side = side;
    tip.style.left = `${tx}px`;
    tip.style.top = `${ty}px`;
    tip.style.setProperty('--ax', `${clamp(x + w / 2 - tx, 24, tw - 24)}px`);
  }

  function tourLang() {
    toggleLang();
    renderTour();
    placeTour(true);
  }
  tourEl.next.addEventListener('click', () => tourStep(tour.i + 1));
  tourEl.back.addEventListener('click', () => tourStep(tour.i - 1));
  $('#tour-close').addEventListener('click', () => endTour(true));
  $('#tour-lang').addEventListener('click', tourLang);
  // Clears every tour, so each part explains itself again, starting with this one.
  $('#replay-tour').addEventListener('click', () => {
    Object.keys(TOURS).forEach((n) => store.set('tour.' + n, '0'));
    maybeTour(0);
  });
  // The page underneath stays put: the tour scrolls to each control itself.
  tourEl.root.addEventListener('wheel', (e) => e.preventDefault(), { passive: false });
  tourEl.root.addEventListener('touchmove', (e) => e.preventDefault(), { passive: false });
  // Ahead of the page's own shortcuts, which must not act on what lies under the tour.
  window.addEventListener('keydown', (e) => {
    if (!tour) return;
    e.stopPropagation();
    const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    if (k === 'Tab') {
      const btns = [...tourEl.root.querySelectorAll('button:not([hidden])')];
      btns[(btns.indexOf(document.activeElement) + (e.shiftKey ? -1 : 1) + btns.length) % btns.length].focus();
    } else if (k === 'Escape') endTour(true);
    else if (k === 'ArrowRight') tourStep(tour.i + 1);
    else if (k === 'ArrowLeft') tourStep(tour.i - 1);
    else if (k === 'l' && !(e.ctrlKey || e.metaKey || e.altKey)) tourLang();
    else return; // Enter and Space press the focused button
    e.preventDefault();
  }, true);

  // ---------- dialogs ----------
  document.querySelectorAll('dialog.modal').forEach((d) => {
    d.addEventListener('cancel', (e) => { e.preventDefault(); closeDialog(d); });
    // A click on the backdrop lands on the dialog itself; ignore drags that started inside it.
    let downOnBackdrop = false;
    d.addEventListener('pointerdown', (e) => { downOnBackdrop = e.target === d; });
    d.addEventListener('click', (e) => { if (e.target === d && downOnBackdrop) closeDialog(d); });
  });
  document.querySelectorAll('dialog [data-close]').forEach((b) => b.addEventListener('click', () => closeDialog(b.closest('dialog'))));
  $('#show-keys').addEventListener('click', () => openDialog(el.keysDialog));

  el.account.addEventListener('click', () => {
    if (state.admin) return menuBtn === el.account ? closeMenu(true) : openAcctMenu();
    el.loginError.hidden = true;
    el.loginForm.reset();
    setPasswordVisible(false);
    openDialog(el.loginDialog);
  });
  el.boardSwitch.addEventListener('click', openBoardMenu);
  el.boardMenu.addEventListener('click', (e) => {
    const item = e.target.closest('[data-board]');
    if (item) switchBoard(item.dataset.board, true);
  });
  $('#login-cancel').addEventListener('click', () => closeDialog(el.loginDialog));

  const pwToggle = $('#pw-toggle');
  function setPasswordVisible(on) {
    el.loginForm.elements.password.type = on ? 'text' : 'password';
    pwToggle.setAttribute('aria-pressed', String(on));
    pwToggle.setAttribute('aria-label', t(on ? 'login.hide' : 'login.show'));
    pwToggle.querySelector('use').setAttribute('href', on ? '#i-eye-off' : '#i-eye');
  }
  pwToggle.addEventListener('click', () => setPasswordVisible(el.loginForm.elements.password.type === 'password'));

  el.loginForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(el.loginForm);
    const btn = el.loginSubmit;
    btn.disabled = true;
    btn.classList.add('loading');
    try {
      await api('/api/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: fd.get('username'), password: fd.get('password') }),
      });
      closeDialog(el.loginDialog);
      toast(t('login.ok'), 'ok');
      state.admin = true;
      await refreshBoards();
      if (!boards.items.some((b) => b.id === state.board)) switchBoard(boardFromURL());
      else { renderBoard(); await load(); }
    } catch (err) {
      el.loginError.innerHTML = `<svg><use href="#i-alert"/></svg>${esc(err.message)}`;
      el.loginError.hidden = false;
      announce(err.message, true);
      replay(el.loginForm, 'shake');
      el.loginForm.elements.password.select();
    } finally {
      btn.disabled = false;
      btn.classList.remove('loading');
    }
  });

  el.acctMenu.addEventListener('click', (e) => {
    if (e.target.closest('#download-all, #acct-console')) closeMenu(true);
    else if (e.target.closest('#acct-video')) { closeMenu(true); openVideo(state.selected.size >= 2 ? 'picked' : 'recent'); }
  });

  $('#now-more').addEventListener('click', (e) => {
    const open = el.now.querySelector('.now-card').classList.toggle('expanded');
    const b = e.currentTarget;
    b.setAttribute('aria-expanded', String(open));
    b.querySelector('span').textContent = t(open ? 'now.less' : 'now.more');
    b.querySelector('span').dataset.i18n = open ? 'now.less' : 'now.more';
  });

  $('#logout').addEventListener('click', async () => {
    closeMenu(true);
    // The session ends only when the response clears the HttpOnly cookie; on failure stay signed in.
    try { await api('/api/logout', { method: 'POST' }); } catch (error) { toast(error.message, 'error'); return; }
    // Guests are capped, so trim an oversized selection.
    if (state.selected.size > state.guestLimit) state.selected = new Set([...state.selected].slice(0, state.guestLimit));
    toast(t('logout.ok'), 'ok');
    state.admin = false;
    await refreshBoards();
    if (!boards.items.some((b) => b.id === state.board)) switchBoard(boardFromURL());
    else { renderBoard(); await load(); }
  });
  el.acctFetch.addEventListener('click', async () => {
    if (!state.board || fetchingBoards.has(state.board)) return;
    const board = state.board;
    fetchingBoards.add(board);
    renderAcct();
    try {
      const s = await api(boardURL('/api/fetch'), { method: 'POST' });
      if (board !== state.board) return;
      const f = s.fetch;
      state.task = Object.assign({}, state.task, {
        paused: f.paused, last_fetched: f.last_fetched, next_run: s.next_run, last_run: f.last_run,
        result: f.result, code: f.code || '', failures: f.failures || 0, retry_at: f.retry_at || '',
      });
      renderTask();
      schedulePoll();
      if (f.result === 'saved') { toast(t('fetch.saved'), 'ok'); await goNewest(); }
      else if (f.result === 'unchanged') toast(t('fetch.unchanged'));
      else toast(t('fetch.failed', { msg: f.message }), 'error');
    } catch (e) {
      if (board === state.board || e.status === 401) handleAuthError(e);
    } finally {
      fetchingBoards.delete(board);
      renderAcct();
    }
  });

  // ---------- polling ----------
  // Checks shortly after each scheduled fetch, and again every few seconds while that fetch is still
  // running, at least once a minute. A new picture always refreshes the hero; the gallery reloads
  // silently when that cannot disrupt the viewer, otherwise a pill offers it.
  let pollTimer = 0;
  let lastPoll = 0;
  let awaitRun = ''; // the scheduled run the next poll looks for
  let awaitUntil = 0;
  function schedulePoll(delay) {
    clearTimeout(pollTimer);
    if (delay === undefined && awaitUntil > Date.now()) delay = 4000; // a page load mid-run keeps watching it
    if (delay === undefined) {
      delay = 60000;
      awaitRun = '';
      awaitUntil = 0;
      const t = state.task;
      if (t && taskState(t) === 'syncing' && validTime(t.next_run) && !backingOff(t)) {
        const wait = new Date(t.next_run) - Date.now() + 5000;
        if (wait <= 65000) { delay = Math.max(wait, 5000); awaitRun = t.next_run; }
      }
    }
    pollTimer = setTimeout(poll, delay);
  }

  // The server answers: whatever a lost connection left missing on the page is asked for again.
  function recover() {
    if (!foreground && el.gallery.querySelector('.load-error')) followHash(true);
    el.gallery.querySelectorAll('.tile-open.failed').forEach((box) => {
      const img = box.querySelector('img');
      box.classList.remove('ready', 'failed');
      img.classList.remove('loaded');
      img.src = img.getAttribute('src');
    });
    if (overview.failed) loadOverview();
    if (el.now.dataset.thumb && !reel.playing && !reel.dragging) renderNow();
    if (lbFailed) sharpen(lbSrcs);
    if (cmp.failed) renderCmp();
  }

  let pollSeq = 0;
  async function poll() {
    clearTimeout(pollTimer);
    if (document.hidden) return; // resumed by visibilitychange
    if (!state.board) { if (!boards.ready) startBoards(); return; }
    lastPoll = Date.now();
    const seq = ++pollSeq;
    let again = false;
    try {
      const d = await api(boardURL('/api/images?page=1&size=12&sort=desc'));
      // Polls overlap when the network comes back mid-tick; only the newest one applies and reschedules.
      if (seq !== pollSeq) return;
      checkNotices(d.notice);
      const t = d.task;
      state.task = t;
      renderTask();
      // last_fetched is the start time of the last successful download, so an older value means the expected run has
      // not finished, or failed (last_run then reaches it with an error); give it up to 45 s. Backoff skips it.
      const since = (v) => validTime(v) && new Date(v) >= new Date(awaitRun) - 1000;
      const finished = since(t.last_fetched) || (since(t.last_run) && t.result === 'error');
      if (awaitRun && taskState(t) === 'syncing' && !finished && !backingOff(t)) {
        if (!awaitUntil) awaitUntil = Date.now() + 45000;
        again = Date.now() < awaitUntil;
      }
      if (!again) awaitUntil = 0;
      const top = d.items[0] || null;
      if (state.latest === undefined) {
        state.latest = top;
      } else if ((top && top.name) !== (state.latest && state.latest.name)) {
        state.latest = top;
        loadOverview();
        if (onFirstPage()) {
          renderNow();
          // Re-rendering would drop keyboard focus anywhere in the history section, the toolbar and pager included.
          const idle = state.lbIndex < 0 && window.scrollY < 400 && !document.querySelector('dialog[open]') &&
            !el.history.contains(document.activeElement) && !foreground;
          if (idle) { await load({ silent: true }); recover(); return; } // load reschedules
        }
        showFresh();
      }
      recover(); // last, so that it asks for what the page shows now
    } catch (e) { /* offline: try again next tick */ }
    schedulePoll(again ? 4000 : undefined);
  }

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { clearFx(); return; }
    tickTimes();
    if (Date.now() - lastPoll > 15000) poll(); else schedulePoll();
  });
  window.addEventListener('offline', () => toast(t('net.offline'), 'error'));
  window.addEventListener('online', () => {
    toast(t('net.online'), 'ok');
    reelRetry();
    if (boards.loading) startBoards(true); else poll();
  });
  setInterval(() => { if (!document.hidden) tickTimes(); }, 1000);

  const freshBtn = $('#fresh-btn');
  function showFresh() {
    const fresh = el.fresh.hidden || el.fresh.classList.contains('leaving');
    show(el.fresh);
    if (fresh && !reduced()) replay(el.fresh, 'arriving');
  }
  el.fresh.addEventListener('animationend', (e) => {
    if (e.animationName === 'nudge') el.fresh.classList.remove('arriving');
  });
  freshBtn.addEventListener('click', async (e) => {
    if (el.fresh.hidden || el.fresh.classList.contains('leaving')) return;
    const wantLand = !reduced() && !document.hidden;
    if (!reduced()) {
      el.fresh.classList.remove('arriving');
      el.fresh.classList.add('launching');
      burstFrom(freshBtn, e, 8, 32);
    }
    hide(el.fresh);
    // goNewest() calls leaveRoute() synchronously, so arm the landing token right after starting it.
    const pending = goNewest();
    const token = wantLand ? (landing = { armed: false, timer: 0, onImg: null }) : null;
    const ok = await pending;
    if (ok === false) {
      if (landing === token) clearLanding();
      showFresh();
      return;
    }
    if (ok !== true || landing !== token) {
      if (landing === token) clearLanding();
      return;
    }
    if (el.now.hidden || reduced() || document.hidden) { clearLanding(); return; }
    token.armed = true;
    token.timer = setTimeout(clearLanding, 3000);
    checkLanding();
  });

  // ---------- layout ----------
  let scrollQueued = false;
  let histShift = 0; // px of the history toolbar hidden under the header while stuck
  let topP = '';
  function onScroll() {
    scrollQueued = false;
    const y = window.scrollY;
    // Once the history toolbar is stuck it draws the header's bottom edge, so the two read as one band.
    const stuck = el.historyBar.getBoundingClientRect().top <= el.bar.offsetHeight - histShift + 1 && y > 4;
    el.historyBar.classList.toggle('stuck', stuck);
    el.bar.classList.toggle('scrolled', y > 4 && !stuck);
    const showTop = y > 800;
    if (showTop) {
      if (el.toTop.classList.contains('fly')) { topFlySeq++; el.toTop.classList.remove('fly'); }
      el.toTop.classList.add('show');
      const max = document.documentElement.scrollHeight - window.innerHeight;
      const p = (max > 0 ? Math.min(1, Math.max(0, y / max)) : 1).toFixed(4);
      if (p !== topP) { topP = p; el.toTop.style.setProperty('--p', p); }
      if (topFly) {
        // Cancel the upward exit if the viewer scrolls back down or pauses below 800px.
        if (y > topFly.y + 4) clearTopFly();
        else {
          topFly.y = y;
          clearTimeout(topFly.timer);
          topFly.timer = setTimeout(clearTopFly, 350);
        }
      }
    } else {
      const wasShown = el.toTop.classList.contains('show');
      el.toTop.classList.remove('show', 'hop');
      if (wasShown && topFly && !reduced()) {
        clearTopFly();
        clearTopLaunch();
        const seq = ++topFlySeq;
        el.toTop.classList.add('fly');
        afterAnimation(el.toTop, () => { if (seq === topFlySeq) el.toTop.classList.remove('fly'); }, 1000);
      } else if (topFly) {
        clearTopFly();
      }
    }
    if (y <= 8) checkLanding();
  }
  window.addEventListener('scroll', () => {
    if (tilt.tile || tilt.raf) clearTilt();
    if (scrollQueued) return;
    scrollQueued = true;
    requestAnimationFrame(onScroll);
  }, { passive: true });
  el.toTop.addEventListener('animationend', (e) => {
    if (e.target === el.toTop && e.animationName === 'top-squash') clearTopLaunch();
    else if (e.animationName === 'nudge') el.toTop.classList.remove('hop');
  });
  // Trigger hover hop on pointerenter so finishing a click launch under a stationary cursor does not hop again.
  el.toTop.addEventListener('pointerenter', (e) => {
    if (e.pointerType !== 'touch' && !reduced() && el.toTop.classList.contains('show') && !el.toTop.classList.contains('launch')) {
      replay(el.toTop, 'hop');
    }
  });
  el.toTop.addEventListener('click', (e) => {
    if (!el.toTop.classList.contains('show')) return;
    if (!reduced()) {
      el.toTop.classList.remove('hop');
      if (!el.toTop.classList.contains('launch')) {
        burstFrom(el.toTop, e, 6, 30);
        el.toTop.classList.add('launch');
        topLaunchTimer = setTimeout(clearTopLaunch, 1000);
      }
      clearTopFly();
      topFly = { y: window.scrollY, timer: setTimeout(clearTopFly, 1000) };
    }
    scrollToTop();
  });

  // Sticky day headers and the "new images" pill sit just below the header and the history toolbar, whose heights wrap.
  // When the toolbar's heading wraps onto its own row, that row slides under the header and only the controls stay.
  function measureBars() {
    const root = document.documentElement.style;
    root.setProperty('--bar-h', el.bar.offsetHeight + 'px');
    const head = el.historyBar.firstElementChild;
    const controls = el.historyBar.lastElementChild;
    histShift = controls.offsetTop >= head.offsetTop + head.offsetHeight ? controls.offsetTop - 4 : 0;
    root.setProperty('--hist-h', el.historyBar.offsetHeight + 'px');
    root.setProperty('--hist-shift', histShift + 'px');
    onScroll();
  }
  if ('ResizeObserver' in window) {
    const ro = new ResizeObserver(measureBars);
    ro.observe(el.bar);
    ro.observe(el.historyBar);
  }

  let resizeTimer;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      if (state.lbIndex >= 0) fitImage();
      if (zoom.on) { clampPan(); applyZoom(); }
      onScroll();
    }, 150);
  });
  // Back and Forward between pages, or a link pasted into the address bar.
  window.addEventListener('hashchange', (e) => {
    if (!boards.ready || !state.board) return;
    if (new URL(e.oldURL).searchParams.get('board') !== new URL(e.newURL).searchParams.get('board')) return; // popstate restored the board and hash together
    leaveRoute();
    // Closing the lightbox, or back from a page that failed to load. With nothing on screen there is no page to keep.
    if (!aim && location.hash === pageHash() && !el.gallery.querySelector('.load-error')) return;
    const link = readHash();
    if (link.img) { if (state.lbIndex < 0) openLinked(link.img, { restore: true }); }
    else if (link.date) goDate(link.date, false);
    else {
      slideDir = state.items.length ? Math.sign(link.page - state.page) : 0;
      load({ scroll: true, to: { page: link.page, turn: true, hash: 'write' } });
    }
  });
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', renderTheme);
  fineHover.addEventListener('change', () => { if (!fineHover.matches) clearTilt(); });
  motion.addEventListener('change', () => {
    stillMascots();
    if (reduced()) { stopMoves(); clearReveal(); clearFx(); }
  });

  i18n.apply();
  stillMascots();
  renderControls();
  renderTheme();
  onScroll();
  startBoards();
})();
