// Browser storage scoped to the chain the site runs on. A testnet and a mainnet build may share an origin, so a value
// that names on-chain things or an accepted network-specific text is kept under `<key>:<chainId>` and never leaks
// from one network into the other. Values that are only UI preferences (the theme) stay unscoped.
//
// Every function throws where storage is unavailable (server render, blocked storage): callers keep their try/catch.

import { BASE_CHAIN } from './config'

/** `<key>:<chainId>` for this build's chain. */
export const chainKey = (key: string) => `${key}:${BASE_CHAIN.id}`
export const getScoped = (key: string, store: Storage = localStorage) => store.getItem(chainKey(key))
export const setScoped = (key: string, value: string, store: Storage = localStorage) => store.setItem(chainKey(key), value)
export const removeScoped = (key: string, store: Storage = localStorage) => store.removeItem(chainKey(key))
