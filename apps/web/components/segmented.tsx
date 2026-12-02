'use client'

import { Button, type ButtonProps } from '@/components/ui/chatcn/button'
import { cn } from '@/lib/utils'

/** A row of choices where one is on (chatcn buttons: the chosen one sits on a fill). */
export function Segmented<T extends string>({
  items,
  value,
  onChange,
  label,
  size = 'sm',
  className,
  grow,
}: {
  items: readonly { value: T; label: React.ReactNode; disabled?: boolean }[]
  value: T
  onChange: (v: T) => void
  label: string
  size?: ButtonProps['size']
  className?: string
  /** Each choice takes an equal share of the width. */
  grow?: boolean
}) {
  return (
    <div role="group" aria-label={label} className={cn('bg-chatcn-inset rounded-chatcn-md flex items-center gap-0.5 p-0.5', className)}>
      {items.map((it) => (
        <Button
          key={it.value}
          size={size}
          variant="ghost"
          disabled={it.disabled}
          aria-pressed={it.value === value}
          onClick={() => onChange(it.value)}
          className={cn(grow && 'flex-1', it.value === value && 'bg-chatcn-card text-chatcn-fg shadow-chatcn-xs hover:bg-chatcn-card')}
        >
          {it.label}
        </Button>
      ))}
    </div>
  )
}
