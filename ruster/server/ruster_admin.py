#!/usr/bin/env python3
"""ruster-admin: API nhỏ chạy cạnh hbbs/hbbr (RustDesk Server OSS) cho trang /ruster/admin.

RustDesk OSS không có API liệt kê session, nên dịch vụ này tự lấy từ 3 nguồn:
  1. `ss`            -> các kết nối TCP đang mở tới cổng relay (hbbr 21117/21119) = session đang chạy qua relay.
  2. db_v2.sqlite3   -> danh sách thiết bị đã đăng ký (id, IP gần nhất, ghi chú).
  3. hbbr admin port -> chặn / bỏ chặn IP (127.0.0.1:21117, chỉ nhận lệnh từ loopback).
Ngắt kết nối dùng `ss -K` (cần CAP_NET_ADMIN, unit systemd đã cấp).

Giới hạn: kết nối P2P trực tiếp không đi qua server nên KHÔNG thấy được.

Chỉ dùng thư viện chuẩn Python 3.8+. Cấu hình bằng biến môi trường RUSTER_* (xem phần CFG).
"""
from __future__ import annotations

import base64
import hashlib
import hmac
import ipaddress
import json
import os
import secrets
import socket
import sqlite3
import subprocess
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import quote

VERSION = "1.0.0"


def _env(name: str, default: str) -> str:
    return os.environ.get(name, default)


CFG = {
    "listen": _env("RUSTER_LISTEN", "127.0.0.1"),
    "port": int(_env("RUSTER_PORT", "21120")),
    "password_file": _env("RUSTER_PASSWORD_FILE", "/etc/ruster-admin/password.hash"),
    "state_dir": _env("RUSTER_STATE_DIR", "/var/lib/ruster-admin"),
    "origins": [o.strip().rstrip("/") for o in _env("RUSTER_ORIGIN", "https://tranhuongk.github.io").split(",") if o.strip()],
    "relay_ports": sorted({int(p) for p in _env("RUSTER_RELAY_PORTS", "21117,21119").split(",") if p.strip()}),
    "hbbr_admin": _env("RUSTER_HBBR_ADMIN", "127.0.0.1:21117"),
    "db": _env("RUSTER_DB", ""),
    "ss": _env("RUSTER_SS", "ss"),
    "poll": float(_env("RUSTER_POLL", "3")),
}

DB_CANDIDATES = [
    "/var/lib/rustdesk-server/db_v2.sqlite3",
    "/opt/rustdesk/db_v2.sqlite3",
    "/opt/rustdesk-server/db_v2.sqlite3",
    "/root/db_v2.sqlite3",
    "/data/db_v2.sqlite3",
    "/home/rustdesk/db_v2.sqlite3",
]
WEB_PORTS = {21118, 21119}  # websocket (client web) -> hiển thị là "web"
MAX_BODY = 4096
RECENT_KEEP = 200
FAIL_LIMIT, FAIL_LOCK_SECONDS = 5, 300


def log(*a) -> None:
    print(time.strftime("%Y-%m-%d %H:%M:%S"), *a, file=sys.stderr, flush=True)


# --------------------------------------------------------------------------- kết nối (ss)

_lock = threading.Lock()
_first_seen: dict[tuple[str, int, int], float] = {}
_recent: list[dict] = []
_scan_state = {"ts": 0.0, "ok": False, "error": "chưa quét"}


def _norm_ip(s: str) -> str:
    s = s.strip("[]").split("%")[0]
    return s[7:] if s.startswith("::ffff:") else s


def scan_connections() -> tuple[list[tuple[str, int, int]] | None, str]:
    """Trả ([(ip, cổng peer, cổng relay)], lỗi). Lỗi != '' thì danh sách là None."""
    try:
        r = subprocess.run([CFG["ss"], "-H", "-t", "-n", "state", "established"],
                           capture_output=True, text=True, timeout=5)
    except (OSError, subprocess.TimeoutExpired) as e:
        return None, f"không chạy được ss: {e}"
    if r.returncode != 0:
        return None, (r.stderr.strip() or f"ss thoát mã {r.returncode}")[:200]
    conns = []
    for line in r.stdout.splitlines():
        parts = line.split()
        if len(parts) < 4:
            continue
        try:
            lport = int(parts[-2].rsplit(":", 1)[1])
            pip, pport = parts[-1].rsplit(":", 1)
            pport = int(pport)
        except (ValueError, IndexError):
            continue
        if lport in CFG["relay_ports"]:
            conns.append((_norm_ip(pip), pport, lport))
    return conns, ""


def refresh_connections() -> None:
    conns, err = scan_connections()
    now = time.time()
    with _lock:
        _scan_state.update(ts=now, ok=conns is not None, error=err)
        if conns is None:
            return
        live = set(conns)
        for key in live:
            _first_seen.setdefault(key, now)
        for key in [k for k in _first_seen if k not in live]:
            start = _first_seen.pop(key)
            _recent.insert(0, {"ip": key[0], "port": key[1], "relay_port": key[2], "start": start, "end": now})
        del _recent[RECENT_KEEP:]


def _kind(relay_port: int) -> str:
    return "web" if relay_port in WEB_PORTS else "relay"


# --------------------------------------------------------------------------- thiết bị (sqlite)

_dev_cache = {"ts": 0.0, "data": None, "error": "", "path": ""}


def _find_db() -> str | None:
    for p in [CFG["db"]] + DB_CANDIDATES:
        if p and os.path.isfile(p):
            return p
    return None


def read_devices(max_age: float = 10.0) -> tuple[list[dict] | None, str, str]:
    now = time.time()
    with _lock:
        if now - _dev_cache["ts"] < max_age and (_dev_cache["data"] is not None or _dev_cache["error"]):
            return _dev_cache["data"], _dev_cache["error"], _dev_cache["path"]
    path = _find_db()
    data, err = None, ""
    if not path:
        err = "không tìm thấy db_v2.sqlite3 (đặt RUSTER_DB=đường dẫn)"
    else:
        for mode in ("mode=ro", "immutable=1"):
            try:
                con = sqlite3.connect(f"file:{quote(path)}?{mode}", uri=True, timeout=2)
                try:
                    cols = {r[1] for r in con.execute("PRAGMA table_info(peer)")}
                    if "id" not in cols:
                        raise sqlite3.Error("bảng peer không có cột id")
                    want = [c for c in ("id", "created_at", "status", "note", "info") if c in cols]
                    rows = con.execute(f"SELECT {','.join(want)} FROM peer").fetchall()  # tên cột lấy từ danh sách cố định
                finally:
                    con.close()
                data = []
                for row in rows:
                    d = dict(zip(want, row))
                    ip = ""
                    try:
                        info = d.get("info")
                        if isinstance(info, bytes):
                            info = info.decode("utf-8", "replace")
                        ip = _norm_ip(str((json.loads(info) if info else {}).get("ip", "")))
                    except (ValueError, AttributeError):
                        pass
                    note = d.get("note")
                    data.append({
                        "id": str(d["id"]),
                        "ip": ip,
                        "created_at": str(d.get("created_at") or ""),
                        "note": note.decode("utf-8", "replace") if isinstance(note, bytes) else (note or ""),
                    })
                err = ""
                break
            except sqlite3.Error as e:
                err = f"không đọc được db: {e}"
                data = None
    with _lock:
        _dev_cache.update(ts=now, data=data, error=err, path=path or "")
    return data, err, path or ""


# --------------------------------------------------------------------------- hbbr admin + danh sách chặn

_blocked: dict[str, dict] = {}


def _blocked_path() -> str:
    return os.path.join(CFG["state_dir"], "blocked.json")


def load_blocked() -> None:
    try:
        with open(_blocked_path(), encoding="utf-8") as f:
            _blocked.update(json.load(f))
    except FileNotFoundError:
        pass
    except (OSError, ValueError) as e:
        log("không đọc được blocked.json:", e)


def save_blocked() -> None:
    os.makedirs(CFG["state_dir"], exist_ok=True)
    tmp = _blocked_path() + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(_blocked, f, ensure_ascii=False, indent=2)
    os.replace(tmp, _blocked_path())


def hbbr_cmd(cmd: str, timeout: float = 3.0) -> str:
    host, port = CFG["hbbr_admin"].rsplit(":", 1)
    with socket.create_connection((host, int(port)), timeout=timeout) as s:
        s.settimeout(timeout)
        s.sendall(cmd.encode() + b"\n")
        chunks = []
        try:
            while True:
                b = s.recv(4096)
                if not b:
                    break
                chunks.append(b)
        except socket.timeout:
            pass
    return b"".join(chunks).decode("utf-8", "replace")


def hbbr_apply(ip: str, add: bool) -> str:
    """Thêm/gỡ IP ở cả blacklist (ba/br) và blocklist (Ba/Br) của hbbr. Trả lỗi hoặc ''."""
    try:
        for c in (("ba", "Ba") if add else ("br", "Br")):
            hbbr_cmd(f"{c} {ip}")
    except OSError as e:
        return f"không gọi được hbbr admin ({CFG['hbbr_admin']}): {e}"
    return ""


def reconcile_blocks() -> None:
    """hbbr khởi động lại có thể mất danh sách -> nạp lại từ blocked.json nếu thiếu."""
    with _lock:
        ips = list(_blocked)
    if not ips:
        return
    try:
        cur = hbbr_cmd("B") + "\n" + hbbr_cmd("b")
    except OSError:
        return
    for ip in ips:
        if ip not in cur:
            hbbr_apply(ip, True)


# --------------------------------------------------------------------------- hành động

def valid_ip(s: object) -> str | None:
    if not isinstance(s, str):
        return None
    try:
        a = ipaddress.ip_address(s.strip())
    except ValueError:
        return None
    if a.is_loopback or a.is_unspecified or a.is_multicast:
        return None
    if getattr(a, "ipv4_mapped", None):
        a = a.ipv4_mapped
    return str(a)


def kick(ip: str, port: int | None) -> dict:
    def count() -> int:
        conns, _ = scan_connections()
        return sum(1 for c in (conns or []) if c[0] == ip and (port is None or c[1] == port))

    before, errs = count(), []
    for rp in CFG["relay_ports"]:
        args = [CFG["ss"], "-K", "-t", "-n", "state", "established", "dst", ip, "sport", "=", f":{rp}"]
        if port is not None:
            args += ["dport", "=", f":{port}"]
        try:
            r = subprocess.run(args, capture_output=True, text=True, timeout=5)
            if r.returncode != 0 and r.stderr.strip():
                errs.append(r.stderr.strip()[:200])
        except (OSError, subprocess.TimeoutExpired) as e:
            errs.append(str(e))
    time.sleep(0.4)
    after = count()
    refresh_connections()
    return {"found": before, "closed": max(before - after, 0), "errors": sorted(set(errs))}


def block(ip: str, reason: str) -> dict:
    with _lock:
        _blocked[ip] = {"at": time.time(), "reason": reason[:200]}
        try:
            save_blocked()
        except OSError as e:
            return {"saved": False, "error": f"không lưu được danh sách chặn: {e}"}
    err = hbbr_apply(ip, True)
    return {"saved": True, "applied": not err, "error": err}


def unblock(ip: str) -> dict:
    with _lock:
        existed = _blocked.pop(ip, None) is not None
        try:
            save_blocked()
        except OSError as e:
            return {"removed": existed, "applied": False, "error": f"không lưu được danh sách chặn: {e}"}
    err = hbbr_apply(ip, False)
    return {"removed": existed, "applied": not err, "error": err}


# --------------------------------------------------------------------------- dữ liệu trả về

def get_sessions() -> dict:
    with _lock:
        stale = time.time() - _scan_state["ts"] > CFG["poll"] * 3
    if stale:
        refresh_connections()
    devices, _, _ = read_devices()
    by_ip: dict[str, list[str]] = {}
    for d in devices or []:
        if d["ip"]:
            by_ip.setdefault(d["ip"], []).append(d["id"])
    with _lock:
        active = [{"ip": k[0], "port": k[1], "relay_port": k[2], "kind": _kind(k[2]), "since": v,
                   "device_ids": by_ip.get(k[0], [])} for k, v in sorted(_first_seen.items(), key=lambda kv: kv[1])]
        recent = [dict(r, kind=_kind(r["relay_port"]), device_ids=by_ip.get(r["ip"], [])) for r in _recent]
        return {"now": time.time(), "ok": _scan_state["ok"], "error": _scan_state["error"],
                "active": active, "recent": recent}


_probe = {"ts": 0.0, "ok": False, "error": ""}


def get_status() -> dict:
    now = time.time()
    if now - _probe["ts"] > 15:
        try:
            hbbr_cmd("h")
            _probe.update(ts=now, ok=True, error="")
        except OSError as e:
            _probe.update(ts=now, ok=False, error=str(e))
    devices, derr, dpath = read_devices()
    with _lock:
        return {
            "version": VERSION, "now": now,
            "relay_ports": CFG["relay_ports"],
            "sources": {
                "connections": {"ok": _scan_state["ok"], "error": _scan_state["error"]},
                "devices": {"ok": devices is not None, "error": derr, "path": dpath, "count": len(devices or [])},
                "hbbr": {"ok": _probe["ok"], "error": _probe["error"]},
            },
            "blocked_count": len(_blocked),
        }


def get_blocked() -> dict:
    with _lock:
        items = [{"ip": ip, "at": v.get("at"), "reason": v.get("reason", "")} for ip, v in _blocked.items()]
    items.sort(key=lambda x: x["at"] or 0, reverse=True)
    return {"blocked": items}


# --------------------------------------------------------------------------- HTTP

_fails: dict[str, tuple[int, float]] = {}

# Đăng nhập chỉ bằng mật khẩu (giống trang quản lý proxy): POST /login {password} -> token phiên.
# Mật khẩu lưu dạng băm PBKDF2 trong password_file; phiên lưu băm sha256 của token, hết hạn trượt theo lần dùng.
PBKDF2_ITER = 600_000
MIN_PASSWORD = 10
SESSION_TTL = 7 * 86400
MAX_SESSIONS = 20
_sessions: dict[str, float] = {}  # sha256(token) -> hết hạn (epoch)
_sessions_saved = 0.0


def _b64(b: bytes) -> str:
    return base64.b64encode(b).decode()


def hash_password(pw: str) -> str:
    salt = os.urandom(16)
    h = hashlib.pbkdf2_hmac("sha256", pw.encode(), salt, PBKDF2_ITER)
    return f"pbkdf2_sha256${PBKDF2_ITER}${_b64(salt)}${_b64(h)}"


def _pw_file() -> str:
    """Mật khẩu đổi từ trang admin nằm ở state_dir (unit chỉ cho ghi ở đó) và thắng file cấu hình ở /etc.
    install.sh --set-password xoá file này để mật khẩu đặt bằng dòng lệnh có hiệu lực."""
    p = os.path.join(CFG["state_dir"], "password.hash")
    return p if os.path.isfile(p) else CFG["password_file"]


def verify_password(pw: str) -> bool:
    try:
        with open(_pw_file(), encoding="utf-8") as f:
            alg, it, salt, want = f.read().strip().split("$")
        if alg != "pbkdf2_sha256":
            return False
        got = hashlib.pbkdf2_hmac("sha256", pw.encode(), base64.b64decode(salt), int(it))
        return hmac.compare_digest(got, base64.b64decode(want))
    except (OSError, ValueError):
        return False


def _sessions_path() -> str:
    return os.path.join(CFG["state_dir"], "sessions.json")


def load_sessions() -> None:
    try:
        with open(_sessions_path(), encoding="utf-8") as f:
            data = json.load(f)
        now = time.time()
        _sessions.update({k: v for k, v in data.items() if isinstance(v, (int, float)) and v > now})
    except FileNotFoundError:
        pass
    except (OSError, ValueError, AttributeError) as e:
        log("không đọc được sessions.json:", e)


def save_sessions() -> None:  # gọi khi đang giữ _lock
    global _sessions_saved
    try:
        os.makedirs(CFG["state_dir"], exist_ok=True)
        tmp = _sessions_path() + ".tmp"
        fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(_sessions, f)
        os.replace(tmp, _sessions_path())
        _sessions_saved = time.time()
    except OSError as e:
        log("không lưu được sessions.json:", e)


def _skey(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def new_session() -> str:
    token = secrets.token_urlsafe(32)
    now = time.time()
    with _lock:
        for k in [k for k, v in _sessions.items() if v <= now]:
            del _sessions[k]
        while len(_sessions) >= MAX_SESSIONS:
            del _sessions[min(_sessions, key=_sessions.get)]
        _sessions[_skey(token)] = now + SESSION_TTL
        save_sessions()
    return token


def check_session(token: str) -> bool:
    now = time.time()
    with _lock:
        exp = _sessions.get(_skey(token))
        if exp is None or exp <= now:
            _sessions.pop(_skey(token), None)
            return False
        _sessions[_skey(token)] = now + SESSION_TTL  # trượt
        if now - _sessions_saved > 300:
            save_sessions()
    return True


def drop_session(token: str) -> None:
    with _lock:
        if _sessions.pop(_skey(token), None) is not None:
            save_sessions()


def set_password(new_pw: str, keep_token: str) -> int:
    """Ghi băm mật khẩu mới (atomic, mode 600) và huỷ mọi phiên khác phiên đang đổi. Trả về số phiên bị huỷ."""
    line = hash_password(new_pw)  # PBKDF2 tính ngoài khoá
    path = os.path.join(CFG["state_dir"], "password.hash")
    os.makedirs(CFG["state_dir"], exist_ok=True)
    tmp = path + ".tmp"
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        f.write(line + "\n")
    with _lock:
        os.replace(tmp, path)
        keep = _skey(keep_token)
        gone = [k for k in _sessions if k != keep]
        for k in gone:
            del _sessions[k]
        save_sessions()
    return len(gone)


class Handler(BaseHTTPRequestHandler):
    server_version = "ruster-admin"
    sys_version = ""
    protocol_version = "HTTP/1.1"

    # Log chỉ ghi IP + method + path + mã, KHÔNG BAO GIỜ ghi dòng request thô, header hay body
    # (request lỗi có thể chứa mật khẩu). Ghi đè cả 3 hàm log của http.server.
    def log_message(self, fmt, *args):
        pass

    def log_request(self, code="-", size="-"):
        log(self.client_ip(), getattr(self, "command", None) or "?", (getattr(self, "path", "") or "?").split("?")[0], code)

    def log_error(self, fmt, *args):
        log(self.client_ip(), "lỗi giao thức HTTP")

    def client_ip(self) -> str:
        peer = self.client_address[0]
        hdrs = getattr(self, "headers", None)
        if hdrs is not None and peer in ("127.0.0.1", "::1"):
            xff = hdrs.get("X-Forwarded-For", "")
            if xff:
                return _norm_ip(xff.split(",")[0].strip())
        return _norm_ip(peer)

    def _cors(self) -> dict:
        origin = (self.headers.get("Origin") or "").rstrip("/")
        h = {"Vary": "Origin"}
        if origin and origin in CFG["origins"]:
            h.update({"Access-Control-Allow-Origin": origin,
                      "Access-Control-Allow-Headers": "Authorization, Content-Type",
                      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
                      "Access-Control-Max-Age": "600"})
        return h

    def _send(self, code: int, obj: object) -> None:
        # 204/304 TUYỆT ĐỐI không có body và không có Content-Length: bên nhận (Caddy, http.client...) không đọc body của chúng,
        # 2 byte "{}" thừa sẽ nằm lại trong kết nối keep-alive và làm hỏng request kế tiếp ("malformed HTTP version").
        no_body = code in (204, 304)
        body = b"" if no_body else json.dumps(obj, ensure_ascii=False).encode()
        self.send_response(code)
        if not no_body:
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        for k, v in self._cors().items():
            self.send_header(k, v)
        self.end_headers()
        if body:
            self.wfile.write(body)

    def _route(self) -> str:
        path = self.path.split("?", 1)[0]
        if path.startswith("/ruster-api"):
            path = path[len("/ruster-api"):]
        return path.rstrip("/") or "/"

    def _bearer(self) -> str:
        auth = self.headers.get("Authorization", "")
        return auth[7:].strip() if auth.lower().startswith("bearer ") else ""

    def _authed(self) -> bool:
        given = self._bearer()
        if given and check_session(given):
            return True
        self._send(401, {"error": "Phiên đăng nhập đã hết."})
        return False

    def _locked(self, ip: str) -> bool:
        if _fails.get(ip, (0, 0.0))[1] > time.time():
            self._send(429, {"error": "Thử sai quá nhiều lần, đợi vài phút rồi thử lại."})
            return True
        return False

    def _wrong_password(self, ip: str, what: str) -> None:
        count = _fails.get(ip, (0, 0.0))[0] + 1
        _fails[ip] = (count, time.time() + FAIL_LOCK_SECONDS if count >= FAIL_LIMIT else 0.0)
        log(what, "từ", ip, f"({count})")
        time.sleep(1.0)  # chậm mỗi lần thử sai, kể cả khi kẻ tấn công đổi IP
        self._send(403, {"error": "Sai mật khẩu."})

    def _login(self) -> None:
        ip = self.client_ip()
        if self._locked(ip):
            return
        body = self._json_body()
        if body is None:
            return
        pw = body.get("password")
        if not isinstance(pw, str) or not pw or len(pw) > 200:
            return self._send(400, {"error": "Thiếu mật khẩu."})
        if verify_password(pw):
            _fails.pop(ip, None)
            log("đăng nhập từ", ip)
            return self._send(200, {"token": new_session(), "expires_in": SESSION_TTL})
        self._wrong_password(ip, "sai mật khẩu")

    def _change_password(self) -> None:
        origin = (self.headers.get("Origin") or "").rstrip("/")
        if origin not in CFG["origins"]:
            return self._send(403, {"error": "origin không được phép"})
        if not self._authed():
            return
        ip = self.client_ip()
        if self._locked(ip):  # chung bộ đếm với đăng nhập: có phiên trộm được cũng không dò được mật khẩu hiện tại
            return
        body = self._json_body()
        if body is None:
            return
        cur, new = body.get("current"), body.get("new")
        if not isinstance(cur, str) or not cur or len(cur) > 200 or not isinstance(new, str):
            return self._send(400, {"error": "Thiếu mật khẩu hiện tại hoặc mật khẩu mới."})
        if len(new) < MIN_PASSWORD or len(new) > 200:
            return self._send(400, {"error": f"Mật khẩu mới cần từ {MIN_PASSWORD} đến 200 ký tự."})
        if not verify_password(cur):
            return self._wrong_password(ip, "sai mật khẩu hiện tại khi đổi")
        if new == cur:
            return self._send(400, {"error": "Mật khẩu mới phải khác mật khẩu hiện tại."})
        try:
            dropped = set_password(new, self._bearer())
        except OSError as e:
            log("không ghi được mật khẩu mới:", e)
            return self._send(500, {"error": "Server không ghi được mật khẩu mới."})
        _fails.pop(ip, None)
        log("đổi mật khẩu từ", ip, f"(huỷ {dropped} phiên khác)")
        self._send(200, {"ok": True, "sessions_dropped": dropped})

    def _read_body(self) -> None:
        """Đọc hết body (<= MAX_BODY) trước khi trả lời. Body quá lớn/sai thì đóng kết nối thay vì để phần dư bị hiểu là request kế tiếp."""
        self._raw = b""
        try:
            n = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            n = -1
        if n < 0 or n > MAX_BODY:
            self._raw = None
            self.close_connection = True
        elif n:
            self._raw = self.rfile.read(n)

    def _json_body(self) -> dict | None:
        if self._raw is None:
            self._send(413, {"error": "body không hợp lệ"})
            return None
        try:
            obj = json.loads(self._raw or b"{}")
        except ValueError:
            self._send(400, {"error": "JSON không hợp lệ"})
            return None
        if not isinstance(obj, dict):
            self._send(400, {"error": "body phải là object"})
            return None
        return obj

    def do_OPTIONS(self):
        self._read_body()
        self._send(204 if self._cors().get("Access-Control-Allow-Origin") else 403, {})

    def do_GET(self):
        self._read_body()
        route = self._route()
        if route == "/health":
            return self._send(200, {"ok": True})
        if route not in ("/status", "/sessions", "/devices", "/blocked"):
            return self._send(404, {"error": "không có đường dẫn này"})
        if not self._authed():
            return
        if route == "/status":
            return self._send(200, get_status())
        if route == "/sessions":
            return self._send(200, get_sessions())
        if route == "/blocked":
            return self._send(200, get_blocked())
        devices, err, _ = read_devices()
        self._send(200, {"ok": devices is not None, "error": err, "devices": devices or []})

    def do_POST(self):
        self._read_body()
        route = self._route()
        if route == "/login":
            return self._login()
        if route == "/logout":
            tok = self._bearer()
            if tok:
                drop_session(tok)
            return self._send(200, {"ok": True})
        if route == "/password":
            return self._change_password()
        if route not in ("/kick", "/block", "/unblock"):
            return self._send(404, {"error": "không có đường dẫn này"})
        origin = (self.headers.get("Origin") or "").rstrip("/")
        if origin not in CFG["origins"]:  # chặn gọi chéo từ trang lạ, kể cả khi lộ phiên đăng nhập
            return self._send(403, {"error": "origin không được phép"})
        if not self._authed():
            return
        body = self._json_body()
        if body is None:
            return
        ip = valid_ip(body.get("ip"))
        if not ip:
            return self._send(400, {"error": "IP không hợp lệ"})
        if ip == self.client_ip() and route != "/unblock":
            return self._send(400, {"error": "Không thể ngắt/chặn chính IP bạn đang dùng để quản lý."})
        port = body.get("port")
        if port is not None and (not isinstance(port, int) or isinstance(port, bool) or not 1 <= port <= 65535):
            return self._send(400, {"error": "port không hợp lệ"})
        reason = str(body.get("reason") or "")
        log("hành động", route, ip, port, "bởi", self.client_ip())
        if route == "/kick":
            res = kick(ip, port)
            if body.get("block") is True:
                res["block"] = block(ip, reason or "ngắt + chặn từ trang admin")
            return self._send(200, res)
        if route == "/block":
            return self._send(200, block(ip, reason or "chặn từ trang admin"))
        return self._send(200, unblock(ip))


def poll_loop() -> None:
    n = 0
    while True:
        refresh_connections()
        n += 1
        if n % max(int(60 / CFG["poll"]), 1) == 0:
            reconcile_blocks()
        time.sleep(CFG["poll"])


def main() -> None:
    if "--hash-password" in sys.argv:  # install.sh dùng: đọc mật khẩu từ stdin, in dòng băm
        pw = sys.stdin.readline().rstrip("\r\n")
        if len(pw) < MIN_PASSWORD:
            sys.exit(f"Mật khẩu cần ít nhất {MIN_PASSWORD} ký tự.")
        print(hash_password(pw))
        return
    try:
        with open(_pw_file(), encoding="utf-8") as f:
            if not f.read().startswith("pbkdf2_sha256$"):
                raise ValueError("sai định dạng")
    except (OSError, ValueError) as e:
        sys.exit(f"Chưa có mật khẩu hợp lệ ở {_pw_file()} ({e}). Chạy: sudo ./install.sh --set-password")
    load_blocked()
    load_sessions()
    if "--diag" in sys.argv:
        conns, err = scan_connections()
        print("ss:", err or f"{len(conns)} kết nối relay")
        devs, derr, path = read_devices(0)
        print("db:", derr or f"{len(devs)} thiết bị ({path})")
        try:
            print("hbbr:", repr(hbbr_cmd("h")[:80]))
        except OSError as e:
            print("hbbr: LỖI", e)
        return
    reconcile_blocks()
    threading.Thread(target=poll_loop, daemon=True).start()
    srv = ThreadingHTTPServer((CFG["listen"], CFG["port"]), Handler)
    srv.daemon_threads = True
    log(f"ruster-admin {VERSION} nghe {CFG['listen']}:{CFG['port']}, origin={CFG['origins']}, relay={CFG['relay_ports']}")
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
