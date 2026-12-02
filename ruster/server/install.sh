#!/usr/bin/env bash
# Cài ruster-admin lên server RustDesk (Linux + systemd). Chạy bằng root, trong thư mục chứa ruster_admin.py:
#   sudo ./install.sh                 # cài / cập nhật
#   sudo ./install.sh --rotate-token  # đổi token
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
  echo "Đã gỡ dịch vụ. Giữ lại $CONF_DIR và $STATE_DIR (token + danh sách chặn); xoá tay nếu không cần."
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

NEW_TOKEN=0
if [ ! -s "$CONF_DIR/token" ] || [ "${1:-}" = "--rotate-token" ]; then
  python3 -c 'import secrets; print(secrets.token_urlsafe(32))' > "$CONF_DIR/token"
  NEW_TOKEN=1
fi
chown root:$NAME "$CONF_DIR/token"; chmod 640 "$CONF_DIR/token"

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
runuser -u $NAME -- env $(grep -v '^#' "$CONF_DIR/env" | xargs) RUSTER_TOKEN_FILE="$CONF_DIR/token" RUSTER_STATE_DIR="$STATE_DIR" \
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
if [ $NEW_TOKEN = 1 ]; then
  echo
  echo "TOKEN (dán vào trang /ruster/admin, chỉ hiện lúc này; xem lại: sudo cat $CONF_DIR/token):"
  cat "$CONF_DIR/token"
fi
