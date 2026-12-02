/* Ruster Admin: quản lý session RustDesk (OSS) qua API ruster-admin trên server cá nhân.
 * - Mọi dữ liệu từ server chỉ được chèn bằng textContent (không innerHTML) để chống XSS.
 * - Token chỉ nằm trong bộ nhớ / sessionStorage (hoặc localStorage nếu bấm "Ghi nhớ"), không có trong mã nguồn.
 * - ?demo=1: chạy với dữ liệu mẫu, không gọi mạng. */
(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const DEMO = new URLSearchParams(location.search).has('demo');
  const REFRESH_MS = 5000;

  // ---------- lưu trữ (có thể bị chặn -> luôn bọc try/catch)
  const store = {
    get(k) { try { return localStorage.getItem(k) ?? sessionStorage.getItem(k); } catch { return null; } },
    set(k, v, persist) {
      try { (persist ? localStorage : sessionStorage).setItem(k, v); (persist ? sessionStorage : localStorage).removeItem(k); } catch { /* bỏ qua */ }
    },
    del(k) { try { localStorage.removeItem(k); sessionStorage.removeItem(k); } catch { /* bỏ qua */ } },
  };

  const S = {
    api: '', token: '', tab: 'sessions', timer: null, skew: 0, busy: false,
    sessions: { active: [], recent: [] }, devices: [], blocked: [], status: null, deviceError: '',
  };

  // ---------- tiện ích DOM
  function el(tag, props, ...kids) {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (k === 'class') n.className = v;
      else if (k === 'text') n.textContent = v;
      else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
      else if (v !== false && v != null) n.setAttribute(k, v === true ? '' : v);
    }
    for (const kid of kids.flat()) if (kid != null) n.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
    return n;
  }
  const clear = (n) => { while (n.firstChild) n.removeChild(n.firstChild); };
  const td = (content, cls) => el('td', cls ? { class: cls } : {}, content);

  function fmtDuration(sec) {
    sec = Math.max(0, Math.floor(sec));
    if (sec < 60) return `${sec} giây`;
    const m = Math.floor(sec / 60), s = sec % 60;
    if (sec < 3600) return `${m} phút ${String(s).padStart(2, '0')} giây`;
    const h = Math.floor(sec / 3600);
    if (sec < 86400) return `${h} giờ ${String(m % 60).padStart(2, '0')} phút`;
    return `${Math.floor(sec / 86400)} ngày ${h % 24} giờ`;
  }
  const fmtTime = (epoch) => (epoch ? new Date(epoch * 1000).toLocaleString('vi-VN') : '');
  const nowSrv = () => Date.now() / 1000 + S.skew;

  let toastTimer;
  function toast(msg, bad) {
    const t = $('toast');
    t.textContent = msg;
    t.className = 'toast' + (bad ? ' bad' : '');
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.hidden = true; }, bad ? 7000 : 3500);
  }

  function confirmDlg(title, text, okLabel) {
    return new Promise((resolve) => {
      const d = $('confirmDlg');
      $('confirmTitle').textContent = title;
      $('confirmText').textContent = text;
      $('confirmOk').textContent = okLabel || 'Xác nhận';
      d.returnValue = 'cancel';
      d.addEventListener('close', () => resolve(d.returnValue === 'ok'), { once: true });
      d.showModal();
    });
  }

  // ---------- gọi API (demo hoặc thật)
  const mock = (() => {
    const t0 = Date.now() / 1000;
    const m = {
      active: [
        { ip: '203.0.113.7', port: 50111, relay_port: 21117, kind: 'relay', since: t0 - 754, device_ids: ['123456789'] },
        { ip: '198.51.100.9', port: 42222, relay_port: 21117, kind: 'relay', since: t0 - 95, device_ids: ['987654321'] },
        { ip: '192.0.2.44', port: 60001, relay_port: 21119, kind: 'web', since: t0 - 12, device_ids: [] },
      ],
      recent: [{ ip: '203.0.113.7', port: 50001, relay_port: 21117, kind: 'relay', start: t0 - 4000, end: t0 - 3100, device_ids: ['123456789'] }],
      devices: [
        { id: '123456789', ip: '203.0.113.7', created_at: '2026-10-01 10:00:00', note: 'Laptop văn phòng' },
        { id: '987654321', ip: '198.51.100.9', created_at: '2026-11-02 09:30:00', note: '' },
        { id: '555000111', ip: '', created_at: '2026-11-20 21:05:00', note: 'Máy ở nhà' },
      ],
      blocked: [{ ip: '192.0.2.200', at: t0 - 86400, reason: 'quét cổng' }],
    };
    return async (method, path, body) => {
      await new Promise((r) => setTimeout(r, 120));
      if (path === '/status') return { version: 'demo', now: Date.now() / 1000, relay_ports: [21117, 21119], blocked_count: m.blocked.length,
        sources: { connections: { ok: true, error: '' }, devices: { ok: true, error: '', count: m.devices.length, path: 'demo' }, hbbr: { ok: true, error: '' } } };
      if (path === '/sessions') return { now: Date.now() / 1000, ok: true, error: '', active: m.active, recent: m.recent };
      if (path === '/devices') return { ok: true, error: '', devices: m.devices };
      if (path === '/blocked') return { blocked: m.blocked };
      if (path === '/block') { m.blocked.unshift({ ip: body.ip, at: Date.now() / 1000, reason: body.reason || '' }); return { saved: true, applied: true, error: '' }; }
      if (path === '/unblock') { m.blocked = m.blocked.filter((b) => b.ip !== body.ip); return { removed: true, applied: true, error: '' }; }
      if (path === '/kick') {
        const hit = m.active.filter((s) => s.ip === body.ip && (body.port == null || s.port === body.port));
        m.active = m.active.filter((s) => !hit.includes(s));
        hit.forEach((s) => m.recent.unshift({ ip: s.ip, port: s.port, relay_port: s.relay_port, kind: s.kind, start: s.since, end: Date.now() / 1000, device_ids: s.device_ids }));
        const res = { found: hit.length, closed: hit.length, errors: [] };
        if (body.block) { m.blocked.unshift({ ip: body.ip, at: Date.now() / 1000, reason: body.reason || '' }); res.block = { saved: true, applied: true, error: '' }; }
        return res;
      }
      throw new ApiError('Không có đường dẫn demo ' + path, 404);
    };
  })();

  class ApiError extends Error { constructor(msg, status) { super(msg); this.status = status; } }

  async function api(method, path, body) {
    if (DEMO) return mock(method, path, body);
    let res;
    try {
      res = await fetch(S.api + path, {
        method, cache: 'no-store', signal: AbortSignal.timeout(10000),
        headers: { Authorization: 'Bearer ' + S.token, ...(body ? { 'Content-Type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
    } catch (e) {
      throw new ApiError('Không kết nối được tới API. Kiểm tra địa chỉ, Caddy đã trỏ /ruster-api chưa, và RUSTER_ORIGIN có chứa ' + location.origin + '.', 0);
    }
    let data = {};
    try { data = await res.json(); } catch { /* không phải JSON */ }
    if (!res.ok) throw new ApiError(data.error || `Lỗi HTTP ${res.status}`, res.status);
    return data;
  }

  // ---------- hiển thị
  function deviceLabel(ids) {
    if (!ids || !ids.length) return el('span', { class: 'muted', text: '–' });
    const note = (id) => (S.devices.find((d) => d.id === id) || {}).note;
    return el('span', { class: 'mono', text: ids.map((id) => (note(id) ? `${id} (${note(id)})` : id)).join(', ') });
  }
  const kindBadge = (kind) => el('span', { class: 'badge ' + kind, text: kind === 'web' ? 'web' : 'relay' });
  const isBlocked = (ip) => S.blocked.some((b) => b.ip === ip);

  function renderSessions() {
    const body = $('sessionsBody');
    clear(body);
    const rows = S.sessions.active;
    $('sessionsEmpty').hidden = rows.length > 0;
    for (const s of rows) {
      body.append(el('tr', {},
        td(kindBadge(s.kind), 'hide-sm'),
        td([s.ip, isBlocked(s.ip) ? el('span', { class: 'badge blocked', text: ' đã chặn' }) : null], 'mono'),
        td(String(s.port), 'mono'),
        td(deviceLabel(s.device_ids)),
        el('td', { 'data-since': s.since, class: 'dur', text: fmtDuration(nowSrv() - s.since) }),
        el('td', { class: 'actions' },
          el('button', { type: 'button', class: 'btn sm', text: 'Ngắt', onclick: () => doKick(s, false) }),
          el('button', { type: 'button', class: 'btn sm danger', text: 'Ngắt + chặn', onclick: () => doKick(s, true) }))));
    }
    const rec = S.sessions.recent.slice(0, 30);
    $('recentCount').textContent = `(${S.sessions.recent.length})`;
    const rb = $('recentBody');
    clear(rb);
    for (const r of rec) {
      rb.append(el('tr', {}, td(kindBadge(r.kind), 'hide-sm'), td(r.ip, 'mono'), td(String(r.port), 'mono'), td(deviceLabel(r.device_ids)),
        td(fmtTime(r.start)), td(fmtDuration(r.end - r.start))));
    }
    if (!rec.length) rb.append(el('tr', {}, el('td', { colspan: 6, class: 'muted', text: 'Chưa có.' })));
  }

  function renderDevices() {
    const q = $('deviceSearch').value.trim().toLowerCase();
    const live = new Set(S.sessions.active.map((s) => s.ip));
    const rows = S.devices.filter((d) => !q || `${d.id} ${d.ip} ${d.note}`.toLowerCase().includes(q));
    const body = $('devicesBody');
    clear(body);
    for (const d of rows) {
      body.append(el('tr', {},
        td(d.id, 'mono'), td(d.ip || '–', 'mono'), el('td', { class: 'wrap', text: d.note || '' }), td(d.created_at),
        td(d.ip && live.has(d.ip) ? el('span', { class: 'badge live', text: 'đang có session' }) : (d.ip && isBlocked(d.ip) ? el('span', { class: 'badge blocked', text: 'IP bị chặn' }) : '')),
        el('td', { class: 'actions' }, d.ip && !isBlocked(d.ip)
          ? el('button', { type: 'button', class: 'btn sm danger', text: 'Chặn IP', onclick: () => doBlock(d.ip, `thiết bị ${d.id}`) }) : null)));
    }
    const e = $('devicesEmpty');
    e.hidden = rows.length > 0;
    e.textContent = S.deviceError ? `Không đọc được danh sách thiết bị: ${S.deviceError}` : (q ? 'Không có thiết bị khớp.' : 'Chưa có thiết bị nào đăng ký.');
  }

  function renderBlocked() {
    const body = $('blockedBody');
    clear(body);
    $('blockedEmpty').hidden = S.blocked.length > 0;
    for (const b of S.blocked) {
      body.append(el('tr', {}, td(b.ip, 'mono'), td(fmtTime(b.at)), el('td', { class: 'wrap', text: b.reason || '' }),
        el('td', { class: 'actions' }, el('button', { type: 'button', class: 'btn sm', text: 'Bỏ chặn', onclick: () => doUnblock(b.ip) }))));
    }
  }

  function renderStatus() {
    $('statSessions').textContent = S.sessions.active.length;
    $('statDevices').textContent = S.status ? S.status.sources.devices.count : '–';
    $('statBlocked').textContent = S.blocked.length;
    const b = $('banner');
    const problems = [];
    if (S.status) {
      const src = S.status.sources;
      if (!src.connections.ok) problems.push(['bad', `Không đọc được kết nối relay: ${src.connections.error}`]);
      if (!src.devices.ok) problems.push(['warn', `Thiếu danh sách thiết bị: ${src.devices.error}`]);
      if (!src.hbbr.ok) problems.push(['warn', `Không gọi được hbbr nên chưa chặn IP được (ngắt kết nối vẫn dùng): ${src.hbbr.error}`]);
    }
    b.hidden = problems.length === 0;
    b.className = 'banner' + (problems.some((p) => p[0] === 'bad') ? ' bad' : '');
    clear(b);
    if (problems.length) b.append(el('ul', {}, problems.map((p) => el('li', { text: p[1] }))));
  }

  const renderAll = () => { renderStatus(); renderSessions(); renderDevices(); renderBlocked(); };

  function tickDurations() {
    document.querySelectorAll('td.dur').forEach((c) => { c.textContent = fmtDuration(nowSrv() - Number(c.dataset.since)); });
  }

  function setDot(ok) { $('statusDot').className = 'dot ' + (ok ? 'ok' : 'bad'); }

  // ---------- tải dữ liệu
  async function refresh(manual) {
    if (S.busy) return;
    S.busy = true;
    try {
      const [st, se, de, bl] = await Promise.all([api('GET', '/status'), api('GET', '/sessions'), api('GET', '/devices'), api('GET', '/blocked')]);
      S.skew = (se.now || Date.now() / 1000) - Date.now() / 1000;
      setDot(true);
      // Chỉ dựng lại khi dữ liệu đổi: tránh nuốt cú bấm giữa chừng khi tự làm mới.
      const sig = JSON.stringify([st.sources, st.blocked_count, se.active, se.recent, bl.blocked, de.devices, de.error]);
      const changed = sig !== S.sig || manual;
      S.sig = sig;
      S.status = st; S.sessions = se; S.blocked = bl.blocked;
      S.devices = de.devices; S.deviceError = de.ok ? '' : de.error;
      if (changed) renderAll();
    } catch (e) {
      setDot(false);
      S.sig = '';
      if (e.status === 401 || e.status === 429) { logout(e.message); return; }
      if (manual) toast(e.message, true);
      const b = $('banner');
      b.hidden = false; b.className = 'banner bad'; b.textContent = e.message;
    } finally { S.busy = false; }
  }

  function startAuto() {
    clearInterval(S.timer);
    if ($('autoRefresh').checked) S.timer = setInterval(() => { if (!document.hidden) refresh(false); }, REFRESH_MS);
  }

  // ---------- hành động
  async function act(path, body, okMsg) {
    try {
      const res = await api('POST', path, body);
      const warn = [res.error, res.block && res.block.error, ...(res.errors || [])].filter(Boolean).join(' | ');
      toast(warn ? `${okMsg(res)} Lưu ý: ${warn}` : okMsg(res), !!warn);
    } catch (e) { toast(e.message, true); }
    await refresh(false);
  }

  async function doKick(s, alsoBlock) {
    const ok = await confirmDlg(alsoBlock ? 'Ngắt và chặn IP?' : 'Ngắt kết nối?',
      `${s.ip}:${s.port} (${s.kind})${alsoBlock ? '. IP này sẽ bị chặn, mọi kết nối mới từ IP đó qua relay đều bị từ chối cho tới khi bạn bỏ chặn.' : '. Người dùng có thể kết nối lại ngay.'}`,
      alsoBlock ? 'Ngắt + chặn' : 'Ngắt');
    if (!ok) return;
    await act('/kick', { ip: s.ip, port: s.port, block: alsoBlock || undefined, reason: alsoBlock ? 'ngắt + chặn từ trang admin' : undefined },
      (r) => `Đã ngắt ${r.closed}/${r.found} kết nối${r.block ? ' và chặn IP' : ''}.`);
  }

  async function doBlock(ip, reason) {
    if (!(await confirmDlg('Chặn IP?', `${ip}: mọi kết nối mới từ IP này qua relay sẽ bị từ chối. Kết nối đang mở không bị ngắt (dùng "Ngắt + chặn" nếu cần).`, 'Chặn'))) return;
    await act('/block', { ip, reason }, () => `Đã chặn ${ip}.`);
  }

  async function doUnblock(ip) {
    if (!(await confirmDlg('Bỏ chặn IP?', `${ip} sẽ được phép kết nối lại.`, 'Bỏ chặn'))) return;
    await act('/unblock', { ip }, () => `Đã bỏ chặn ${ip}.`);
  }

  // ---------- đăng nhập / điều hướng
  function show(loggedIn) {
    $('login').hidden = loggedIn;
    $('app').hidden = !loggedIn;
    $('topActions').hidden = !loggedIn;
  }

  function logout(msg) {
    clearInterval(S.timer);
    store.del('ruster.token');
    S.token = '';
    setDot(false);
    show(false);
    if (msg) { const e = $('loginError'); e.textContent = msg; e.hidden = false; }
    $('tokenInput').value = '';
  }

  function normalizeApi(raw) {
    let u;
    try { u = new URL(raw.trim()); } catch { return null; }
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
    if (u.protocol !== 'https:' && !(local && u.protocol === 'http:')) return null; // trang https không gọi được http (mixed content)
    return u.origin + u.pathname.replace(/\/+$/, '');
  }

  async function login(api0, token, remember) {
    const e = $('loginError');
    e.hidden = true;
    const url = normalizeApi(api0);
    if (!url) { e.textContent = 'Địa chỉ API phải bắt đầu bằng https:// (http chỉ cho localhost).'; e.hidden = false; return; }
    S.api = url; S.token = token;
    $('loginBtn').disabled = true;
    try {
      await api('GET', '/status');
    } catch (err) {
      e.textContent = err.message; e.hidden = false; $('loginBtn').disabled = false; return;
    }
    $('loginBtn').disabled = false;
    store.set('ruster.api', url, true);
    store.set('ruster.token', token, remember);
    show(true);
    await refresh(true);
    startAuto();
  }

  function selectTab(name) {
    S.tab = name;
    document.querySelectorAll('.tabs button').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === name)));
    for (const t of ['sessions', 'devices', 'blocked']) $('tab-' + t).hidden = t !== name;
  }

  function init() {
    document.querySelectorAll('.tabs button').forEach((b) => b.addEventListener('click', () => selectTab(b.dataset.tab)));
    $('refreshBtn').addEventListener('click', () => refresh(true));
    $('logoutBtn').addEventListener('click', () => logout());
    $('autoRefresh').addEventListener('change', startAuto);
    $('deviceSearch').addEventListener('input', renderDevices);
    $('loginForm').addEventListener('submit', (ev) => { ev.preventDefault(); login($('apiInput').value, $('tokenInput').value.trim(), $('rememberInput').checked); });
    $('blockForm').addEventListener('submit', (ev) => {
      ev.preventDefault();
      const ip = $('blockIp').value.trim();
      if (!ip) return;
      doBlock(ip, $('blockReason').value.trim() || 'chặn tay từ trang admin').then(() => { $('blockIp').value = ''; $('blockReason').value = ''; });
    });
    setInterval(tickDurations, 1000);

    if (DEMO) {
      $('demoTag').hidden = false;
      document.title = 'Ruster Admin (demo)';
      show(true);
      refresh(true).then(startAuto);
      return;
    }
    const savedApi = store.get('ruster.api'), savedTok = store.get('ruster.token');
    if (savedApi) $('apiInput').value = savedApi;
    show(false);
    if (savedApi && savedTok) { $('rememberInput').checked = true; login(savedApi, savedTok, true); }
  }

  init();
})();
