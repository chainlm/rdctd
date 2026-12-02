'use client'

import { useState } from 'react'
import DecryptedText from '@/components/reactbits/DecryptedText'
import { cn } from '@/lib/utils'

/** A redaction bar: something is here and you may not read it. `ch` is its width in characters. Screen readers hear
 *  "redacted", never a run of block characters. */
export function Redacted({ ch = 8, className, label = 'redacted' }: { ch?: number; className?: string; label?: string }) {
  return <span role="img" aria-label={label} className={cn('rd-bar', className)} style={{ width: `${ch}ch` }} />
}

/**
 * A value only its owner can read. Covered until asked for (pointer over it, focus, or a tap); then it resolves out of
 * noise, the way a decrypted figure arrives. `value` undefined means it is not known yet (still decrypting, or not
 * the reader's to see): the bar stays.
 */
export function Reveal({ value, ch, className, hint = 'Hover or tap to read' }: { value: string | undefined; ch?: number; className?: string; hint?: string }) {
  const [open, setOpen] = useState(false)
  const width = ch ?? Math.max(4, value?.length ?? 8)
  if (value === undefined) return <Redacted ch={width} className={className} />
  return (
    <button
      type="button"
      title={open ? undefined : hint}
      aria-label={open ? value : `Redacted. ${hint}`}
      aria-pressed={open}
      onPointerEnter={(e) => e.pointerType === 'mouse' && setOpen(true)}
      onPointerLeave={(e) => e.pointerType === 'mouse' && setOpen(false)}
      onFocus={() => setOpen(true)}
      onBlur={() => setOpen(false)}
      onClick={() => setOpen((v) => !v)}
      className={cn('rd-num chatcn-focus inline-flex cursor-pointer items-baseline rounded-chatcn-xs text-left', className)}
    >
      {open ? (
        <DecryptedText text={value} animateOn="view" sequential speed={22} revealDirection="start" characters="0123456789#%&$" encryptedClassName="text-chatcn-fg-subtle" />
      ) : (
        <span aria-hidden className="rd-bar" style={{ width: `${width}ch` }} />
      )}
    </button>
  )
}
