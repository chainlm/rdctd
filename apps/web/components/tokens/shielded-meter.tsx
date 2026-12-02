import { sharePct } from '@/lib/format'
import { cn } from '@/lib/utils'

/** How much of a token's circulating supply is held in private balances. */
export function ShieldedMeter({ shielded, circulating, className }: { shielded: string | bigint; circulating: bigint; className?: string }) {
  const pct = Math.min(100, sharePct(shielded, circulating))
  const text = pct === 0 ? '0%' : `${pct < 0.1 ? '<0.1' : pct.toFixed(1)}%`
  return (
    <span className={cn('inline-flex items-center gap-2', className)} title={`${text} of the circulating supply is held in private balances`}>
      <span aria-hidden className="bg-chatcn-fill relative h-1.5 w-14 overflow-hidden rounded-full">
        <span className="bg-chatcn-fg absolute inset-y-0 left-0 rounded-full" style={{ width: `${pct}%` }} />
      </span>
      <span className="rd-num text-chatcn-fg-muted chatcn-text-13">{text}</span>
    </span>
  )
}
