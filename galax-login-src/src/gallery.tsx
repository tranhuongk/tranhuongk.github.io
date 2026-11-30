// "Từng màn hình": one large screenshot per feature, with a switch between the two looks of the app.
import { BlurFade } from '@/components/ui/blur-fade'
import { Lightbox, Shot, SHOTS, StyleSwitch, useLightbox } from './shots'

export function Gallery() {
  const box = useLightbox()
  // The first picture already sits in the hero; the gallery starts with the second.
  const items = SHOTS.slice(1)
  return (
    <section id="anh" className="mx-auto max-w-6xl scroll-mt-14 px-4 py-24 sm:px-6">
      <div className="flex flex-col gap-6 sm:flex-row sm:items-end sm:justify-between">
        <BlurFade inView>
          <p className="text-sm font-semibold text-primary">Từng màn hình</p>
          <h2 className="mt-2 text-4xl font-bold tracking-tight text-balance sm:text-5xl">Nhìn tận mắt, rồi hãy cài.</h2>
          <p className="mt-4 max-w-2xl text-muted-foreground text-pretty">
            Ảnh chụp từ chính ứng dụng, dữ liệu mẫu. Bấm vào ảnh để xem cỡ lớn.
          </p>
        </BlurFade>
        <BlurFade inView delay={0.1}><StyleSwitch /></BlurFade>
      </div>
      <div className="mt-14 space-y-20 sm:space-y-28">
        {items.map((s, i) => (
          <BlurFade key={s.name} inView delay={0.05}>
            <figure>
              <figcaption className="mx-auto mb-6 max-w-2xl text-center">
                <div className="text-sm font-medium text-muted-foreground tabular-nums">{String(i + 2).padStart(2, '0')} / {String(SHOTS.length).padStart(2, '0')}</div>
                <h3 className="mt-1 text-2xl font-semibold tracking-tight text-balance sm:text-3xl">{s.title}</h3>
                <p className="mt-3 text-muted-foreground text-pretty">{s.text}</p>
              </figcaption>
              <div className="overflow-hidden rounded-[14px] shadow-2xl ring-1 ring-foreground/10 sm:rounded-[18px]">
                <Shot info={s} onOpen={() => box.show(s)} />
              </div>
            </figure>
          </BlurFade>
        ))}
      </div>
      <Lightbox info={box.open} onClose={box.close} />
    </section>
  )
}
