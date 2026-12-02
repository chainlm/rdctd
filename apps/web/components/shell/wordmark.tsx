import { cn } from '@/lib/utils'

/** The mark is a redaction bar; the name is "redacted" with its vowels gone. */
export function Wordmark({ className }: { className?: string }) {
  return (
    <span className={cn('inline-flex items-center gap-2 text-[1.0625rem] font-semibold tracking-[-0.03em]', className)}>
      <span aria-hidden className="bg-chatcn-fg h-2 w-5 rounded-[2px]" />
      rdctd
    </span>
  )
}
