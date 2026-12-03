#!/usr/bin/env bash
# Cài ruster-admin lên server RustDesk (Linux + systemd). Chạy bằng root, trong thư mục chứa ruster_admin.py:
#   sudo ./install.sh                 # cài / cập nhật
#   sudo ./install.sh --set-password  # đổi mật khẩu đăng nhập (mọi phiên cũ hết hiệu lực)
#   sudo ./install.sh --uninstall     # gỡ
# Script KHÔNG sửa Caddy, KHÔNG đổi quyền file của RustDesk; chỉ in hướng dẫn cho 2 việc đó.
set -euo pipefail

NAME=ruster-admin
APP_DIR=/opt/$NAME
CONF_DIR=/etc/$NAME
STATE_DIR=/var/lib/$NAME
UNIT=/etc/systemd/system/$NAME.service
SRC_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

[ "$(id -u)" = 0 ] || { echo "Cần chạy bằng root (sudo)." >&2; exit 1; }

if [ "${1:-}" = "--uninstall" ]; then
  systemctl disable --now $NAME 2>/dev/null || true
  rm -f "$UNIT"; systemctl daemon-reload
  rm -rf "$APP_DIR"
  echo "Đã gỡ dịch vụ. Giữ lại $CONF_DIR và $STATE_DIR (mật khẩu băm + danh sách chặn); xoá tay nếu không cần."
  exit 0
fi

command -v python3 >/dev/null || { echo "Thiếu python3." >&2; exit 1; }
command -v ss >/dev/null      || { echo "Thiếu lệnh ss (gói iproute2)." >&2; exit 1; }
command -v systemctl >/dev/null || { echo "Cần systemd." >&2; exit 1; }
python3 -c 'import sys; sys.exit(sys.version_info < (3, 8))' || { echo "Cần Python >= 3.8." >&2; exit 1; }
[ -f "$SRC_DIR/ruster_admin.py" ] || { echo "Không thấy ruster_admin.py cạnh install.sh." >&2; exit 1; }

id -u $NAME >/dev/null 2>&1 || useradd --system --no-create-home --shell /usr/sbin/nologin $NAME
install -d -o root -g root -m 755 "$APP_DIR"
install -d -o root -g $NAME -m 750 "$CONF_DIR"
install -d -o $NAME -g $NAME -m 750 "$STATE_DIR"
install -o root -g root -m 755 "$SRC_DIR/ruster_admin.py" "$APP_DIR/ruster_admin.py"

# Mật khẩu đăng nhập trang admin: lưu dạng băm, không bao giờ lưu bản rõ.
PW_FILE="$CONF_DIR/password.hash"
NEW_PW=""
if [ ! -s "$PW_FILE" ] || [ "${1:-}" = "--set-password" ]; then
  if [ -t 0 ]; then
    while :; do
      read -rsp "Đặt mật khẩu đăng nhập trang admin (>= 10 ký tự): " P1; echo
      read -rsp "Nhập lại: " P2; echo
      [ "$P1" = "$P2" ] || { echo "Hai lần nhập không khớp." >&2; continue; }
      [ "${#P1}" -ge 10 ] || { echo "Cần ít nhất 10 ký tự." >&2; continue; }
      break
    done
  else  # không có terminal (vd ssh không -t): tự sinh mật khẩu và in 1 lần ở cuối
    P1=$(python3 -c 'import secrets; print(secrets.token_urlsafe(16))'); NEW_PW=$P1
  fi
  printf '%s\n' "$P1" | python3 "$APP_DIR/ruster_admin.py" --hash-password > "$PW_FILE.tmp"
  mv "$PW_FILE.tmp" "$PW_FILE"
  rm -f "$STATE_DIR/sessions.json"   # đổi mật khẩu thì mọi phiên cũ hết hiệu lực
  rm -f "$STATE_DIR/password.hash"   # mật khẩu đổi từ trang admin nằm ở đây và thắng file /etc: xoá để mật khẩu vừa đặt có hiệu lực
fi
chown root:$NAME "$PW_FILE"; chmod 640 "$PW_FILE"

# Biến môi trường: chỉ tạo lần đầu, không ghi đè cấu hình bạn đã sửa.
if [ ! -f "$CONF_DIR/env" ]; then
  cat > "$CONF_DIR/env" <<'EOF'
RUSTER_ORIGIN=https://tranhuongk.github.io
RUSTER_PORT=21120
RUSTER_RELAY_PORTS=21117,21119
RUSTER_HBBR_ADMIN=127.0.0.1:21117
# RUSTER_DB=/duong/dan/toi/db_v2.sqlite3
EOF
  chown root:$NAME "$CONF_DIR/env"; chmod 640 "$CONF_DIR/env"
fi

cat > "$UNIT" <<EOF
[Unit]
Description=Ruster admin API (RustDesk session manager)
After=network.target

[Service]
User=$NAME
Group=$NAME
EnvironmentFile=$CONF_DIR/env
ExecStart=/usr/bin/env python3 $APP_DIR/ruster_admin.py
Restart=on-failure
RestartSec=3
# ss -K (ngắt kết nối) cần CAP_NET_ADMIN; ngoài ra khoá chặt
AmbientCapabilities=CAP_NET_ADMIN
CapabilityBoundingSet=CAP_NET_ADMIN
NoNewPrivileges=yes
ProtectSystem=strict
ProtectHome=read-only
PrivateTmp=yes
PrivateDevices=yes
ReadWritePaths=$STATE_DIR
RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX AF_NETLINK

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable $NAME >/dev/null 2>&1
systemctl restart $NAME
sleep 1
systemctl is-active --quiet $NAME || { echo "Dịch vụ không chạy. Xem: journalctl -u $NAME -n 30" >&2; exit 1; }

echo
echo "== Chẩn đoán 3 nguồn dữ liệu =="
runuser -u $NAME -- env $(grep -v '^#' "$CONF_DIR/env" | xargs) RUSTER_PASSWORD_FILE="$PW_FILE" RUSTER_STATE_DIR="$STATE_DIR" \
  python3 "$APP_DIR/ruster_admin.py" --diag || true

DB_HINT=$(ls /var/lib/rustdesk-server/db_v2.sqlite3 /opt/rustdesk/db_v2.sqlite3 /opt/rustdesk-server/db_v2.sqlite3 /root/db_v2.sqlite3 /data/db_v2.sqlite3 2>/dev/null | head -1 || true)
cat <<EOF

== Việc còn lại (làm tay) ==
1) Caddy: thêm khối này VÀO TRƯỚC dòng trả "ruster server ok" trong site domain của server RustDesk, rồi reload Caddy:

    handle_path /ruster-api/* {
        reverse_proxy 127.0.0.1:21120
    }

2) Nếu phần 'db:' ở trên báo lỗi (db nằm trong thư mục root/docker), cho phép dịch vụ ĐỌC file db:
    ${DB_HINT:+setfacl -m u:$NAME:r $DB_HINT   # và setfacl -m u:$NAME:x lên từng thư mục cha nếu cần}
    hoặc đặt RUSTER_DB trong $CONF_DIR/env rồi: systemctl restart $NAME
   Không làm bước này thì trang vẫn chạy, chỉ thiếu cột "thiết bị".

3) Nếu phần 'hbbr:' báo LỖI: hbbr chỉ nhận lệnh từ loopback. Nếu hbbr chạy trong Docker bridge thì chặn IP sẽ không áp dụng được
   (ngắt kết nối vẫn dùng được).

Kiểm tra: curl -s https://<domain-server>/ruster-api/health   -> {"ok": true}
EOF
if [ -n "$NEW_PW" ]; then
  echo
  echo "MẬT KHẨU đăng nhập trang admin (tự sinh, chỉ hiện lúc này; đổi bằng: sudo ./install.sh --set-password):"
  echo "$NEW_PW"
else
  echo
  echo "Mật khẩu đã đặt. Quên thì đổi: sudo ./install.sh --set-password"
fi
