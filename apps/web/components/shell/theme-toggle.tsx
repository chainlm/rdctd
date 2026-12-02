'use client'

import { useSyncExternalStore } from 'react'
import { Button } from '@/components/ui/chatcn/button'
import { Tooltip } from '@/components/ui/chatcn/tooltip'

// The theme is a class on <html>, set before first paint by the inline script in app/layout.tsx. This reads and
// flips it; the choice is remembered, and without one the system setting decides.
const listeners = new Set<() => void>()
const subscribe = (l: () => void) => {
  listeners.add(l)
  return () => listeners.delete(l)
}
const isDark = () => document.documentElement.classList.contains('dark')

function setTheme(dark: boolean) {
  document.documentElement.classList.toggle('dark', dark)
  try {
    localStorage.setItem('rdctd-theme', dark ? 'dark' : 'light')
  } catch {}
  for (const l of listeners) l()
}

/** Whether the dark theme is on (false on the server and until hydration). */
export const useIsDark = () => useSyncExternalStore(subscribe, isDark, () => false)

export function ThemeToggle() {
  const dark = useIsDark()
  return (
    <Tooltip content={dark ? 'Light theme' : 'Dark theme'}>
      <Button variant="ghost" size="icon-md" aria-label={dark ? 'Switch to the light theme' : 'Switch to the dark theme'} onClick={() => setTheme(!dark)}>
        <svg viewBox="0 0 16 16" aria-hidden fill="none" stroke="currentColor" strokeWidth="1.4">
          <circle cx="8" cy="8" r="5.25" />
          <path d="M8 2.75v10.5A5.25 5.25 0 0 0 8 2.75Z" fill="currentColor" stroke="none" />
        </svg>
      </Button>
    </Tooltip>
  )
}
