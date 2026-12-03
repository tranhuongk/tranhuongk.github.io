/* Ruster Admin: quản lý session RustDesk (OSS) qua API ruster-admin trên server cá nhân.
 * - Mọi dữ liệu từ server chỉ được chèn bằng textContent (không innerHTML) để chống XSS.
 * - Đăng nhập chỉ bằng mật khẩu (như trang quản lý proxy): POST /login -> token phiên, lưu localStorage;
 *   401 thì xoá token và quay về màn đăng nhập. Trang không chứa bí mật nào.
 * - ?demo=1: chạy với dữ liệu mẫu, không gọi mạng. */
(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const DEMO = new URLSearchParams(location.search).has('demo');
  const REFRESH_MS = 5000;
  const TOKEN_KEY = 'ruster.admin.token';
  // API trên VPS (Caddy trỏ /ruster-api -> ruster-admin). ?api=http://127.0.0.1:PORT chỉ nhận loopback để thử local;
  // không nhận địa chỉ ngoài, tránh link lạ lừa người dùng gõ mật khẩu vào server khác.
  const API = (() => {
    const o = new URLSearchParams(location.search).get('api');
    try { const u = new URL(o); if (u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname)) return u.origin; } catch { /* dùng mặc định */ }
    return 'https://103-75-184-121.sslip.io/ruster-api';
  })();

  // ---------- lưu token (storage có thể bị chặn -> chỉ sống trong tab này)
  const store = {
    get() { try { return localStorage.getItem(TOKEN_KEY) || ''; } catch { return ''; } },
    set(v) { try { v ? localStorage.setItem(TOKEN_KEY, v) : localStorage.removeItem(TOKEN_KEY); } catch { /* bỏ qua */ } },
  };

  const S = {
    token: store.get(), tab: 'sessions', timer: null, skew: 0, busy: false,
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
        { ip: '127.0.0.1', port: 57708, relay_port: 21119, kind: 'web', since: t0 - 40, device_ids: [] },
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
      if (path === '/password') return { ok: true, sessions_dropped: 0 };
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
      res = await fetch(API + path, {
        method, cache: 'no-store', signal: AbortSignal.timeout(10000),
        headers: { ...(S.token ? { Authorization: 'Bearer ' + S.token } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
    } catch (e) {
      throw new ApiError('Không gọi được VPS. Kiểm tra Caddy đã trỏ /ruster-api chưa, và RUSTER_ORIGIN có chứa ' + location.origin + '.', 0);
    }
    let data = {};
    try { data = await res.json(); } catch { /* không phải JSON */ }
    if (res.status === 401 && path !== '/login') { logout('Phiên đăng nhập đã hết.'); throw new ApiError('Phiên đăng nhập đã hết.', 401); }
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
  // Web client đi qua Caddy nên hbbr chỉ thấy 127.0.0.1: không có IP thật để ngắt/chặn.
  const viaProxy = (ip) => ip === '127.0.0.1' || ip === '::1';
  const ipText = (ip) => (viaProxy(ip) ? 'Qua Caddy (web)' : ip);

  function renderSessions() {
    const body = $('sessionsBody');
    clear(body);
    const rows = S.sessions.active;
    $('sessionsEmpty').hidden = rows.length > 0;
    for (const s of rows) {
      body.append(el('tr', {},
        td(kindBadge(s.kind), 'hide-sm'),
        td([ipText(s.ip), isBlocked(s.ip) ? el('span', { class: 'badge blocked', text: ' đã chặn' }) : null], viaProxy(s.ip) ? '' : 'mono'),
        td(String(s.port), 'mono'),
        td(deviceLabel(s.device_ids)),
        el('td', { 'data-since': s.since, class: 'dur', text: fmtDuration(nowSrv() - s.since) }),
        el('td', { class: 'actions' },
          el('button', { type: 'button', class: 'btn sm', text: 'Ngắt', disabled: viaProxy(s.ip), title: viaProxy(s.ip) ? 'Session web đi qua Caddy, không có IP thật' : null, onclick: () => doKick(s, false) }),
          el('button', { type: 'button', class: 'btn sm danger', text: 'Ngắt + chặn', disabled: viaProxy(s.ip), onclick: () => doKick(s, true) }))));
    }
    const rec = S.sessions.recent.slice(0, 30);
    $('recentCount').textContent = `(${S.sessions.recent.length})`;
    const rb = $('recentBody');
    clear(rb);
    for (const r of rec) {
      rb.append(el('tr', {}, td(kindBadge(r.kind), 'hide-sm'), td(ipText(r.ip), viaProxy(r.ip) ? '' : 'mono'), td(String(r.port), 'mono'), td(deviceLabel(r.device_ids)),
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
      if (e.status === 401) return; // api() đã đưa về màn đăng nhập
      if (manual) toast(e.message, true);
      const b = $('banner');
      b.hidden = false; b.className = 'banner bad'; b.textContent = e.message;
    } finally { S.busy = false; }
  }

  const signedIn = () => DEMO || !!S.token;

  function startAuto() {
    clearInterval(S.timer);
    // Chưa đăng nhập (vd phiên vừa hết hạn) thì không làm mới: tránh gọi API không token và xoá chữ người dùng đang gõ ở ô mật khẩu.
    if (signedIn() && $('autoRefresh').checked) S.timer = setInterval(() => { if (!document.hidden && signedIn()) refresh(false); }, REFRESH_MS);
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

  async function changePassword() {
    const cur = $('pwCur').value, nw = $('pwNew').value, nw2 = $('pwNew2').value;
    const e = $('pwError'), btn = $('pwBtn');
    const fail = (m) => { e.textContent = m; e.hidden = false; };
    e.hidden = true;
    if (nw.length < 10) return fail('Mật khẩu mới cần ít nhất 10 ký tự.');
    if (nw !== nw2) return fail('Hai lần nhập mật khẩu mới không khớp.');
    if (nw === cur) return fail('Mật khẩu mới phải khác mật khẩu hiện tại.');
    if (!(await confirmDlg('Đổi mật khẩu?', 'Các trình duyệt/thiết bị khác đang đăng nhập sẽ bị đăng xuất. Phiên này giữ nguyên.', 'Đổi mật khẩu'))) return;
    btn.disabled = true;
    btn.textContent = 'Đang đổi…';
    try {
      const d = await api('POST', '/password', { current: cur, new: nw });
      $('pwForm').reset();
      toast(d.sessions_dropped ? `Đã đổi mật khẩu. Đã đăng xuất ${d.sessions_dropped} phiên khác.` : 'Đã đổi mật khẩu.');
    } catch (err) {
      fail(err.message);
    } finally {
      btn.disabled = false;
      btn.textContent = 'Đổi mật khẩu';
    }
  }

  // ---------- đăng nhập / điều hướng
  function show(loggedIn) {
    $('login').hidden = loggedIn;
    $('app').hidden = !loggedIn;
    $('topActions').hidden = !loggedIn;
  }

  function logout(msg) {
    if (DEMO) { location.href = location.pathname; return; }
    clearInterval(S.timer);
    if (S.token && !DEMO) fetch(API + '/logout', { method: 'POST', headers: { Authorization: 'Bearer ' + S.token } }).catch(() => {});
    S.token = '';
    store.set('');
    setDot(false);
    show(false);
    const e = $('loginError');
    e.textContent = msg || '';
    e.hidden = !msg;
    $('passInput').value = '';
    $('passInput').focus();
  }

  async function login(password) {
    const e = $('loginError'), btn = $('loginBtn');
    e.hidden = true;
    btn.disabled = true;
    btn.textContent = 'Đang đăng nhập…';
    try {
      const d = await api('POST', '/login', { password });
      S.token = d.token;
      store.set(d.token);
      $('passInput').value = '';
      show(true);
      await refresh(true);
      startAuto();
    } catch (err) {
      e.textContent = err.message;
      e.hidden = false;
    } finally {
      btn.disabled = false;
      btn.textContent = 'Đăng nhập';
    }
  }

  function selectTab(name) {
    S.tab = name;
    document.querySelectorAll('.tabs button').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === name)));
    for (const t of ['sessions', 'devices', 'blocked', 'password']) $('tab-' + t).hidden = t !== name;
  }

  function init() {
    document.querySelectorAll('.tabs button').forEach((b) => b.addEventListener('click', () => selectTab(b.dataset.tab)));
    $('refreshBtn').addEventListener('click', () => refresh(true));
    $('logoutBtn').addEventListener('click', () => logout());
    $('autoRefresh').addEventListener('change', startAuto);
    $('deviceSearch').addEventListener('input', renderDevices);
    $('loginForm').addEventListener('submit', (ev) => { ev.preventDefault(); login($('passInput').value); });
    $('pwForm').addEventListener('submit', (ev) => { ev.preventDefault(); changePassword(); });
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
    if (S.token) { show(true); refresh(true).then(startAuto); } else { show(false); $('passInput').focus(); }
  }

  init();
})();
