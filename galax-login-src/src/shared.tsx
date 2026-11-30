// Pieces every section uses.
import { useEffect, useSyncExternalStore, type ReactNode, useState } from 'react'
import { ArrowDownToLineIcon } from 'lucide-react'
import { ShimmerButton } from '@/components/ui/shimmer-button'
import { cn } from '@/lib/utils'

export const ICON = `${import.meta.env.BASE_URL}icon.png`
export const BRAND = ['#6366f1', '#0ea5e9', '#10b981', '#8b5cf6']

/** The page follows the system theme (main.tsx toggles .dark); canvas effects need the colour too. */
export function useDark(): boolean {
  const [dark, setDark] = useState(() => document.documentElement.classList.contains('dark'))
  useEffect(() => {
    const o = new MutationObserver(() => setDark(document.documentElement.classList.contains('dark')))
    o.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] })
    return () => o.disconnect()
  }, [])
  return dark
}

/** md and up: the pinned (sticky) scroll scenes; phones get the same content stacked. */
export function useWide(): boolean {
  const q = '(min-width: 768px)'
  const [wide, setWide] = useState(() => window.matchMedia(q).matches)
  useEffect(() => {
    const m = window.matchMedia(q)
    const on = () => setWide(m.matches)
    m.addEventListener('change', on)
    return () => m.removeEventListener('change', on)
  }, [])
  return wide
}

/** The main download action: a shimmering pill (a real link would nest a button, so it navigates). */
export function DownloadButton({ href, children, className }: { href: string; children: ReactNode; className?: string }) {
  return (
    <ShimmerButton onClick={() => { window.location.href = href }} aria-label={`${children} (tải file cài)`}
      background="linear-gradient(135deg, oklch(0.47 0.2 275), oklch(0.5 0.17 250))" shimmerColor="#a5f3fc" shimmerDuration="2.6s"
      className={cn('h-12 gap-2 px-7 text-base font-semibold shadow-lg shadow-primary/30', className)}>
      <ArrowDownToLineIcon className="size-5" /> {children}
    </ShimmerButton>
  )
}

/**
 * Which set of screenshots to show: the SwiftUI app (Liquid Glass) for visitors on macOS, iPhone, iPad and iPod,
 * the minimal style of the Windows app for everyone else (Windows, Linux, Android, ChromeOS, unknown).
 * A visitor can switch by hand; the choice is remembered (localStorage may be blocked, so it is optional).
 */
export type ShotStyle = 'mac' | 'win'
const STYLE_KEY = 'galax-shot-style'

export function detectShotStyle(): ShotStyle {
  if (typeof navigator === 'undefined') return 'win'
  const uaData = (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData
  const platform = uaData?.platform || navigator.platform || ''
  const ua = navigator.userAgent || ''
  if (/iPhone|iPad|iPod/.test(ua) || /^(iPhone|iPad|iPod)/.test(platform)) return 'mac'
  // iPadOS 13+ reports itself as a Mac, which lands on the same set anyway.
  if (/mac/i.test(platform) || /Macintosh|Mac OS X/.test(ua)) return 'mac'
  return 'win'
}

let styleChoice: ShotStyle | null = null
const styleListeners = new Set<() => void>()
function readStyle(): ShotStyle {
  if (styleChoice) return styleChoice
  let saved: string | null = null
  try { saved = localStorage.getItem(STYLE_KEY) } catch { /* private window */ }
  styleChoice = saved === 'mac' || saved === 'win' ? saved : detectShotStyle()
  return styleChoice
}

export function usePlatformStyle(): [ShotStyle, (s: ShotStyle) => void] {
  const style = useSyncExternalStore(
    (cb) => { styleListeners.add(cb); return () => styleListeners.delete(cb) },
    readStyle,
    () => 'win' as ShotStyle,
  )
  const set = (s: ShotStyle) => {
    styleChoice = s
    try { localStorage.setItem(STYLE_KEY, s) } catch { /* ignore */ }
    styleListeners.forEach((l) => l())
  }
  return [style, set]
}
