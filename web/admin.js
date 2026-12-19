(() => {
  'use strict';

  const { i18n } = window;
  const t = (key, params) => i18n.t(key, params);
  const $ = (selector, root = document) => root.querySelector(selector);
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  // DOM helper for page renderers. Use textContent/children for all untrusted text.
  function el(tag, attrs = {}, ...children) {
    const node = ['svg', 'use'].includes(tag) ? document.createElementNS('http://www.w3.org/2000/svg', tag) : document.createElement(tag);
    for (const [key, value] of Object.entries(attrs)) {
      if (key === 'className' || key === 'textContent' || key === 'hidden' || key === 'disabled') node[key] = value;
      else node.setAttribute(key, value);
    }
    node.append(...children.flat().filter((child) => child != null));
    return node;
  }
  const state = { admin: false, route: '', generation: 0 };
  let historyIndex = Number.isInteger(history.state?.mvAdminIndex) ? history.state.mvAdminIndex : 0;
  history.replaceState({ ...history.state, mvAdminIndex: historyIndex }, '');
  let unsavedGuard = () => false;
  let toastTimer;
  let confirmPending = null;
  const setUnsavedGuard = (fn = () => false) => { unsavedGuard = fn; };
  const guardUnsaved = async () => !unsavedGuard() || await confirmDialog(t('admin.unsavedConfirm'));
  const small = matchMedia('(max-width: 899px)'); // the board list and a board take turns instead of standing side by side
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  const reducedMotion = () => motion.matches;
  const TAB_ORDER = ['settings', 'history', 'data'];
  let prevRoute = null;
  let lastTabRect = null;
  let navSlider = null;
  // The mascots blink through SMIL, which the reduced-motion CSS cannot reach.
  function stillMascots() {
    const sprite = $('#admin-sprite');
    if (reducedMotion()) { sprite.pauseAnimations(); sprite.setCurrentTime(0); } else sprite.unpauseAnimations();
  }
  // Sliding background/underline indicator; CSS handles transitions and reduced-motion.
  function createSlider(container, { className, insetX = 0, horizontalOnly = false } = {}) {
    const bar = el('i', { className, 'aria-hidden': 'true', hidden: true });
    container.prepend(bar);
    let targetEl = null, sized = false;
    const set = (x, y, w, h) => {
      bar.style.left = `${x}px`; bar.style.width = `${w}px`;
      if (!horizontalOnly) { bar.style.top = `${y}px`; bar.style.height = `${h}px`; }
      bar.hidden = false; container.classList.add('has-indicator');
    };
    function move(target, animate = true, from = null) {
      targetEl = target;
      const w = target && container.contains(target) ? Math.max(0, target.offsetWidth - insetX * 2) : 0;
      const h = target ? target.offsetHeight : 0;
      if (!w || !h) { bar.hidden = true; container.classList.remove('has-indicator'); return; }
      const x = target.offsetLeft + insetX, y = target.offsetTop;
      if (!animate && !bar.hidden && bar.style.left === `${x}px` && bar.style.width === `${w}px`
        && (horizontalOnly || (bar.style.top === `${y}px` && bar.style.height === `${h}px`))) return;
      if (from) { bar.classList.remove('moving'); set(from.x, y, from.w, h); void bar.offsetWidth; }
      bar.classList.toggle('moving', animate && (!!from || !bar.hidden));
      set(x, y, w, h);
    }
    const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(() => { if (sized) move(targetEl, false); sized = true; }) : null;
    ro?.observe(container);
    return {
      move, sync: () => move(targetEl, false), destroy: () => ro?.disconnect(),
      reset() { targetEl = null; bar.hidden = true; bar.classList.remove('moving'); container.classList.remove('has-indicator'); },
    };
  }
  function wireSegs(root, context) {
    const syncs = [...root.querySelectorAll('.admin-seg')].map((group) => {
      const slider = createSlider(group, { className: 'admin-seg-indicator' });
      const sync = (animate = false) => slider.move($('input:checked', group)?.closest('label') || null, animate);
      group.addEventListener('change', () => sync(true));
      context.onCleanup(slider.destroy);
      return sync;
    });
    return (animate = false) => syncs.forEach((fn) => fn(animate));
  }
  function flashSaved(button) {
    if (reducedMotion() || !button || !button.isConnected) return;
    button.classList.remove('admin-saved');
    void button.offsetWidth;
    button.onanimationend = (e) => { if (e.target === button) { button.classList.remove('admin-saved'); button.onanimationend = null; } };
    button.classList.add('admin-saved');
  }
  // Count pure-integer overview cards up once; screen readers keep the final value in .sr-only.
  function animateCardCounts(container, context) {
    if (reducedMotion()) return;
    const entries = [];
    container.querySelectorAll('.admin-card dd').forEach((dd) => {
      const first = dd.firstChild;
      const m = first?.nodeType === Node.TEXT_NODE && /^(\d{1,3}(?:,\d{3})*|\d+)(\s*[A-Za-z%]+)?$/.exec(first.nodeValue.trim());
      const target = m ? Number(m[1].replaceAll(',', '')) : 0;
      if (!Number.isSafeInteger(target) || target <= 0) return;
      const finalText = first.nodeValue, unit = m[2] || '';
      const sr = el('span', { className: 'sr-only', textContent: finalText });
      const live = el('span', { 'aria-hidden': 'true', textContent: fmtNum(0) + unit });
      dd.insertBefore(sr, first); dd.insertBefore(live, first); first.remove();
      entries.push({ dd, sr, live, finalText, target, unit, shown: 0 });
    });
    if (!entries.length) return;
    let raf = 0;
    const start = performance.now();
    const finish = () => {
      cancelAnimationFrame(raf);
      entries.forEach(({ dd, sr, live, finalText }) => { if (sr.isConnected) { dd.insertBefore(document.createTextNode(finalText), sr); sr.remove(); live.remove(); } });
    };
    const removeCleanup = context.onCleanup(finish);
    const step = (now) => {
      const p = Math.min(1, (now - start) / 380);
      if (p >= 1 || !context.isCurrent()) { removeCleanup(); finish(); return; }
      entries.forEach((e) => { const v = Math.round(e.target * (1 - (1 - p) ** 3)); if (v !== e.shown) { e.shown = v; e.live.textContent = fmtNum(v) + e.unit; } });
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
  }
  // A board's page link is taken as well as its ID.
  const boardIdOf = (value) => /^(?:https?:\/\/)?(?:www\.)?magma\.com\/d\/([\w-]+)(?=[/?#]|$)/i.exec(value.trim())?.[1] || value.trim();
  const TOAST_ICON = { info: '#i-info', ok: '#i-ok', error: '#i-alert' };
  // The gallery toast, plus a separate live region because a node that was hidden is not reliably announced.
  function toast(message, kind = 'info') {
    const node = $('#admin-toast');
    clearTimeout(toastTimer);
    node.className = `toast ${kind}`;
    $('use', node).setAttribute('href', TOAST_ICON[kind] || TOAST_ICON.info);
    $('span', node).textContent = message;
    // Replay the entrance when one toast replaces another.
    node.hidden = true; void node.offsetWidth; node.hidden = false;
    $('#admin-status').textContent = message;
    toastTimer = setTimeout(() => {
      node.classList.add('leaving');
      toastTimer = setTimeout(() => { node.hidden = true; node.classList.remove('leaving'); }, reducedMotion() ? 0 : 200);
    }, kind === 'error' ? 7000 : 4000);
  }
  function finishConfirm(value = 'cancel') {
    const dialog = $('#admin-confirm');
    if (dialog.open) dialog.close(value);
    const resolve = confirmPending;
    confirmPending = null;
    if (resolve) resolve(value === 'confirm');
  }
  function confirmDialog(message, requiredName, { label = t('admin.confirm'), danger = false } = {}) {
    if (confirmPending) return Promise.resolve(false);
    $('#confirm-message').textContent = message;
    const entry = $('#confirm-name');
    const typed = $('#confirm-name-input');
    const button = $('#admin-confirm [value=confirm]');
    button.textContent = label;
    button.className = `btn ${danger ? 'ghost danger' : 'primary'}`;
    entry.hidden = requiredName === undefined;
    typed.value = '';
    button.disabled = requiredName !== undefined;
    typed.oninput = () => { button.disabled = typed.value !== requiredName; };
    return new Promise((resolve) => {
      confirmPending = resolve;
      $('#admin-confirm').showModal();
      if (requiredName !== undefined) typed.focus();
    });
  }
  $('#admin-confirm form').addEventListener('submit', (event) => {
    event.preventDefault();
    finishConfirm(event.submitter?.value);
  });
  $('#admin-confirm').addEventListener('cancel', (event) => { event.preventDefault(); finishConfirm(); });
  async function api(path, options = {}) {
    let res;
    const writes = !!options.method && options.method !== 'GET';
    if (writes) overviewCache = null;
    // A read left hanging by a lost connection ends with the usual retry message instead of loading forever.
    const signal = !writes && AbortSignal.timeout ? AbortSignal.timeout(30000) : undefined;
    try { res = await fetch(path, { credentials: 'same-origin', signal, ...options }); }
    catch (error) { throw new Error(t('admin.loadFailed')); }
    // Drop again after the write lands, in case a read started meanwhile cached the old state.
    finally { if (writes) overviewCache = null; }
    let body = {};
    try { body = await res.json(); }
    catch (error) { if (res.ok) throw new Error(t('admin.loadFailed')); } // cut off on the way: not an empty answer
    if (!res.ok) {
      const code = body.code || body.error?.code;
      const key = `err.${code}`;
      const message = code && t(key) !== key ? t(key) : (typeof body.error === 'string' ? body.error : body.error?.message) || body.message || t('admin.loadFailed');
      if (res.status === 401 && path !== '/api/login') showLogin(state.admin ? t('login.expired') : '');
      throw Object.assign(new Error(message), { status: res.status, code });
    }
    return body;
  }
  const json = (method, body) => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const fmtNum = (n, digits = 0) => Number(n || 0).toLocaleString(i18n.locale, { maximumFractionDigits: digits });
  function bytes(n = 0) {
    if (n < 1024) return `${fmtNum(n)} B`;
    if (n < 1024 ** 2) return `${fmtNum(n / 1024)} KB`;
    if (n < 1024 ** 3) return `${fmtNum(n / 1024 ** 2, n < 10 * 1024 ** 2 ? 2 : 1)} MB`;
    return `${fmtNum(n / 1024 ** 3, 1)} GB`;
  }
  const validTime = (v) => !!v && !Number.isNaN(new Date(v).getTime()) && new Date(v).getFullYear() > 1;
  const dateTime = (v) => validTime(v) ? new Date(v).toLocaleString(i18n.locale, { dateStyle: 'medium', timeStyle: 'short' }) : t('status.none');
  function relTime(value) {
    if (!validTime(value)) return t('status.none');
    const s = (Date.now() - new Date(value).getTime()) / 1000;
    if (s < 0) return dateTime(value);
    return s < 60 ? t('ago.now') : s < 3600 ? t('ago.minutes', { n: Math.floor(s / 60) })
      : s < 86400 ? t('ago.hours', { n: Math.floor(s / 3600) }) : t('ago.days', { n: Math.floor(s / 86400) });
  }
  function tokenRow(tok) {
    if (!tok || !validTime(tok.expires)) return '';
    const days = Math.floor((new Date(tok.expires) - Date.now()) / 86400000);
    const left = `<span class="${days < 7 ? 'bad' : 'ok'}">${esc(t(days < 0 ? 'token.expired' : 'token.daysLeft', { n: days }))}</span>`;
    return `<dt>${esc(t('token.label'))}</dt><dd>${t('token.value', { cookie: esc(tok.cookie), time: esc(dateTime(tok.expires)), left })}</dd>`;
  }
  function cookieRow(cookie) {
    if (!cookie) return '';
    return `<dt>${esc(t('cookie.label'))}</dt><dd>${esc(cookie.source === 'page' ? t('cookie.fromPage', { time: dateTime(cookie.updated) }) : t('cookie.fromNone'))}</dd>`;
  }
  function diskRow(disk) {
    if (!disk?.total) return `<dt>${esc(t('disk.label'))}</dt><dd>${esc(t('admin.unknown'))}</dd>`;
    const pct = Math.max(0, Math.min(100, Math.round((1 - disk.free / disk.total) * 100)));
    return `<dt>${esc(t('disk.label'))}</dt><dd>${meter(pct, 100, t('disk.label'), pct >= 90)}${esc(t('disk.value', { pct, archive: bytes(disk.archive), free: bytes(disk.free) }))}</dd>`;
  }
  const icon = (id) => `<svg aria-hidden="true"><use href="#${id}"/></svg>`;
  function meter(done, total, label, warn = false) {
    const pct = Math.max(0, Math.min(100, Math.round((Number(done) || 0) / Math.max(1, Number(total) || 0) * 100)));
    return `<span class="meter${warn ? ' bad' : ''}" role="progressbar" aria-label="${esc(label)}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}"><span style="width:${pct}%"></span></span>`;
  }
  // Shimmering placeholders; they fade in late so quick loads never flash them.
  function loading(container) {
    container.replaceChildren(el('div', { className: 'admin-skeleton', role: 'status' }, el('span', { className: 'sr-only', textContent: t('admin.loading') }), el('i'), el('i'), el('i')));
  }
  // A floating mascot over one short line, like the gallery's empty page.
  const stateHTML = (mascot, text, extra = '') => `<div class="admin-state"><svg class="mascot" aria-hidden="true"><use href="#${mascot}"/></svg><p>${esc(text)}</p>${extra}</div>`;
  const emptyHTML = (text, extra) => stateHTML('mascot-sleep', text, extra);
  function showError(container, error, retry) {
    container.innerHTML = stateHTML('mascot-oops', error.message || t('admin.loadFailed'), `<button type="button" class="btn ghost">${icon('i-refresh')}<span>${esc(t('admin.retry'))}</span></button>`);
    const node = container.firstElementChild;
    node.classList.add('admin-error'); node.setAttribute('role', 'alert');
    $('button', node).addEventListener('click', retry);
  }
  function busy(button, on) { button.disabled = on; button.classList.toggle('loading', on); }
  // Pages share one overview for a short while instead of refetching on every navigation.
  // Any write drops it (see api); polling passes fresh to see progress.
  let overviewCache = null;
  function getOverview(fresh = false) {
    if (!fresh && overviewCache && Date.now() - overviewCache.at < 15000) return overviewCache.promise;
    const entry = overviewCache = { at: Date.now(), promise: api('/api/admin/overview') };
    entry.promise.catch(() => { if (overviewCache === entry) overviewCache = null; });
    return entry.promise;
  }
  const panel = (title, html) => `<section class="admin-panel"><h2>${esc(t(title))}</h2>${html}</section>`;
  // A form row: label on the left, control on the right (stacked on narrow screens).
  const field = (label, control, id = '') => `<div class="admin-field">${id ? `<label class="admin-field-label" for="${id}">` : '<span class="admin-field-label">'}${esc(label)}${id ? '</label>' : '</span>'}<div class="admin-field-control">${control}</div></div>`;
  // Segmented control over plain radios, so form code keeps reading form.elements[name].value.
  const seg = (name, options, label) => `<div class="admin-seg" role="radiogroup" aria-label="${esc(label)}">${options.map(([value, text]) => `<label><input type="radio" name="${name}" value="${esc(value)}"><span>${esc(text)}</span></label>`).join('')}</div>`;
  const stats = (html) => `<dl class="stats">${html}</dl>`;
  const stat = (key, value) => `<dt>${esc(t(key))}</dt><dd>${esc(value)}</dd>`;
  const boardSyncState = (board) => ['syncing', 'paused', 'pending', 'ended'].includes(board.state) ? board.state : board.paused ? 'paused' : 'syncing';
  const boardFailing = (board) => boardSyncState(board) === 'syncing' && !board.paused && board.failures > 0;
  // Scheduled runs before retry_at are skipped after repeated failures (with 2 s of slack, as in app.js).
  const backingOff = (board) => validTime(board.retry_at) && (!validTime(board.next_run) || new Date(board.retry_at) - 2000 > new Date(board.next_run));
  const nextAttempt = (board) => backingOff(board) ? board.retry_at : (validTime(board.next_run) ? board.next_run : '');
  function shortTime(value) {
    if (!validTime(value)) return t('status.none');
    const d = new Date(value), now = new Date();
    const today = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
    return today ? d.toLocaleTimeString(i18n.locale, { timeStyle: 'short' })
      : d.toLocaleString(i18n.locale, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  }
  function overviewNextRun(board) {
    if (boardSyncState(board) !== 'syncing' || board.paused) return '—';
    const at = nextAttempt(board);
    if (!at) return t('status.none');
    return boardFailing(board) ? t('admin.retryAt', { time: dateTime(at) }) : dateTime(at);
  }
  function boardMetaTime(board) {
    if (!boardFailing(board)) return relTime(board.latest);
    const at = nextAttempt(board);
    return at ? t('admin.retryAt', { time: shortTime(at) }) : t('status.none');
  }
  function boardState(board) {
    const value = boardSyncState(board);
    if (boardFailing(board)) return `<span class="na-tag state-failing">${icon('i-alert')}<span>${esc(t('admin.failing'))}</span></span>`;
    return `<span class="na-tag state-${value}${value === 'syncing' ? ' on' : ''}">${esc(t(`admin.${value}`))}</span>`;
  }
  async function renderOverview(container, route, context) {
    const data = context.overview || await getOverview(context.fresh);
    if (!context.isCurrent()) return;
    const boards = data.boards || [];
    if (!context.actions.firstChild) context.actions.innerHTML = `<a class="btn ghost" href="#boards/new">${icon('i-plus')}<span>${esc(t('admin.board.new'))}</span></a>`;
    const cards = [
      ['admin.activeBoards', fmtNum(boards.filter((b) => b.lifecycle === 'active').length)],
      ['admin.images', fmtNum(boards.reduce((n, b) => n + b.count, 0))],
      ['admin.originalBytes', bytes(boards.reduce((n, b) => n + b.bytes, 0))],
      ['admin.archiveCount', fmtNum(data.archives?.count), bytes(data.archives?.bytes)],
      ['admin.freeDisk', data.disk ? bytes(data.disk.free) : t('admin.unknown')],
    ];
    if (context.fresh) container.classList.add('admin-no-enter');
    container.innerHTML = `<div class="admin-cards">${cards.map(([key, value, sub]) => `<dl class="admin-card"><dt>${esc(t(key))}</dt><dd>${esc(value)}${sub ? `<small>${esc(sub)}</small>` : ''}</dd></dl>`).join('')}</div>`;
    if (!context.fresh && !context.static) animateCardCounts(container, context);
    const table = boards.length ? `<div class="admin-table-wrap"><table class="admin-table"><thead><tr>${['admin.boardName', 'admin.state', 'admin.images', 'admin.latest', 'admin.nextRun'].map((k) => `<th scope="col">${esc(t(k))}</th>`).join('')}</tr></thead><tbody>${boards.map((b) => `<tr><td><a href="#boards/${encodeURIComponent(b.id)}">${esc(b.name)}</a></td><td>${boardState(b)}</td><td>${fmtNum(b.count)}</td><td title="${esc(dateTime(b.latest))}">${esc(relTime(b.latest))}</td><td>${esc(overviewNextRun(b))}</td></tr>`).join('')}</tbody></table></div>` : emptyHTML(t('admin.emptyBoards'));
    container.insertAdjacentHTML('beforeend', panel('admin.boards', table) + panel('admin.sharedCredentials', stats(cookieRow(data.shared_cookie) + tokenRow(data.shared_token))));
    if (data.maintenance) {
      const op = data.maintenance;
      const label = (v) => t(`admin.operation.${v}`) !== `admin.operation.${v}` ? t(`admin.operation.${v}`) : t('admin.operation.working');
      container.insertAdjacentHTML('beforeend', panel('admin.maintenance', `<div class="admin-maintenance"><p>${esc(label(op.kind))} · ${esc(boards.find((b) => b.id === op.board_id)?.name || op.board_id)} · ${esc(label(op.phase))}</p>${meter(op.done, op.total, t('admin.maintenance'))}<p>${esc(t('admin.maintenanceProgress', { done: fmtNum(op.done), total: fmtNum(op.total) }))}</p>${op.error ? `<p class="form-error">${esc(op.error)}</p>` : ''}</div>`));
      // Follow the running operation, including one started from another tab; polling ends once it has finished.
      const again = () => renderOverview(container, route, { ...context, overview: null, fresh: true }).catch(() => { if (context.isCurrent()) routeTimer(context, again, 1000); });
      routeTimer(context, again, 1000);
    }
  }
  function historyHTML(runs, showBoard = true) {
    return runs.length ? `<ol class="runs-list admin-history${showBoard ? '' : ' admin-history-no-board'}">${runs.map((r) => {
          const key = `fail.${r.code}`;
          const result = r.result === 'saved' ? t('status.saved') : r.result === 'unchanged' ? t('status.unchanged') : t(key) !== key ? t(key) : t('fail.other');
          const meta = [r.http ? `HTTP ${Number(r.http)}` : '', r.bytes ? bytes(r.bytes) : '', t('runs.took', { s: fmtNum(r.ms / 1000, 1) })].filter(Boolean).join(' · ');
          return `<li class="run ${r.result === 'saved' ? 'saved' : r.result === 'error' ? 'error' : ''}" title="${esc(r.message || '')}"><time datetime="${esc(r.time)}">${esc(dateTime(r.time))}</time>${showBoard ? `<a class="admin-run-board" href="#boards/${encodeURIComponent(r.board_id)}">${esc(r.board_name)}</a>` : ''}<span class="run-what">${esc(result)}${r.manual ? ` <em>${esc(t('runs.manual'))}</em>` : ''}</span><span class="run-meta">${esc(meta)}</span></li>`;
        }).join('')}</ol>` : emptyHTML(t('admin.emptyHistory'));
  }
  async function renderHistory(container, route, context) {
    const overview = await getOverview();
    if (!context.isCurrent()) return;
    const select = el('select', { className: 'admin-filter', 'aria-label': t('admin.boardFilter') }, el('option', { value: '', textContent: t('admin.allBoards') }), ...(overview.boards || []).map((b) => el('option', { value: b.id, textContent: b.name })));
    const list = el('div');
    context.actions.replaceChildren(select);
    container.replaceChildren(list);
    let request = 0;
    async function loadRuns() {
      const seq = ++request;
      loading(list);
      try {
        const data = await api('/api/admin/history' + (select.value ? `?board=${encodeURIComponent(select.value)}` : ''));
        if (!context.isCurrent() || seq !== request) return;
        list.innerHTML = historyHTML(data.items || []);
      } catch (error) { if (context.isCurrent() && seq === request) showError(list, error, loadRuns); }
    }
    select.addEventListener('change', loadRuns);
    await loadRuns();
  }
  async function renderCookie(container, route, context) {
    let cookie = await api('/api/cookie');
    if (!context.isCurrent()) return;
    container.innerHTML = `<section class="admin-panel"><form class="admin-form admin-fields" id="cookie-form">${field(t('admin.sharedCredentials'), `<dl class="stats" id="cookie-state"></dl>`)}${field(t('cookie.field'), `<textarea class="admin-cookie" id="shared-cookie" name="cookie" rows="5" maxlength="8192" spellcheck="false" autocomplete="off" required aria-describedby="cookie-error cookie-hint"></textarea><p class="admin-hint" id="cookie-hint">${esc(t('cookie.hint'))}</p><p class="form-error" id="cookie-error" role="alert" hidden></p>`, 'shared-cookie')}<div class="admin-form-foot"><button type="button" class="btn ghost danger" id="cookie-clear">${esc(t('admin.cookieClear'))}</button><button class="btn primary" type="submit"><span class="spinner" aria-hidden="true"></span>${icon('i-check')}<span>${esc(t('cookie.save'))}</span></button></div></form></section>`;
    const form = $('#cookie-form', container);
    const input = form.elements.cookie;
    const save = $('[type=submit]', form);
    const clear = $('#cookie-clear', form);
    const error = $('#cookie-error', form);
    const renderState = () => { $('#cookie-state', container).innerHTML = cookieRow(cookie) + tokenRow(cookie.token); clear.hidden = cookie.source !== 'page'; };
    renderState();
    setUnsavedGuard(() => !!input.value);
    function showCookieError(message) { error.textContent = message; error.hidden = !message; input.toggleAttribute('aria-invalid', !!message); }
    input.addEventListener('input', () => showCookieError(''));
    async function update(remove) {
      if (save.disabled || clear.disabled) return;
      if (remove && !await confirmDialog(t('admin.cookieClearConfirm'))) return;
      if (!context.isCurrent()) return;
      if (!remove && !input.value.trim()) { showCookieError(t('err.invalid_cookie')); input.focus(); return; }
      busy(save, true); clear.disabled = true; input.disabled = true; showCookieError('');
      let saved = false;
      try {
        cookie = await api('/api/cookie', remove ? { method: 'DELETE' } : json('PUT', { cookie: input.value.trim() }));
        if (!context.isCurrent()) return;
        saved = !remove;
        input.value = ''; renderState(); toast(t(remove ? 'admin.cookieCleared' : 'cookie.saved'), 'ok');
      } catch (err) { if (context.isCurrent()) showCookieError(err.message); }
      finally { busy(save, false); clear.disabled = false; input.disabled = false; if (saved && context.isCurrent()) flashSaved(save); }
    }
    form.addEventListener('submit', (event) => { event.preventDefault(); update(false); });
    clear.addEventListener('click', () => update(true));
  }
  async function renderSystem(container, route, context) {
    const data = await getOverview();
    if (!context.isCurrent()) return;
    container.innerHTML = `<section class="admin-panel admin-fields">`
      + field(t('admin.notify'), `<div class="admin-inline"><span class="na-tag${data.notify ? ' on' : ''}">${esc(t(data.notify ? 'admin.enabled' : 'admin.disabled'))}</span><button type="button" class="btn ghost" id="notify-test" ${data.notify ? '' : 'disabled'}><span class="spinner" aria-hidden="true"></span>${icon('i-send')}<span>${esc(t('notify.test'))}</span></button></div><p class="form-error" id="notify-result" role="alert" hidden></p>`)
      + field(t('admin.schedule'), `<div class="admin-inline"><code class="admin-code">${esc(data.schedule)}</code><span class="admin-hint">${esc(t('admin.scheduleHint'))}</span></div>`)
      + field(t('admin.storage'), stats(diskRow(data.disk) + stat('admin.version', data.version || t('status.none'))))
      + `</section>`;
    const button = $('#notify-test', container);
    button.addEventListener('click', async () => {
      busy(button, true);
      const result = $('#notify-result', container); result.hidden = true;
      try { await api('/api/notify/test', { method: 'POST' }); if (context.isCurrent()) toast(t('notify.sent'), 'ok'); }
      catch (error) { if (context.isCurrent()) { result.textContent = error.message; result.hidden = false; } }
      finally { busy(button, false); }
    });
  }

  async function renderNotices(container, route, context) {
    const state = {
      items: [],
      id: null,
      base: { title: '', body: '' },
      busy: false,
    };

    const current = () => context.isCurrent();
    const notice = () => state.items.find((item) => item.id === state.id) || null;
    const fmtShort = dateTime;

    let data;
    try {
      data = await api('/api/notices/all');
    } catch (error) {
      if (current()) showError(container, error, () => { loading(container); renderNotices(container, route, context); });
      return;
    }
    if (!current()) return;
    state.items = Array.isArray(data.items) ? data.items : [];

    const newButton = el('button', { type: 'button', className: 'btn ghost' },
      el('svg', { 'aria-hidden': 'true' }, el('use', { href: '#i-plus' })),
      el('span', { textContent: t('na.new') }));
    const list = el('ul', { className: 'na-list', 'aria-label': t('na.list') });
    const side = el('div', { className: 'na-side admin-split-side' }, newButton, list);

    const stateLine = el('p', { className: 'na-state' });
    const titleInput = el('input', {
      name: 'title', maxlength: '100', autocomplete: 'off', required: '', 'aria-describedby': 'na-error',
    });
    const bodyInput = el('textarea', {
      name: 'body', maxlength: '5000', rows: '9', placeholder: t('na.placeholder'), 'aria-describedby': 'na-error',
    });
    const count = el('p', { className: 'na-count' });
    const errorLine = el('p', { className: 'form-error', id: 'na-error', role: 'alert', hidden: true });
    const deleteButton = el('button', { type: 'button', className: 'btn ghost danger', textContent: t('na.delete') });
    const draftButton = el('button', { type: 'button', className: 'btn ghost', textContent: t('na.saveDraft') });
    const publishText = el('span', { textContent: t('na.publish') });
    const publishButton = el('button', { type: 'submit', className: 'btn primary' },
      el('span', { className: 'spinner', 'aria-hidden': 'true' }),
      el('svg', { 'aria-hidden': 'true' }, el('use', { href: '#i-check' })), publishText);
    const form = el('form', { className: 'na-edit admin-split-main', novalidate: '' },
      stateLine,
      el('label', {}, t('na.fieldTitle'), titleInput),
      el('label', {}, t('na.fieldBody'), bodyInput),
      count,
      errorLine,
      el('div', { className: 'modal-actions spread' }, deleteButton,
        el('div', { className: 'row' }, draftButton, publishButton)));

    container.replaceChildren(el('div', { className: 'admin-split admin-notices' }, side, form));

    const dirty = () => titleInput.value !== state.base.title || bodyInput.value !== state.base.body;
    setUnsavedGuard(dirty);

    function showFormError(message, field) {
      errorLine.textContent = message;
      errorLine.hidden = false;
      if (field) field.setAttribute('aria-invalid', 'true');
    }

    function clearError() {
      errorLine.hidden = true;
      errorLine.textContent = '';
      titleInput.removeAttribute('aria-invalid');
      bodyInput.removeAttribute('aria-invalid');
    }

    function renderCount() {
      count.textContent = t('admin.noticeCount', { n: fmtNum(bodyInput.value.length), max: fmtNum(5000) });
      count.classList.toggle('near', bodyInput.value.length > 4500);
    }

    let listAnimated = false;
    function renderList() {
      const stagger = !listAnimated && !context.static && !reducedMotion() && state.items.length > 0;
      listAnimated = true;
      list.classList.toggle('admin-stagger', stagger);
      list.replaceChildren();
      if (!state.items.length) {
        list.append(el('li', { className: 'na-empty', textContent: t('na.empty') }));
        return;
      }
      for (const [i, item] of state.items.entries()) {
        const published = validTime(item.published);
        const button = el('button', { type: 'button', className: 'na-item', 'data-id': item.id },
          el('strong', { textContent: item.title }),
          el('span', {},
            el('span', { className: `na-tag${published ? ' on' : ''}`, textContent: t(published ? 'na.tagPublished' : 'na.tagDraft') }),
            fmtShort(published ? item.published : item.updated)));
        if (item.id === state.id) button.setAttribute('aria-current', 'true');
        button.addEventListener('click', () => selectNotice(item.id));
        list.append(el('li', stagger ? { style: `--i:${i}` } : {}, button));
      }
    }

    function renderForm() {
      const item = notice();
      const published = item && validTime(item.published);
      stateLine.replaceChildren();
      if (!item) {
        stateLine.textContent = t('na.stateNew');
      } else {
        stateLine.append(
          el('span', { className: `na-tag${published ? ' on' : ''}`, textContent: t(published ? 'na.tagPublished' : 'na.tagDraft') }),
          t(published ? 'na.statePublished' : 'na.stateDraft', { time: fmtShort(published ? item.published : item.updated) }),
        );
      }
      deleteButton.hidden = !item;
      draftButton.textContent = t(published ? 'na.unpublish' : 'na.saveDraft');
      publishText.textContent = t(published ? 'na.update' : 'na.publish');
      renderCount();
    }

    function editNotice(id) {
      const item = state.items.find((entry) => entry.id === id) || null;
      state.id = item ? item.id : null;
      state.base = { title: item ? item.title : '', body: item ? item.body : '' };
      titleInput.value = state.base.title;
      bodyInput.value = state.base.body;
      clearError();
      renderForm();
      renderList();
    }

    async function selectNotice(id) {
      if (state.busy || id === state.id) return;
      if (dirty() && !await confirmDialog(t('admin.unsavedConfirm'))) return;
      if (!current()) return;
      editNotice(id);
    }

    function setBusy(on, button) {
      state.busy = on;
      titleInput.disabled = on;
      bodyInput.disabled = on;
      newButton.disabled = on;
      list.querySelectorAll('button').forEach((button) => { button.disabled = on; });
      deleteButton.disabled = on;
      draftButton.disabled = on;
      publishButton.disabled = on;
      if (button) button.classList.toggle('loading', on);
    }

    async function save(publish) {
      if (state.busy) return;
      if (!titleInput.value.trim()) {
        showFormError(t('na.titleRequired'), titleInput);
        titleInput.focus();
        return;
      }
      const item = notice();
      const wasPublished = !!item && validTime(item.published);
      const button = publish ? publishButton : draftButton;
      clearError();
      setBusy(true, button);
      let saved = false;
      try {
        const data = await api(item ? `/api/notices/${encodeURIComponent(item.id)}` : '/api/notices', {
          method: item ? 'PUT' : 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ title: titleInput.value, body: bodyInput.value, publish }),
        });
        if (!current()) return;
        saved = true;
        state.items = Array.isArray(data.items) ? data.items : [];
        editNotice(data.notice.id);
        toast(t(publish
          ? (wasPublished ? 'na.updated' : 'na.published')
          : (wasPublished ? 'na.unpublished' : 'na.draftSaved')), 'ok');
      } catch (error) {
        if (current()) showFormError(error.message || t('admin.saveFailed'), ['title_required', 'title_too_long'].includes(error.code) ? titleInput : error.code === 'body_too_long' ? bodyInput : null);
      } finally {
        if (current()) { setBusy(false, button); if (saved) flashSaved(button); }
      }
    }

    async function remove() {
      const item = notice();
      if (!item || state.busy || !await confirmDialog(t('admin.deleteNoticeConfirm', { title: item.title }))) return;
      if (!current()) return;
      setBusy(true, deleteButton);
      try {
        const data = await api(`/api/notices/${encodeURIComponent(item.id)}`, { method: 'DELETE' });
        if (!current()) return;
        state.items = Array.isArray(data.items) ? data.items : [];
        editNotice(state.items.length ? state.items[0].id : null);
        toast(t('na.deleted'), 'ok');
      } catch (error) {
        if (current()) showFormError(error.message || t('admin.deleteFailed'));
      } finally {
        if (current()) setBusy(false, deleteButton);
      }
    }

    newButton.addEventListener('click', async () => {
      if (state.busy || state.id === null && !dirty()) return;
      if (dirty() && !await confirmDialog(t('admin.unsavedConfirm'))) return;
      if (current()) editNotice(null);
    });
    titleInput.addEventListener('input', clearError);
    bodyInput.addEventListener('input', () => { clearError(); renderCount(); });
    draftButton.addEventListener('click', () => save(false));
    deleteButton.addEventListener('click', remove);
    form.addEventListener('submit', (event) => { event.preventDefault(); save(true); });

    editNotice(state.items.length ? state.items[0].id : null);
    if (!state.id) titleInput.focus();
  }

  const boardURL = (id, tab = '') => `#boards/${encodeURIComponent(id)}${tab ? `/${tab}` : ''}`;
  const operationRunning = (op) => !!op && !validTime(op.finished);
  const operationLabel = (value) => {
    const key = `admin.operation.${value}`;
    return t(key) === key ? t('admin.operation.working') : t(key);
  };
  function operationHTML(op) {
    return `<div class="admin-operation${operationRunning(op) ? ' running' : ''}" role="status"><p>${esc(operationLabel(op.kind))} · ${esc(operationLabel(op.phase))}</p>${meter(op.done, op.total, t('admin.maintenance'))}<p>${esc(t('admin.maintenanceProgress', { done: fmtNum(op.done), total: fmtNum(op.total) }))}</p>${op.error ? `<p class="form-error">${esc(op.error)}</p>` : ''}</div>`;
  }
  function routeTimer(context, fn, delay) {
    let timer = 0, waiting = false;
    const onVisible = () => { if (!document.hidden) fire(); };
    const cancel = () => {
      clearTimeout(timer);
      if (waiting) { waiting = false; document.removeEventListener('visibilitychange', onVisible); }
    };
    const removeCleanup = context.onCleanup(cancel);
    // Pause due timers while hidden so background tabs stop polling, then run once visible again.
    function fire() {
      if (!context.isCurrent()) { cancel(); removeCleanup(); return; }
      if (document.hidden) {
        if (!waiting) { waiting = true; document.addEventListener('visibilitychange', onVisible); }
        return;
      }
      cancel();
      removeCleanup();
      fn();
    }
    timer = setTimeout(fire, delay);
  }
  function localDate(value) {
    if (!validTime(value)) return '';
    const d = new Date(value);
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  }
  function renderBoardSettings(container, board, overview, context, onSaved) {
    const isNew = !board;
    // The less common settings are folded away unless this board uses one of them.
    const custom = !isNew && (board.schedule || validTime(board.sync_from) || validTime(board.sync_until) || board.hidden || board.sort);
    const clearButton = (name) => `<button type="button" class="icon-btn" data-clear="${name}" title="${esc(t('admin.board.clear'))}" aria-label="${esc(t('admin.board.clear'))}">${icon('i-close')}</button>`;
    container.innerHTML = `<form class="admin-form admin-fields admin-board-settings" novalidate>
      ${field(t('admin.board.name'), `<input id="board-name" name="name" required maxlength="60" autocomplete="off" aria-describedby="board-name-error"><p class="form-error" id="board-name-error" role="alert" hidden></p>`, 'board-name')}
      ${field(t('admin.board.magmaId'), `<input id="board-magma_id" name="magma_id" required maxlength="256" autocomplete="off" autocapitalize="off" spellcheck="false" aria-describedby="board-magma_id-hint board-magma_id-error"><p class="admin-hint" id="board-magma_id-hint">${esc(t('admin.board.magmaIdHint'))}</p><p class="form-error" id="board-magma_id-error" role="alert" hidden></p>`, 'board-magma_id')}
      ${field(t('admin.board.format'), seg('format', [['jpg', 'JPG'], ['png', 'PNG']], t('admin.board.format')))}
      <details class="admin-more"${custom ? ' open' : ''}><summary>${icon('i-right')}<span>${esc(t('admin.board.more'))}</span><small>${esc(t('admin.board.moreHint'))}</small></summary>
      ${field(t('admin.board.frequency'), `${seg('schedule_mode', [['global', t('admin.board.followGlobal', { schedule: overview.schedule || '—' })], ['custom', t('admin.board.custom')]], t('admin.board.frequency'))}<input name="schedule" id="board-schedule-custom" placeholder="*/10 * * * * / @every 5m" aria-label="${esc(t('schedule.plan'))}" aria-describedby="board-schedule-error"><p class="form-error" id="board-schedule-error" role="alert" hidden></p>`)}
      ${field(t('admin.board.window'), `<div class="admin-window">${['sync_from', 'sync_until'].map((name) => `<div class="admin-window-end"><label class="admin-sublabel" for="board-${name}">${esc(t(name === 'sync_from' ? 'admin.board.start' : 'admin.board.end'))}</label><div class="admin-input-clear"><input id="board-${name}" name="${name}" type="datetime-local" step="1" aria-describedby="board-window-error board-window-hint">${clearButton(name)}</div></div>`).join('')}</div><p class="admin-hint" id="board-window-hint" aria-live="polite"></p><p class="form-error" id="board-window-error" role="alert" hidden></p>`)}
      ${field(t('admin.board.visible'), `<div class="admin-inline"><input id="board-visible" name="visible" type="checkbox" aria-describedby="board-visible-hint"><p class="admin-hint" id="board-visible-hint">${esc(t('admin.board.hiddenHint'))}</p></div>`, 'board-visible')}
      ${field(t('admin.board.sort'), `<div class="admin-inline"><input id="board-sort" name="sort" type="number" min="-100000" max="100000" step="1" required aria-describedby="board-sort-hint board-sort-error"><p class="admin-hint" id="board-sort-hint">${esc(t('admin.board.sortHint'))}</p></div><p class="form-error" id="board-sort-error" role="alert" hidden></p>`, 'board-sort')}
      </details>
      <div class="admin-form-foot"><p class="form-error" id="board-save-error" role="alert" hidden></p><button type="submit" class="btn primary"><span class="spinner" aria-hidden="true"></span>${icon(isNew ? 'i-plus' : 'i-check')}<span>${esc(t(isNew ? 'admin.board.create' : 'admin.board.save'))}</span></button></div>
    </form>`;
    const form = $('form', container), f = form.elements, save = $('[type=submit]', form);
    let saving = false;
    let savedWindow;
    const snapshot = () => JSON.stringify([f.name.value, f.magma_id.value, f.format.value, f.schedule_mode.value, f.schedule.value, f.sync_from.value, f.sync_until.value, f.visible.checked, f.sort.value]);
    function assign(value) {
      f.name.value = value?.name || ''; f.magma_id.value = value?.magma_id || ''; f.format.value = value?.format || 'jpg';
      f.schedule_mode.value = value?.schedule ? 'custom' : 'global'; f.schedule.value = value?.schedule || '';
      f.sync_from.value = localDate(value?.sync_from); f.sync_until.value = localDate(value?.sync_until);
      savedWindow = Object.fromEntries(['sync_from', 'sync_until'].map((key) => [key, { local: f[key].value, original: value?.[key] }]));
      f.visible.checked = !value?.hidden; f.sort.value = value?.sort || 0;
    }
    function windowValue(key) {
      const value = f[key].value;
      if (!value) return null;
      return value === savedWindow[key].local ? savedWindow[key].original : new Date(value).toISOString();
    }
    assign(board);
    const syncSegs = wireSegs(form, context);
    let baseline = snapshot();
    const dirty = () => snapshot() !== baseline;
    function fieldError(field, message) {
      const node = $(`#board-${field}-error`, form);
      node.textContent = message; node.hidden = !message;
      const fold = node.closest('details');
      if (fold) fold.open = true;
      const input = field === 'window' ? f.sync_from : f[field];
      if (field === 'schedule') { f.schedule_mode.value = 'custom'; update(); }
      if (input) { input.setAttribute('aria-invalid', 'true'); input.focus(); }
    }
    function clearErrors() {
      form.querySelectorAll('.form-error[role=alert]').forEach((node) => { node.hidden = true; node.textContent = ''; });
      form.querySelectorAll('[aria-invalid]').forEach((node) => node.removeAttribute('aria-invalid'));
    }
    function update() {
      const custom = f.schedule_mode.value === 'custom';
      $('#board-schedule-custom', form).hidden = !custom; f.schedule.disabled = !custom;
      const from = windowValue('sync_from'), until = windowValue('sync_until');
      const invalid = from && until && new Date(from) >= new Date(until);
      const hint = $('#board-window-hint', form);
      hint.textContent = invalid ? t('err.invalid_window') : `${from ? t(new Date(from) <= new Date() ? 'admin.board.startedAt' : 'admin.board.startsAt', { time: dateTime(from) }) : t('admin.board.startsNow')} · ${until ? t(new Date(until) <= new Date() ? 'admin.board.endedAt' : 'admin.board.endsAt', { time: dateTime(until) }) : t('admin.board.noEnd')} · ${Intl.DateTimeFormat().resolvedOptions().timeZone}`;
      hint.classList.toggle('form-error', !!invalid);
      save.disabled = saving || (!isNew && !dirty());
      syncSegs(false);
    }
    form.addEventListener('input', () => { clearErrors(); update(); });
    form.addEventListener('change', (event) => {
      if (event.target === f.magma_id) f.magma_id.value = boardIdOf(f.magma_id.value);
      clearErrors(); update();
    });
    form.querySelectorAll('[data-clear]').forEach((button) => button.addEventListener('click', () => { f[button.dataset.clear].value = ''; clearErrors(); update(); }));
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (save.disabled) return;
      clearErrors();
      const name = f.name.value.trim(), magmaId = boardIdOf(f.magma_id.value);
      if (!name || [...name].length > 60) return fieldError('name', t(!name ? 'err.name_required' : 'err.name_too_long'));
      if (!/^[\w-]{1,64}$/.test(magmaId)) return fieldError('magma_id', t('err.invalid_magma_id'));
      if (f.schedule_mode.value === 'custom' && !f.schedule.value.trim()) return fieldError('schedule', t('err.invalid_schedule'));
      const from = windowValue('sync_from'), until = windowValue('sync_until');
      if (f.sync_from.validity.badInput || f.sync_until.validity.badInput || (from && until && new Date(from) >= new Date(until))) return fieldError('window', t('err.invalid_window'));
      const sort = Number(f.sort.value);
      if (!f.sort.value || !Number.isInteger(sort) || sort < -100000 || sort > 100000) return fieldError('sort', t('err.invalid_sort'));
      const payload = { name, magma_id: magmaId, format: f.format.value, schedule: f.schedule_mode.value === 'custom' ? f.schedule.value.trim() : '', sync_from: from, sync_until: until, hidden: !f.visible.checked, sort };
      saving = true; busy(save, true);
      const controls = [...form.elements]; controls.forEach((input) => { input.disabled = true; });
      let saved = false;
      try {
        const result = await api(isNew ? '/api/admin/boards' : `/api/admin/boards/${encodeURIComponent(board.id)}`, json(isNew ? 'POST' : 'PUT', payload));
        if (!context.isCurrent()) return;
        saved = !isNew;
        assign(result); baseline = snapshot();
        toast(t(isNew ? 'admin.board.created' : 'admin.board.saved'), 'ok');
        await onSaved(result, isNew);
      } catch (error) {
        if (context.isCurrent()) {
          const field = ({ name_required: 'name', name_too_long: 'name', invalid_magma_id: 'magma_id', invalid_schedule: 'schedule', invalid_window: 'window', invalid_sort: 'sort' })[error.code] || 'save';
          // Restore controls before focusing the rejected field.
          controls.forEach((input) => { input.disabled = false; });
          fieldError(field, error.message);
        }
      } finally { saving = false; controls.forEach((input) => { input.disabled = false; }); busy(save, false); update(); if (saved && context.isCurrent()) flashSaved(save); }
    });
    update();
    return { dirty: () => saving || dirty() };
  }
  function renderBoardCookie(container, board, context, onSaved) {
    let cookie = board.cookie || {}, token = board.token, saving = false;
    container.innerHTML = `<section class="admin-panel admin-board-cookie"><h2>${esc(t('admin.cookie'))}</h2><form class="admin-form admin-fields" novalidate>
      ${field(t('admin.board.cookieMode'), `${seg('cookie_mode', [['shared', t('admin.board.cookieShared')], ['override', t('admin.board.cookieOverride')]], t('admin.board.cookieMode'))}<dl class="stats" id="board-cookie-state"></dl>`)}
      <div id="board-cookie-entry">${field(t('cookie.field'), `<textarea id="board-cookie" name="cookie" class="admin-cookie" rows="4" maxlength="8192" autocomplete="off" spellcheck="false" aria-describedby="board-cookie-error board-cookie-hint"></textarea><p class="admin-hint" id="board-cookie-hint">${esc(t('cookie.hint'))}</p>`, 'board-cookie')}
      <div class="admin-form-foot"><button type="submit" class="btn primary"><span class="spinner" aria-hidden="true"></span>${icon('i-check')}<span>${esc(t('admin.board.save'))}</span></button></div></div><p class="form-error" id="board-cookie-error" role="alert" hidden></p></form></section>`;
    const form = $('form', container), input = form.elements.cookie, mode = form.elements.cookie_mode, error = $('#board-cookie-error', container);
    const path = `/api/cookie?board=${encodeURIComponent(board.id)}`;
    const save = $('[type=submit]', form);
    const updateSave = () => { save.disabled = saving || mode.value !== 'override' || !input.value.trim(); save.classList.toggle('loading', saving); };
    mode.value = cookie.source === 'board' ? 'override' : 'shared';
    const syncSegs = wireSegs(form, context);
    function paint(animateSeg = false) {
      $('#board-cookie-state', container).innerHTML = stat('cookie.label', t(`admin.board.cookieSource.${cookie.source || 'none'}`)) + stat('admin.board.cookieUpdated', dateTime(cookie.updated)) + tokenRow(token);
      $('#board-cookie-entry', container).hidden = mode.value !== 'override';
      updateSave();
      syncSegs(animateSeg);
    }
    function showCookieError(message) { error.textContent = message; error.hidden = !message; }
    async function update(remove) {
      if (saving || !context.isCurrent()) return;
      if (!remove && (mode.value !== 'override' || !input.value.trim())) { showCookieError(t('err.invalid_cookie')); input.focus(); return; }
      saving = true; [...form.elements].forEach((node) => { node.disabled = true; }); updateSave(); showCookieError('');
      let saved = false;
      try {
        const data = await api(path, remove ? { method: 'DELETE' } : json('PUT', { cookie: input.value.trim() }));
        if (!context.isCurrent()) return;
        saved = !remove;
        cookie = data; token = data.token; input.value = ''; mode.value = cookie.source === 'board' ? 'override' : 'shared'; paint();
        onSaved(data);
        toast(t(remove ? 'admin.board.cookieCleared' : 'cookie.saved'), 'ok');
      } catch (err) { if (context.isCurrent()) { showCookieError(err.message); mode.value = cookie.source === 'board' ? 'override' : 'shared'; paint(true); } }
      finally { saving = false; [...form.elements].forEach((node) => { node.disabled = false; }); updateSave(); if (saved && context.isCurrent()) flashSaved(save); }
    }
    form.addEventListener('change', async (event) => {
      if (event.target.name !== 'cookie_mode') return;
      showCookieError('');
      let reverted = false;
      if (mode.value === 'shared' && cookie.source === 'board') {
        if (await confirmDialog(t('admin.board.cookieClearConfirm')) && context.isCurrent()) await update(true);
        else { mode.value = 'override'; reverted = true; }
      } else if (mode.value === 'shared' && input.value) {
        mode.value = 'override';
        if (await confirmDialog(t('admin.unsavedConfirm')) && context.isCurrent()) { input.value = ''; mode.value = 'shared'; }
        else reverted = true;
      }
      paint(reverted);
    });
    form.addEventListener('submit', (event) => { event.preventDefault(); update(false); });
    input.addEventListener('input', () => { showCookieError(''); updateSave(); });
    paint();
    return { dirty: () => saving || !!input.value.trim() };
  }
  async function renderBoards(container, route, context) {
    let [data, overview] = await Promise.all([api('/api/admin/boards'), getOverview()]);
    if (!context.isCurrent()) return;
    let items = data.items || [], others = data.others || [];
    if (!route.id && items.length && !small.matches) {
      // Update route in place so entering #boards keeps its directional sheet entrance and avoids a second fetch.
      route = parseRoute(boardURL(items[0].id));
      history.replaceState(history.state, '', route.hash);
      state.route = route.hash;
      prevRoute = route;
    }
    const isNew = route.id === 'new';
    let board = items.find((item) => item.id === route.id);
    const side = el('aside', { className: 'admin-split-side admin-board-side', 'aria-label': t('admin.boards') });
    const detail = el('div', { className: 'admin-split-main admin-board-detail' });
    const layout = el('div', { className: `admin-split admin-boards${route.id ? ' has-detail' : ''}` }, side, detail);
    container.replaceChildren(layout);
    let listSignature = '';
    function paintList() {
      const maintaining = others.filter((item) => ['archiving', 'deleting'].includes(item.lifecycle) || (item.lifecycle === 'archived' && (operationRunning(item.operation) || item.operation?.error)));
      // Build without entrance stagger so unchanged refreshes match and leave the DOM alone.
      const html = `<a class="btn ghost" href="#boards/new"${route.id === 'new' ? ' aria-current="page"' : ''}>${icon('i-plus')}<span>${esc(t('admin.board.new'))}</span></a><ul class="admin-board-list">${items.map((item) => `<li><a class="admin-board-item" href="${boardURL(item.id)}" ${route.id === item.id ? 'aria-current="page"' : ''}><strong>${esc(item.name)}</strong><span class="admin-board-meta">${boardState(item)}${esc(t('status.countValue', { n: item.count }))} · ${esc(boardMetaTime(item))}${item.hidden ? ` · ${esc(t('board.hidden'))}` : ''}</span></a></li>`).join('')}</ul>${!items.length ? `<p class="na-empty">${esc(t('admin.emptyBoards'))}</p>` : ''}${maintaining.length ? `<section class="admin-board-maintaining"><h2>${esc(t('admin.board.maintenance'))}</h2>${maintaining.map((item) => `<div><strong>${esc(item.name)}</strong>${item.operation ? operationHTML(item.operation) : `<p>${esc(t('admin.operation.working'))}</p>`}</div>`).join('')}</section>` : ''}`;
      if (html === listSignature) return;
      const stagger = !listSignature && !context.samePage && !context.static && !reducedMotion();
      listSignature = html;
      const active = side.contains(document.activeElement) ? document.activeElement.closest('a[href]') : null;
      const focusHref = active?.getAttribute('href') || '';
      const focusIsItem = !!active?.classList.contains('admin-board-item');
      const focusIndex = focusIsItem ? [...side.querySelectorAll('.admin-board-item')].indexOf(active) : -1;
      const { scrollTop, scrollLeft } = side;
      const listScrollTop = $('.admin-board-list', side)?.scrollTop || 0;
      side.innerHTML = html;
      if (stagger) {
        const list = $('.admin-board-list', side);
        list.classList.add('admin-stagger');
        [...list.children].forEach((li, i) => li.style.setProperty('--i', i));
      }
      if (scrollTop) side.scrollTop = scrollTop;
      if (scrollLeft) side.scrollLeft = scrollLeft;
      if (listScrollTop) $('.admin-board-list', side).scrollTop = listScrollTop;
      if (active) {
        const links = [...side.querySelectorAll('.admin-board-item')];
        // Restore focus to the same entry, or a neighbour in the sidebar if that board disappeared.
        const target = focusIsItem
          ? links.find((a) => a.getAttribute('href') === focusHref) || links[Math.min(focusIndex, links.length - 1)] || $(':scope > a', side)
          : $(':scope > a', side);
        target?.focus({ preventScroll: true });
      }
    }
    const back = () => el('a', { className: 'admin-board-back', href: '#boards', textContent: t('admin.board.back') });
    paintList();
    if (!route.id) {
      detail.innerHTML = emptyHTML(t(items.length ? 'admin.board.choose' : 'admin.emptyBoards'), `<a class="btn primary" href="#boards/new">${icon('i-plus')}<span>${esc(t('admin.board.new'))}</span></a>`);
    } else if (!isNew && !board) {
      detail.innerHTML = stateHTML('mascot-oops', t('admin.board.notFound'), `<a class="btn ghost" href="#boards">${esc(t('admin.board.back'))}</a>`);
    } else if (isNew) {
      detail.append(back(), el('header', { className: 'admin-board-header' }, el('div', { className: 'admin-board-title' }, el('h2', { textContent: t('admin.board.new') }))));
      const form = el('div'); detail.append(form);
      const editor = renderBoardSettings(form, null, overview, context, async (result) => { setUnsavedGuard(); await navigate(boardURL(result.id, 'settings')); });
      setUnsavedGuard(editor.dirty);
    } else {
      detail.append(back());
      const header = el('header', { className: 'admin-board-header' });
      const failNotice = el('div', { className: 'now-warn admin-fail', hidden: true });
      const tabs = el('nav', { className: 'admin-board-tabs', 'aria-label': t('admin.board.tabs') });
      const content = el('div');
      const guide = el('div', { className: 'admin-guide', role: 'status', hidden: true });
      detail.append(header, failNotice, guide, tabs, content);
      const tab = route.tab || 'settings';
      tabs.innerHTML = ['settings', 'history', 'data'].map((key) => `<a href="${boardURL(board.id, key)}" ${key === tab ? 'aria-current="page"' : ''}>${esc(t(`admin.board.${key}`))}</a>`).join('');
      const tabSlider = createSlider(tabs, { className: 'admin-tab-indicator', insetX: 10, horizontalOnly: true });
      context.onCleanup(tabSlider.destroy);
      const activeTab = $('[aria-current="page"]', tabs);
      if (context.tabDir) {
        if (lastTabRect) tabs.scrollLeft = lastTabRect.scrollLeft;
        tabSlider.move(activeTab, true, lastTabRect);
        if (!reducedMotion()) {
          const cls = `admin-tab-${context.tabDir}`;
          content.classList.add(cls);
          content.addEventListener('animationend', (e) => { if (e.target === content) content.classList.remove(cls); }, { once: true });
        }
      } else tabSlider.move(activeTab, false);
      activeTab?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      let headerBusy = false, headerSignature = '', failSignature = '', failAnnounced = !!context.tabDir && boardFailing(board), failAnnounceTimer = 0, guideSignature = '', guideError = '', cookieRefused = false, reloadHistory = null;
      context.onCleanup(() => {
        clearTimeout(failAnnounceTimer);
        const live = $('#admin-notice-live');
        if (live) live.textContent = '';
      });
      const dataStats = () => stat('admin.images', fmtNum(board.count)) + stat('admin.originalBytes', bytes(board.bytes)) + stat('admin.latest', dateTime(board.latest)) + stat('admin.board.createdAt', dateTime(board.created)) + stat('admin.board.id', board.id);
      const locked = () => !!overview.maintenance || [...items, ...others].some((item) => operationRunning(item.operation));
      function paintFail() {
        const active = items.some((item) => item.id === board.id);
        const failing = active && boardFailing(board);
        const code = failing ? (board.code || '') : '';
        const at = failing ? nextAttempt(board) : '';
        const retry = at ? t('admin.fail.retry', { time: dateTime(at) }) : '';
        const own = board.cookie?.source === 'board';
        const signature = JSON.stringify([failing, failing ? board.failures : 0, code, retry, own]);
        if (signature === failSignature) return;
        failSignature = signature;
        const focused = failNotice.contains(document.activeElement);
        failNotice.hidden = !failing;
        if (!failing) {
          failNotice.innerHTML = '';
          failAnnounced = false;
          clearTimeout(failAnnounceTimer);
          if (focused) $('[aria-current]', tabs)?.focus({ preventScroll: true });
          return;
        }
        const key = `fail.${code}`;
        const reason = code && t(key) !== key ? t(key) : t('fail.other');
        const cookieAction = code === 'auth' || code === 'not_image';
        const action = cookieAction
          ? `<a class="btn primary" href="${own ? boardURL(board.id, 'settings') : '#cookie'}"><span>${esc(t('admin.fail.updateCookie'))}</span></a>`
          : `<a class="linkish" href="${boardURL(board.id, 'history')}">${esc(t('fail.details'))}</a>`;
        failNotice.innerHTML = `<div class="admin-fail-body"><p class="now-warn-title">${icon('i-alert')}<span>${esc(t('fail.title', { n: board.failures }))}</span></p><p>${esc(reason)}</p>${retry ? `<p class="admin-fail-retry">${esc(retry)}</p>` : ''}</div>${action}`;
        if (cookieAction && own && tab === 'settings') $('a', failNotice)?.addEventListener('click', (event) => {
          event.preventDefault();
          event.stopPropagation(); // the page's own link handler would open the tab afresh
          $('#board-cookie', content)?.focus();
        });
        if (focused) $('a', failNotice)?.focus({ preventScroll: true });
        if (!failAnnounced) {
          failAnnounced = true;
          const live = $('#admin-notice-live');
          if (live) {
            const msg = [t('fail.title', { n: board.failures }), reason, retry].filter(Boolean).join(i18n.lang === 'zh' ? '，' : '. ');
            live.textContent = '';
            clearTimeout(failAnnounceTimer);
            failAnnounceTimer = setTimeout(() => { if (context.isCurrent()) live.textContent = msg; }, 60);
          }
        }
      }
      // A new board is paused and empty: try one fetch first, then let the schedule take over.
      function paintGuide() {
        const { cookie, token } = board;
        const past = (time) => validTime(time) && new Date(time) <= new Date();
        const ready = !!cookie && cookie.source !== 'none' && !(token && past(token.expires)) && !cookieRefused;
        // Nothing to suggest while the board is archived or deleted, once its period is over, while it waits to start,
        // or while the failure notice above already reports what went wrong.
        const over = past(board.sync_until) || !items.some((item) => item.id === board.id) || boardFailing(board);
        const step = over ? '' : !board.count ? (!ready ? 'noCookie' : board.state === 'pending' ? '' : 'first') : board.count === 1 && board.paused ? 'saved' : '';
        // A cookie of the board's own is what counts for it, not the shared one.
        const own = cookie?.source === 'board';
        const signature = JSON.stringify([step, own, headerBusy, guideError]);
        if (signature === guideSignature) return;
        guideSignature = signature;
        const focused = guide.contains(document.activeElement);
        guide.hidden = !step;
        if (!step) { guide.innerHTML = ''; if (focused) $('[aria-current]', tabs)?.focus({ preventScroll: true }); return; }
        const kind = step === 'saved' ? 'schedule' : 'fetch';
        // Not disabled while it works, which would drop the keyboard focus; headerAction ignores a second press.
        const action = step === 'noCookie' ? `<a class="btn primary" href="${own ? boardURL(board.id, 'settings') : '#cookie'}"><span>${esc(t('admin.guide.cookie'))}</span></a>`
          : `<button type="button" class="btn primary${headerBusy === kind ? ' loading' : ''}" aria-busy="${headerBusy === kind}"><span class="spinner" aria-hidden="true"></span>${icon(kind === 'fetch' ? 'i-refresh' : 'i-check')}<span>${esc(t(kind === 'fetch' ? 'admin.guide.fetch' : 'admin.guide.auto'))}</span></button>`;
        guide.innerHTML = `<div><p>${esc(t(`admin.guide.${step}`))}</p>${guideError && step !== 'saved' ? `<p class="form-error">${esc(guideError)}</p>` : ''}</div>${action}`;
        $('button', guide)?.addEventListener('click', () => headerAction(kind));
        if (own && tab === 'settings') $('a', guide)?.addEventListener('click', (event) => {
          event.preventDefault();
          event.stopPropagation(); // the page's own link handler would open the tab afresh
          $('#board-cookie', content).focus();
        });
        if (focused) $('.btn', guide).focus({ preventScroll: true });
      }
      function paintHeader() {
        paintFail();
        paintGuide();
        const signature = JSON.stringify([board.name, board.state, board.paused, boardFailing(board), headerBusy]);
        if (signature === headerSignature) return;
        headerSignature = signature;
        const active = header.contains(document.activeElement) ? document.activeElement : null;
        const focused = active ? (active.id ? `#${active.id}` : active.matches('.switch') ? '.switch' : '') : '';
        header.innerHTML = `<div class="admin-board-title"><h2>${esc(board.name)}</h2>${boardState(board)}</div><div class="admin-board-actions"><span class="admin-auto"><span aria-hidden="true">${esc(t('schedule.auto'))}</span><button type="button" class="switch" role="switch" aria-checked="${!board.paused}" aria-label="${esc(t('schedule.auto'))}" ${headerBusy ? 'disabled' : ''}></button></span><button type="button" class="btn ghost${headerBusy === 'fetch' ? ' loading' : ''}" id="board-fetch" ${headerBusy ? 'disabled' : ''}>${icon('i-refresh')}<span>${esc(t('status.fetchNow'))}</span></button><a class="icon-btn" id="board-gallery" href="/?board=${encodeURIComponent(board.id)}" title="${esc(t('admin.board.gallery'))}" aria-label="${esc(t('admin.board.gallery'))}">${icon('i-open')}</a></div>`;
        $('.switch', header).addEventListener('click', () => headerAction('schedule'));
        $('#board-fetch', header).addEventListener('click', () => headerAction('fetch'));
        if (focused) $(focused, header)?.focus({ preventScroll: true });
      }
      async function refresh() {
        const result = await Promise.all([api('/api/admin/boards'), getOverview(true)]);
        if (!context.isCurrent()) return;
        [data, overview] = result; items = data.items || []; others = data.others || [];
        const current = items.find((item) => item.id === board.id);
        if (current) board = current;
        paintList(); paintHeader();
        const details = $('#board-data-stats', content);
        if (details) details.innerHTML = dataStats();
        content.querySelectorAll('[data-maintenance]').forEach((button) => { button.disabled = locked(); });
      }
      async function headerAction(kind) {
        if (headerBusy) return;
        headerBusy = kind; paintHeader();
        let result;
        try {
          result = await api(`/api/${kind}?board=${encodeURIComponent(board.id)}`, kind === 'schedule' ? json('POST', { paused: !board.paused }) : { method: 'POST' });
          if (!context.isCurrent()) return;
          if (result.board) board = { ...board, ...result.board };
          if (kind === 'schedule') toast(t(board.paused ? 'schedule.pausedToast' : 'schedule.resumedToast'), 'ok');
          else {
            const fetch = result.fetch || {};
            guideError = ['saved', 'unchanged'].includes(fetch.result) ? '' : t('fetch.failed', { msg: fetch.message || t(`fail.${fetch.code || 'other'}`) });
            cookieRefused = fetch.code === 'auth';
            toast(guideError || t(`fetch.${fetch.result}`), guideError ? 'error' : 'ok');
            if (reloadHistory) await reloadHistory(); // before the guide offers its next step, which waits for this one
          }
          await refresh();
        } catch (err) {
          if (!context.isCurrent()) return;
          if (kind === 'fetch' && !result) guideError = err.message;
          toast(err.message, 'error');
        }
        finally { headerBusy = false; if (context.isCurrent()) paintHeader(); }
      }
      paintHeader();
      if (tab === 'settings') {
        const settings = el('div'), cookies = el('div'); content.append(settings, cookies);
        const editor = renderBoardSettings(settings, board, overview, context, async (result) => { board = { ...board, ...result }; guideError = ''; cookieRefused = false; paintHeader(); await refresh(); });
        const cookieEditor = renderBoardCookie(cookies, board, context, (data) => { board = { ...board, cookie: data, token: data.token }; guideError = ''; cookieRefused = false; paintHeader(); });
        setUnsavedGuard(() => editor.dirty() || cookieEditor.dirty());
      } else if (tab === 'history') {
        let request = 0;
        const load = async () => {
          const seq = ++request;
          const result = await api(`/api/admin/history?board=${encodeURIComponent(board.id)}`);
          if (context.isCurrent() && seq === request) content.innerHTML = historyHTML(result.items || [], false);
        };
        const show = async () => {
          loading(content);
          const seq = request + 1;
          try { await load(); } catch (err) { if (context.isCurrent() && seq === request) showError(content, err, show); }
        };
        reloadHistory = load; // a fetch started from the header adds a record
        await show();
      } else if (tab === 'data') {
        content.innerHTML = `<section class="admin-panel">${stats(dataStats())}<a class="btn ghost" href="/download/all?board=${encodeURIComponent(board.id)}" download>${icon('i-download')}<span>${esc(t('admin.board.downloadAll'))}</span></a></section><section class="admin-panel admin-danger"><h2>${esc(t('admin.board.danger'))}</h2><div class="admin-danger-row"><p class="admin-hint">${esc(t('admin.board.archiveHint'))}</p><button type="button" class="btn ghost danger" data-maintenance="archive">${esc(t('admin.board.archive'))}</button></div><div class="admin-danger-row"><p class="admin-hint">${esc(t('admin.board.deleteHint'))}</p><button type="button" class="btn ghost danger" data-maintenance="delete">${esc(t('admin.board.delete'))}</button></div><div id="board-operation" aria-live="polite"></div><p class="form-error" id="board-operation-error" role="alert" hidden></p></section>`;
        $('.stats', content).id = 'board-data-stats';
        const progress = $('#board-operation', content), error = $('#board-operation-error', content);
        let operation = board.operation, polling = false, submitting = false;
        function paintOperation() {
          progress.innerHTML = operation ? operationHTML(operation) : '';
          content.querySelectorAll('[data-maintenance]').forEach((button) => { button.disabled = submitting || operationRunning(operation) || locked(); });
        }
        async function poll() {
          if (!context.isCurrent()) return;
          try {
            operation = await api(`/api/admin/boards/${encodeURIComponent(board.id)}/operation`);
            if (!context.isCurrent()) return;
            error.hidden = true; error.textContent = '';
            paintOperation();
            if (validTime(operation.finished)) {
              polling = false;
              if (operation.error) { await refresh(); paintOperation(); }
              else { setUnsavedGuard(); await navigate(operation.kind === 'archive' ? '#archives' : '#boards'); toast(t(operation.kind === 'archive' ? 'admin.board.archived' : 'admin.board.deleted'), 'ok'); }
              return;
            }
            // Boards and overview are refreshed by refreshMaintenance below; this loop only tracks progress.
          } catch (err) { if (context.isCurrent()) { error.textContent = err.message; error.hidden = false; } }
          if (context.isCurrent()) routeTimer(context, poll, 1000);
        }
        content.querySelectorAll('[data-maintenance]').forEach((button) => button.addEventListener('click', async () => {
          if (button.disabled || submitting) return;
          const kind = button.dataset.maintenance;
          const confirmedName = board.name;
          const accepted = kind === 'archive' ? await confirmDialog(t('admin.board.archiveConfirm', { name: board.name }), undefined, { label: t('admin.board.archive') }) : await confirmDialog(t('admin.board.deleteConfirm', { name: board.name }), board.name, { label: t('admin.board.delete'), danger: true });
          if (!accepted || !context.isCurrent()) return;
          submitting = true; paintOperation(); error.hidden = true;
          try {
            await refresh();
            if (!context.isCurrent()) return;
            if (locked()) throw new Error(t('err.maintenance_busy'));
            const result = await api(`/api/admin/boards/${encodeURIComponent(board.id)}${kind === 'archive' ? '/archive' : ''}`, kind === 'archive' ? { method: 'POST' } : json('DELETE', { confirm: confirmedName }));
            if (!context.isCurrent()) return;
            operation = result.operation; polling = true; paintOperation(); routeTimer(context, poll, 1000); await refresh(); paintOperation();
          } catch (err) { if (context.isCurrent()) { error.textContent = err.message; error.hidden = false; await refresh().catch(() => {}); } }
          finally { submitting = false; if (context.isCurrent()) paintOperation(); }
        }));
        paintOperation();
        if (operationRunning(operation) && !polling) { polling = true; routeTimer(context, poll, 1000); }
      }
      // Update maintenance locks without replacing dirty forms.
      async function refreshMaintenance() {
        try { await refresh(); } catch { /* Keep the current page; explicit actions surface errors. */ }
        if (context.isCurrent()) routeTimer(context, refreshMaintenance, locked() ? 1000 : 5000);
      }
      routeTimer(context, refreshMaintenance, locked() ? 1000 : 5000);
    }
    if (!board && others.some((item) => operationRunning(item.operation))) {
      async function refreshOthers() {
        try {
          const result = await api('/api/admin/boards');
          if (!context.isCurrent()) return;
          items = result.items || []; others = result.others || []; paintList();
        } catch { /* Retry while this page remains current. */ }
        if (context.isCurrent() && others.some((item) => operationRunning(item.operation))) routeTimer(context, refreshOthers, 1000);
      }
      routeTimer(context, refreshOthers, 1000);
    }
  }
  async function renderArchives(container, route, context) {
    const data = await api('/api/admin/archives');
    if (!context.isCurrent()) return;
    const items = data.items || [];
    context.actions.replaceChildren(...(items.length ? [el('span', { className: 'admin-summary', textContent: t('admin.archive.total', { n: fmtNum(items.length), size: bytes(data.bytes) }) })] : []));
    const stagger = !context.isRefresh && !context.static && !reducedMotion();
    container.innerHTML = items.length ? `<ul class="admin-archive-list${stagger ? ' admin-stagger' : ''}">${items.map((item, i) => `<li class="admin-archive-item"${stagger ? ` style="--i:${i}"` : ''}><div class="admin-archive-main"><strong>${esc(item.board_name)}</strong><span class="admin-board-meta">${esc([dateTime(item.created), t('status.countValue', { n: item.images }), bytes(item.size)].join(' · '))}</span></div><div class="admin-archive-actions"><a class="btn ghost" href="/api/admin/archives/${encodeURIComponent(item.id)}/download" download>${icon('i-download')}<span>${esc(t('common.download'))}</span></a><button type="button" class="btn ghost danger" data-archive="${esc(item.id)}"><span class="spinner" aria-hidden="true"></span><span>${esc(t('admin.archive.delete'))}</span></button></div></li>`).join('')}</ul>` : emptyHTML(t('admin.archive.empty'));
    let deleting = false;
    const deleteButtons = [...container.querySelectorAll('[data-archive]')];
    deleteButtons.forEach((button) => button.addEventListener('click', async () => {
      const item = items.find((entry) => entry.id === button.dataset.archive);
      if (deleting || button.disabled || !item || !await confirmDialog(t('admin.archive.deleteConfirm', { name: item.board_name }), undefined, { label: t('admin.archive.deleteConfirmLabel'), danger: true })) return;
      if (!context.isCurrent() || deleting) return;
      deleting = true;
      deleteButtons.forEach((node) => { node.disabled = true; });
      busy(button, true);
      try {
        await api(`/api/admin/archives/${encodeURIComponent(item.id)}`, { method: 'DELETE' });
        if (context.isCurrent()) { toast(t('admin.archive.deleted'), 'ok'); await renderArchives(container, route, { ...context, isRefresh: true }); }
      } catch (err) { if (context.isCurrent()) toast(err.message, 'error'); }
      finally { deleting = false; deleteButtons.forEach((node) => { node.disabled = false; }); busy(button, false); }
    }));
  }
  const PAGES = {
    overview: { title: 'admin.overview', render: renderOverview },
    boards: { title: 'admin.boards', render: renderBoards },
    history: { title: 'admin.history', render: renderHistory },
    cookie: { title: 'admin.cookie', render: renderCookie },
    notices: { title: 'admin.notices', render: renderNotices },
    system: { title: 'admin.system', render: renderSystem },
    archives: { title: 'admin.archives', render: renderArchives },
  };
  const PAGE_ORDER = Object.keys(PAGES);
  function parseRoute(hash = location.hash) {
    let parts;
    try { parts = hash.replace(/^#/, '').split('/').map(decodeURIComponent); }
    catch (error) { parts = []; }
    const page = parts[0] || 'overview';
    if (!parts.length) parts = ['overview'];
    else parts[0] = page;
    const valid = Object.hasOwn(PAGES, page) && (page === 'boards' ? parts.length <= 3 && parts.slice(1).every(Boolean) && (!parts[2] || ['settings', 'history', 'data'].includes(parts[2])) && (parts[1] !== 'new' || parts.length === 2) : parts.length === 1);
    return valid ? { page, id: parts[1] || '', tab: parts[2] || '', parts, hash: `#${parts.map(encodeURIComponent).join('/')}` } : { page: 'overview', id: '', tab: '', parts: ['overview'], hash: '#overview' };
  }
  function renderNav(page, animate = false) {
    const nav = $('#admin-nav');
    let links = [...nav.querySelectorAll('a[data-page]')];
    if (!links.length) {
      nav.replaceChildren(...Object.entries(PAGES).map(([key, value]) => el('a', { href: `#${key}`, 'data-page': key, textContent: t(value.title) })));
      navSlider = createSlider(nav, { className: 'admin-nav-indicator' });
      links = [...nav.querySelectorAll('a[data-page]')];
    } else links.forEach((a) => { a.textContent = t(PAGES[a.dataset.page].title); });
    let active = null;
    links.forEach((a) => { if (a.dataset.page === page) { a.setAttribute('aria-current', 'page'); active = a; } else a.removeAttribute('aria-current'); });
    if (small.matches) active?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    if (active) navSlider.move(active, animate);
  }
  async function renderRoute(overview, focusHeading = false, { animate = false, staticRender = false } = {}) {
    if (!state.admin) return;
    const route = parseRoute();
    if (location.hash !== route.hash) history.replaceState(history.state, '', route.hash);
    const from = prevRoute;
    prevRoute = route;
    state.route = route.hash;
    const samePage = !!from && from.page === route.page;
    let sheetClass = `admin-sheet admin-sheet-${route.page}`, tabDir = '';
    if (staticRender || (animate && samePage)) sheetClass += ' admin-sheet-static';
    else if (animate && from && !reducedMotion()) sheetClass += PAGE_ORDER.indexOf(route.page) >= PAGE_ORDER.indexOf(from.page) ? ' dir-next' : ' dir-prev';
    if (animate && samePage && route.page === 'boards' && from.id && from.id === route.id && (from.tab || 'settings') !== (route.tab || 'settings')) {
      tabDir = TAB_ORDER.indexOf(route.tab || 'settings') >= TAB_ORDER.indexOf(from.tab || 'settings') ? 'next' : 'prev';
      const oldTab = $('.admin-board-tabs a[aria-current="page"]');
      if (oldTab) lastTabRect = { x: oldTab.offsetLeft + 10, w: Math.max(0, oldTab.offsetWidth - 20), scrollLeft: oldTab.parentElement.scrollLeft };
    } else if (staticRender || route.page !== 'boards' || !route.id || from?.id !== route.id) lastTabRect = null;
    setUnsavedGuard();
    (state.cleanups || []).forEach((fn) => fn());
    const cleanups = state.cleanups = new Set();
    const generation = ++state.generation;
    // Every page is one sheet: the title and page-level actions head it, the sections follow.
    const actions = el('div', { className: 'admin-sheet-actions' });
    const context = { overview, focusHeading, actions, samePage, static: staticRender, tabDir, onCleanup: (fn) => { cleanups.add(fn); return () => cleanups.delete(fn); }, isCurrent: () => state.admin && generation === state.generation };
    renderNav(route.page, animate && !staticRender && !samePage);
    const root = $('#admin-content');
    const body = el('div', { className: 'admin-page' });
    root.replaceChildren(el('section', { className: sheetClass },
      el('header', { className: 'admin-sheet-head' }, el('h1', { tabindex: '-1', textContent: t(PAGES[route.page].title) }), actions), body));
    root.setAttribute('aria-busy', 'true');
    document.body.classList.add('busy');
    loading(body);
    try { await PAGES[route.page].render(body, route, context); }
    catch (error) { if (context.isCurrent()) showError(body, error, () => renderRoute(undefined, false, { staticRender: true })); }
    finally {
      if (context.isCurrent() || !state.admin) document.body.classList.remove('busy');
      if (context.isCurrent()) {
        root.removeAttribute('aria-busy');
        if (focusHeading) $('h1', root).focus({ preventScroll: true });
      }
    }
  }
  // Keep the history cursor on the edited page while a navigation is confirmed.
  // Replacing a popped entry would lose the page that Back was trying to reach.
  let pendingNavigation = null;
  async function locationChanged() {
    let targetIndex = history.state?.mvAdminIndex;
    if (!Number.isInteger(targetIndex)) {
      targetIndex = historyIndex + 1;
      history.replaceState({ ...history.state, mvAdminIndex: targetIndex }, '');
    }
    if (pendingNavigation) {
      if (targetIndex !== historyIndex) {
        if (pendingNavigation.confirming && !pendingNavigation.restoring) {
          pendingNavigation.restoring = true;
          history.go(historyIndex - targetIndex);
        }
        return;
      }
      pendingNavigation.restoring = false;
      if (pendingNavigation.confirming) return;
      pendingNavigation.confirming = true;
      const delta = pendingNavigation.targetIndex - historyIndex;
      const accepted = await guardUnsaved();
      pendingNavigation = null;
      if (accepted && state.admin) { setUnsavedGuard(); history.go(delta); }
      return;
    }
    if (!state.admin) { historyIndex = targetIndex; return; }
    const next = parseRoute().hash;
    if (next === state.route) {
      historyIndex = targetIndex;
      history.replaceState(history.state, '', next);
      return;
    }
    if (unsavedGuard() && targetIndex !== historyIndex) {
      pendingNavigation = { targetIndex, confirming: false, restoring: true };
      history.go(historyIndex - targetIndex);
      return;
    }
    historyIndex = targetIndex;
    await renderRoute(undefined, true, { animate: true });
  }
  window.addEventListener('popstate', locationChanged);
  window.addEventListener('hashchange', locationChanged);
  async function navigate(hash) {
    const next = parseRoute(hash).hash;
    if (next === state.route || !await guardUnsaved() || !state.admin) return;
    const [from, to] = [parseRoute(state.route), parseRoute(next)];
    history.pushState({ ...history.state, mvAdminIndex: ++historyIndex }, '', next);
    // Another page starts at its top; on small screens a board opens over the list and does too.
    if (from.page !== to.page || (from.id !== to.id && small.matches)) window.scrollTo(0, 0);
    await renderRoute(undefined, true, { animate: true });
  }
  document.addEventListener('click', async (event) => {
    const link = event.target.closest('a');
    if (!link || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || link.target || link.hasAttribute('download')) return;
    const target = new URL(link.href, location.href);
    if (target.hash === '#admin-content') { event.preventDefault(); $('#admin-content').focus(); return; }
    const internal = target.origin === location.origin && target.pathname === location.pathname;
    if (internal && state.admin) { event.preventDefault(); await navigate(target.hash); }
    else if (unsavedGuard()) {
      event.preventDefault();
      if (await guardUnsaved()) { setUnsavedGuard(); location.href = target.href; }
    }
  });
  window.addEventListener('beforeunload', (event) => {
    if (unsavedGuard()) { event.preventDefault(); event.returnValue = ''; }
  });
  function showLogin(message = '') {
    state.admin = false;
    state.route = '';
    prevRoute = null;
    lastTabRect = null;
    navSlider?.reset();
    ++state.generation;
    (state.cleanups || []).forEach((fn) => fn());
    state.cleanups = new Set();
    setUnsavedGuard();
    finishConfirm();
    $('#admin-shell').hidden = true;
    $('#admin-logout').hidden = true;
    $('#admin-boot').hidden = true;
    document.body.classList.remove('busy');
    const login = $('#admin-login');
    const wasHidden = login.hidden;
    login.hidden = false;
    if (wasHidden) { $('#login-form').reset(); setPasswordVisible(false); $('#login-form').elements.username.focus(); }
    $('#login-error').textContent = message;
    $('#login-error').hidden = !message;
  }
  async function authenticate() {
    const overview = await getOverview();
    state.admin = true;
    $('#admin-login').hidden = true;
    $('#admin-boot').hidden = true;
    $('#admin-shell').hidden = false;
    $('#admin-logout').hidden = false;
    await renderRoute(overview);
  }
  function setPasswordVisible(on) {
    $('#login-form').elements.password.type = on ? 'text' : 'password';
    const button = $('#pw-toggle');
    button.setAttribute('aria-pressed', String(on));
    button.dataset.i18nLabel = on ? 'login.hide' : 'login.show';
    button.setAttribute('aria-label', t(button.dataset.i18nLabel));
    $('use', button).setAttribute('href', on ? '#i-eye-off' : '#i-eye');
  }
  $('#pw-toggle').addEventListener('click', () => setPasswordVisible($('#login-form').elements.password.type === 'password'));
  $('#login-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const button = $('#login-submit');
    if (button.disabled) return;
    busy(button, true);
    $('#login-error').hidden = true;
    try {
      await api('/api/login', json('POST', { username: form.elements.username.value, password: form.elements.password.value }));
      form.elements.password.value = '';
      await authenticate();
      toast(t('login.ok'), 'ok');
    } catch (error) {
      showLogin(error.message);
      form.elements.password.select();
    } finally { busy(button, false); }
  });
  $('#admin-logout').addEventListener('click', async () => {
    if (!await guardUnsaved()) return;
    const button = $('#admin-logout'); busy(button, true);
    try { await api('/api/logout', { method: 'POST' }); showLogin(); }
    catch (error) { toast(error.message, 'error'); }
    finally { busy(button, false); }
  });
  function renderTheme() {
    const style = getComputedStyle(document.documentElement);
    $('#admin-theme use').setAttribute('href', style.colorScheme === 'dark' ? '#i-sun' : '#i-moon');
    document.querySelectorAll('meta[name="theme-color"]').forEach((node) => { node.content = style.getPropertyValue('--board').trim(); });
  }
  function toggleTheme() {
    const apply = () => {
      document.documentElement.dataset.theme = getComputedStyle(document.documentElement).colorScheme === 'dark' ? 'light' : 'dark';
      try { localStorage.setItem('mv.theme', document.documentElement.dataset.theme); } catch (error) { /* private mode */ }
      renderTheme();
    };
    if (!document.startViewTransition || reducedMotion()) return apply();
    // Reveal the new theme as a circle growing from the toggle button, as the gallery does.
    const r = $('#admin-theme').getBoundingClientRect();
    const x = r.left + r.width / 2, y = r.top + r.height / 2;
    const radius = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y));
    document.startViewTransition(apply).ready.then(() => {
      document.documentElement.animate(
        { clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${radius}px at ${x}px ${y}px)`] },
        { duration: 480, easing: 'cubic-bezier(.4, 0, .2, 1)', pseudoElement: '::view-transition-new(root)' });
    }).catch(() => {});
  }
  async function toggleLang() {
    if (!await guardUnsaved()) return;
    i18n.set(i18n.lang === 'zh' ? 'en' : 'zh');
    i18n.apply();
    if (state.admin) await renderRoute(undefined, false, { staticRender: true });
  }
  // Like the gallery bar: the border shows once content scrolls beneath it.
  const bar = $('#admin-bar');
  const markScrolled = () => bar.classList.toggle('scrolled', scrollY > 4);
  addEventListener('scroll', markScrolled, { passive: true });
  markScrolled();
  $('#admin-theme').addEventListener('click', toggleTheme);
  $('#admin-lang').addEventListener('click', toggleLang);
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', renderTheme);
  document.addEventListener('keydown', (event) => {
    if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || event.target.closest('input, textarea, select, [contenteditable]') || $('dialog[open]')) return;
    if (event.key.toLowerCase() === 't') { event.preventDefault(); toggleTheme(); }
    else if (event.key.toLowerCase() === 'l') { event.preventDefault(); toggleLang(); }
  });
  async function boot() {
    $('#admin-boot').hidden = false;
    try { await authenticate(); }
    catch (error) {
      if (error.status === 401) return;
      showError($('#admin-boot'), error, boot);
    }
  }
  i18n.apply();
  stillMascots();
  motion.addEventListener('change', stillMascots);
  small.addEventListener('change', () => navSlider?.sync());
  document.fonts?.ready.then(() => navSlider?.sync());
  renderTheme();
  boot();
})();
