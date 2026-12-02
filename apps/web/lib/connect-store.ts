// Lets any button ask for the wallet dialog (the one in the header) to open: a trade button pressed without a wallet
// should lead straight to connecting, not to a message telling the user to look for the Connect button.
const listeners = new Set<() => void>()
let open = false

export const connectDialog = {
  subscribe(l: () => void) {
    listeners.add(l)
    return () => listeners.delete(l)
  },
  get: () => open,
  set(v: boolean) {
    if (v === open) return
    open = v
    for (const l of listeners) l()
  },
}
