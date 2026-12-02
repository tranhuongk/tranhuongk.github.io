# ruster-admin: API cho trang `/ruster/admin`

RustDesk Server OSS (hbbs/hbbr) không có API liệt kê session. Dịch vụ nhỏ này chạy trên cùng máy với server RustDesk và cung cấp dữ liệu cho trang `https://tranhuongk.github.io/ruster/admin/`.

| Nguồn | Dùng để | Cần |
|---|---|---|
| `ss` | session đang mở qua relay (cổng 21117, 21119) | CAP_NET_ADMIN (unit đã cấp) |
| `db_v2.sqlite3` | tên/ID thiết bị, IP gần nhất | quyền đọc file db (tuỳ chọn) |
| hbbr admin `127.0.0.1:21117` | chặn / bỏ chặn IP | hbbr nhận lệnh từ loopback |

Giới hạn: kết nối P2P trực tiếp không đi qua server nên không hiện. "Đã mở" tính từ lúc dịch vụ thấy kết nối lần đầu; lịch sử "Vừa kết thúc" mất khi dịch vụ khởi động lại. Danh sách IP đã chặn được lưu ở `/var/lib/ruster-admin/blocked.json` và tự nạp lại cho hbbr.

## Cài (trên server, cần root, Linux + systemd + Python 3.8+)

Chép thư mục này lên server (không cần clone cả repo):

```bash
scp -r ruster/server <user>@<server>:/tmp/ruster-server
ssh <user>@<server> 'cd /tmp/ruster-server && sudo ./install.sh'
```

Script in ra **token** (chỉ hiện lúc cài), kết quả chẩn đoán 3 nguồn, và 2 việc làm tay:

1. Thêm vào Caddy, **trước** dòng trả "ruster server ok", rồi reload:

   ```
   handle_path /ruster-api/* {
       reverse_proxy 127.0.0.1:21120
   }
   ```

2. Nếu db nằm ngoài tầm đọc của user `ruster-admin`, cấp quyền đọc hoặc đặt `RUSTER_DB` trong `/etc/ruster-admin/env`.

Rồi mở trang, nhập `https://<domain-server>/ruster-api` và token.

## Vận hành

```bash
sudo systemctl status ruster-admin
sudo journalctl -u ruster-admin -f
sudo ./install.sh --rotate-token   # đổi token (token cũ hết hiệu lực ngay)
sudo ./install.sh --uninstall
```

Cấu hình ở `/etc/ruster-admin/env`: `RUSTER_ORIGIN` (trang được phép gọi, mặc định `https://tranhuongk.github.io`), `RUSTER_RELAY_PORTS`, `RUSTER_HBBR_ADMIN`, `RUSTER_DB`.

## Bảo mật

- Trang trên GitHub Pages là công khai; mọi thao tác đều cần token (`Authorization: Bearer`), token không nằm trong repo.
- API chỉ nghe `127.0.0.1`, ra ngoài qua Caddy (HTTPS). Thao tác ghi (`/kick`, `/block`, `/unblock`) chỉ nhận từ `RUSTER_ORIGIN`.
- Sai token 5 lần thì khoá IP đó 5 phút. Không cho ngắt/chặn chính IP đang quản lý.
- Lộ token thì kẻ giữ token ngắt được session và chặn được IP của bạn: đổi bằng `--rotate-token`.
