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

Script hỏi **mật khẩu đăng nhập** trang admin (≥ 10 ký tự, lưu dạng băm; chạy qua ssh không có terminal thì tự sinh và in một lần), in kết quả chẩn đoán 3 nguồn, và 2 việc làm tay:

1. Thêm vào Caddy, **trước** dòng trả "ruster server ok", rồi reload:

   ```
   handle_path /ruster-api/* {
       reverse_proxy 127.0.0.1:21120
   }
   ```

2. Nếu db nằm ngoài tầm đọc của user `ruster-admin`, cấp quyền đọc hoặc đặt `RUSTER_DB` trong `/etc/ruster-admin/env`.

Rồi mở trang `/ruster/admin/` và nhập mật khẩu (giống trang quản lý proxy: chỉ một ô mật khẩu, địa chỉ API đã gắn sẵn trong trang). Muốn dùng chung mật khẩu với trang proxy thì nhập cùng mật khẩu lúc cài.

## Vận hành

```bash
sudo systemctl status ruster-admin
sudo journalctl -u ruster-admin -f
sudo ./install.sh --set-password   # đổi mật khẩu từ dòng lệnh (mọi phiên đang đăng nhập hết hiệu lực)
sudo ./install.sh --uninstall
```

Đổi mật khẩu ngay trên trang (tab **Mật khẩu**, `POST /password {current, new}`): cần mật khẩu hiện tại, mới ≥ 10 ký tự, phiên khác bị đăng xuất, phiên đang đổi giữ nguyên. Băm mới lưu ở `/var/lib/ruster-admin/password.hash` (unit chỉ cho ghi ở đó) và thắng file ở `/etc`; `install.sh --set-password` xoá file này để mật khẩu đặt bằng dòng lệnh có hiệu lực. Sai mật khẩu hiện tại tính chung bộ đếm khoá với đăng nhập.

Cấu hình ở `/etc/ruster-admin/env`: `RUSTER_ORIGIN` (trang được phép gọi, mặc định `https://tranhuongk.github.io`), `RUSTER_RELAY_PORTS`, `RUSTER_HBBR_ADMIN`, `RUSTER_DB`.

## Bảo mật

- Trang trên GitHub Pages là công khai và không chứa bí mật; mọi thao tác cần đăng nhập. `POST /login {password}` trả token phiên (7 ngày không dùng thì hết hạn), trang lưu ở localStorage; 401 thì quay về màn đăng nhập.
- Mật khẩu chỉ lưu dạng băm PBKDF2-SHA256 (600.000 vòng) ở `/etc/ruster-admin/password.hash`; phiên lưu băm sha256 của token ở `/var/lib/ruster-admin/sessions.json`. Log không bao giờ ghi nội dung request.
- API chỉ nghe `127.0.0.1`, ra ngoài qua Caddy (HTTPS). Thao tác ghi (`/kick`, `/block`, `/unblock`) chỉ nhận từ `RUSTER_ORIGIN`.
- Sai mật khẩu mỗi lần bị chậm 1 giây; sai 5 lần thì khoá IP đó 5 phút. Không cho ngắt/chặn chính IP đang quản lý.
- Mật khẩu yếu hoặc lộ thì kẻ biết nó ngắt được session và chặn được IP của bạn: dùng mật khẩu dài, đổi bằng `--set-password`.
