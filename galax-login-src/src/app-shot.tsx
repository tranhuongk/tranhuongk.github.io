// The hero window: the first screenshot of the gallery, in the style of the visitor's system, light or dark with the page.
import { cn } from '@/lib/utils'
import { Shot, SHOTS } from './shots'

export function AppShot({ className }: { className?: string }) {
  return <Shot info={SHOTS[0]!} priority className={cn(className)} />
}
