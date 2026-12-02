// Screenshots of the real apps with sample data (documentation IP ranges, made-up accounts): the
// SwiftUI Liquid Glass app for macOS / iOS visitors, the minimal style of the Windows app for the rest.
// Each is a 1360×860 window at 2x, saved as 2000px wide webp under public/shots/{mac,win}/{light,dark}/.
import { useEffect, useRef, useState } from 'react'
import { XIcon } from 'lucide-react'
import { cn } from '@/lib/utils'
import { useDark, usePlatformStyle, type ShotStyle } from './shared'

const BASE = import.meta.env.BASE_URL
export const SHOT_W = 2000
export const SHOT_H = 1265

export interface ShotInfo {
  name: string
  title: string
  text: string
  alt: string
}

/** The gallery, in reading order. `name` is the file name without extension. */
export const SHOTS: ShotInfo[] = [
  { name: 's01-grid', title: 'Lưới profile theo màu nhóm', text: 'Mỗi profile một thẻ: proxy, hệ điều hành, tag, ghi chú và nút mở. Màu nhóm tô lên thẻ để nhìn là biết profile thuộc việc nào.',
    alt: 'Lưới thẻ profile tô màu theo nhóm, mỗi thẻ có proxy, hệ điều hành, tag và nút Mở' },
  { name: 's02-grid-detail', title: 'Chi tiết một profile', text: 'Bấm một thẻ để xem nhóm, tag, proxy, định danh (hệ điều hành, màn hình, múi giờ, CPU, RAM) và sao chép cookie, ngay bên phải.',
    alt: 'Lưới profile với ngăn chi tiết bên phải: thông tin, proxy, định danh và cookie' },
  { name: 's03-editor-fp', title: 'Định danh riêng cho từng profile', text: 'Tự động khớp theo IP proxy, hoặc chỉnh tay: hệ điều hành, ngôn ngữ, múi giờ, màn hình, CPU, RAM. Kiểm tra proxy và chọn từ kho ngay trong hộp sửa.',
    alt: 'Hộp sửa profile: proxy, kiểm tra proxy, chọn từ kho và các trường định danh trình duyệt' },
  { name: 's04-editor-noise', title: 'Tinh chỉnh tới từng chi tiết', text: 'WebRTC, Geolocation, thiết bị media, quyền vị trí, DNS riêng, WebGL, User-Agent; tuỳ chọn nhiễu canvas, âm thanh, ClientRects và ẩn webdriver.',
    alt: 'Hộp sửa profile cuộn xuống: WebRTC, Geolocation, DNS riêng, WebGL và các công tắc nhiễu' },
  { name: 's05-proxies', title: 'Kho proxy, kiểm tra song song', text: 'Lưu proxy riêng khỏi profile, kiểm tra cả loạt để biết IP, quốc gia, thành phố và độ trễ; lọc sống hoặc lỗi, chia vòng cho nhiều profile.',
    alt: 'Bảng kho proxy: địa chỉ, loại, vị trí, độ trễ và số profile đang dùng, có proxy sống và lỗi' },
  { name: 's06-groups', title: 'Nhóm có màu riêng và tag', text: 'Đặt màu cho từng nhóm; thẻ profile, thanh bên và ô chọn đổi theo. Tag dùng chung cho profile và proxy, bấm ô màu để đổi.',
    alt: 'Trang Nhóm với ô màu từng nhóm và bảng Tag có màu và số profile' },
  { name: 's07-auto', title: 'Kịch bản tự động', text: 'Dựng kịch bản từng bước (mở URL, chờ, click, gõ chữ, cuộn) hoặc chạy lệnh của bạn, rồi chạy song song trên các profile đã chọn.',
    alt: 'Trang Tự động hoá: danh sách kịch bản, các bước, cài đặt và khung chạy trên profile đã chọn' },
  { name: 's13-bulk', title: 'Thao tác hàng loạt', text: 'Chọn nhiều thẻ để mở, đóng, đổi nhóm, gán proxy, thêm tag hay chuyển vào thùng rác trong một lần bấm.',
    alt: 'Lưới profile với ba thẻ được chọn và thanh công cụ thao tác hàng loạt' },
  { name: 's12-palette', title: 'Tìm mọi thứ bằng một phím tắt', text: 'Ô tìm mở nhanh bất kỳ profile, nhóm, trang hay lệnh; gõ vài chữ rồi Enter.',
    alt: 'Bảng tìm nhanh nổi lên trên lưới profile, liệt kê lệnh và các trang' },
  { name: 's09-ext', title: 'Tiện ích mở rộng', text: 'Thêm extension từ Chrome Web Store hoặc thư mục trên máy, rồi chọn áp cho mọi profile hay chỉ vài nhóm.',
    alt: 'Trang Tiện ích mở rộng: danh sách extension và ô chọn nhóm áp dụng' },
  { name: 's10-api', title: 'API và MCP sẵn trong app', text: 'REST API cục bộ cho script, mẫu Playwright chép được ngay, máy chủ MCP cho trợ lý AI và nhật ký các yêu cầu gần đây.',
    alt: 'Cài đặt API: trạng thái, cổng, địa chỉ, mẫu Python Playwright và các yêu cầu gần đây' },
  { name: 's11-backup', title: 'Sao lưu và khôi phục', text: 'Tự sao lưu theo giờ bạn chọn, giữ số bản gần nhất, khôi phục từ file .zip khi cần.',
    alt: 'Cài đặt sao lưu: tự sao lưu, giờ chạy, số bản giữ lại và danh sách bản sao lưu' },
]

export const STYLE_LABEL: Record<ShotStyle, { short: string; long: string }> = {
  mac: { short: 'Liquid Glass', long: 'macOS (SwiftUI, Liquid Glass)' },
  win: { short: 'Tối giản', long: 'Windows (giao diện Tối giản)' },
}

export function shotUrl(style: ShotStyle, dark: boolean, name: string): string {
  return `${BASE}shots/${style}/${dark ? 'dark' : 'light'}/${name}.webp`
}

/** One screenshot for the visitor's style and the page theme. `priority` is for the one above the fold. */
export function Shot({ info, className, priority, onOpen }: { info: ShotInfo; className?: string; priority?: boolean; onOpen?: () => void }) {
  const [style] = usePlatformStyle()
  const dark = useDark()
  const img = (
    <img src={shotUrl(style, dark, info.name)} width={SHOT_W} height={SHOT_H} alt={info.alt}
      loading={priority ? 'eager' : 'lazy'} fetchPriority={priority ? 'high' : 'auto'} decoding="async" draggable={false}
      className={cn('block h-auto w-full select-none', className)} />
  )
  if (!onOpen) return img
  return (
    <button type="button" onClick={onOpen} aria-label={`Phóng to: ${info.title}`} className="block w-full cursor-zoom-in focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary">
      {img}
    </button>
  )
}

/** The segmented "Liquid Glass | Tối giản" switch, with a line saying which app the pictures come from. */
export function StyleSwitch({ className }: { className?: string }) {
  const [style, setStyle] = usePlatformStyle()
  return (
    <div className={cn('flex flex-col items-start gap-2', className)}>
      <div role="group" aria-label="Giao diện ảnh chụp" className="inline-flex rounded-full bg-muted p-1 text-sm">
        {(['mac', 'win'] as const).map((s) => (
          <button key={s} type="button" aria-pressed={style === s} onClick={() => setStyle(s)}
            className={cn('rounded-full px-4 py-1.5 font-medium transition-colors',
              style === s ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground')}>
            {STYLE_LABEL[s].short}
          </button>
        ))}
      </div>
      <p className="text-xs text-muted-foreground">Đang xem giao diện {STYLE_LABEL[style].long}.</p>
    </div>
  )
}

/** Full-size view of one screenshot: a native dialog, so Esc and focus handling come for free. */
export function Lightbox({ info, onClose }: { info: ShotInfo | null; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null)
  const [style] = usePlatformStyle()
  const dark = useDark()
  useEffect(() => {
    const d = ref.current
    if (!d) return
    if (info && !d.open) d.showModal()
    if (!info && d.open) d.close()
  }, [info])
  return (
    <dialog ref={ref} onClose={onClose} onClick={(e) => { if (e.target === ref.current) onClose() }}
      className="m-auto max-h-[94svh] w-[min(1400px,96vw)] max-w-none overflow-visible bg-transparent p-0 backdrop:bg-black/70 backdrop:backdrop-blur-sm">
      {info && (
        <div className="relative">
          <button type="button" onClick={onClose} aria-label="Đóng"
            className="absolute -top-3 -right-3 z-10 grid size-9 place-items-center rounded-full bg-background text-foreground shadow-lg ring-1 ring-border hover:bg-muted max-sm:top-2 max-sm:right-2">
            <XIcon className="size-4" />
          </button>
          {/* On a phone the picture keeps a readable width and scrolls sideways. */}
          <div className="max-h-[94svh] overflow-auto rounded-2xl shadow-2xl ring-1 ring-white/10">
            <img src={shotUrl(style, dark, info.name)} width={SHOT_W} height={SHOT_H} alt={info.alt}
              className="block h-auto w-full max-w-none max-sm:w-[1100px]" />
          </div>
        </div>
      )}
    </dialog>
  )
}

/** Opens a lightbox from a list: the state every gallery needs. */
export function useLightbox() {
  const [open, setOpen] = useState<ShotInfo | null>(null)
  return { open, show: setOpen, close: () => setOpen(null) }
}
