// The monitor: owner-level on-chain events and liveness, alerting to ALERT_WEBHOOK_URL. Runs inside the always-on
// xbot process (src/main.ts) as its own loops, whatever XBOT_ENABLED says; `pnpm monitor` (src/monitor-cli.ts) runs it
// alone. Read-only: it never sends a transaction and never sees a key.
import { createConditions, createSink, type Logger, type Sink } from './alerts.ts'
import { createChainReader, type ChainReader } from './chain.ts'
import { runLiveness, settingsAlerts, type Probe } from './checks.ts'
import { errText, type MonitorConfig } from './config.ts'
import type { Alert } from './format.ts'
import { createScanner, type PollResult } from './scanner.ts'
import { memoryStateStore, type StateStore } from './state.ts'

export interface MonitorDeps {
  cfg: MonitorConfig
  log: Logger
  store?: StateStore
  chain?: ChainReader
  sink?: Sink
  /** The bot's own loop (src/main.ts); unset = not checked. */
  self?: () => Probe
  fetchImpl?: typeof fetch
}

export interface MonitorStatus {
  lastPollOk?: number
  scannedTo?: string
  head?: string
  failing: string[]
}

/** Starts the loops; `stop()` ends them after the current step. */
export function startMonitor(d: MonitorDeps): { status(): MonitorStatus; stop(): void; done: Promise<void> } {
  const { cfg, log } = d
  const chain =
    d.chain ??
    createChainReader({ rpcUrls: cfg.rpcUrls, chain: cfg.network.chain, deployment: cfg.deployment })
  const sink = d.sink ?? createSink({ url: cfg.webhookUrl, dryRun: cfg.dryRun, log, fetchImpl: d.fetchImpl })
  const conditions = createConditions({ network: cfg.network.network, remindMs: cfg.remindMs })
  const scanner = createScanner({
    chain,
    store: d.store ?? memoryStateStore(),
    sink,
    log,
    deployment: cfg.deployment,
    ctx: {
      network: cfg.network.network,
      explorerUrl: cfg.explorerUrl,
      weth: cfg.deployment.weth,
      expected: { ...cfg.expected, deployer: cfg.deployment.deployer },
    },
    confirmations: cfg.confirmations,
    maxBlockRange: cfg.maxBlockRange,
    maxRangesPerPoll: cfg.maxRangesPerPoll,
    fromBlock: cfg.fromBlock,
    watchDividends: cfg.watchDividends,
    maxAlertsPerHour: cfg.maxAlertsPerHour,
  })

  let stopping = false
  const wakers = new Set<() => void>()
  const sleep = (ms: number) =>
    new Promise<void>((resolve) => {
      const wake = () => {
        clearTimeout(t)
        wakers.delete(wake)
        resolve()
      }
      const t = setTimeout(wake, ms)
      wakers.add(wake)
    })
  const status: MonitorStatus = { failing: [] }

  async function deliver(alerts: Alert[]) {
    for (const a of alerts) if (!(await sink.send(a))) conditions.unsent(a.key)
  }

  async function chainLoop() {
    let last: PollResult | undefined
    while (!stopping) {
      try {
        last = await scanner.poll()
        status.lastPollOk = Date.now()
        status.scannedTo = last.scannedTo.toString()
        status.head = last.head.toString()
        await deliver(
          [conditions.update('rpc', true, { title: 'chain RPC failing', forMs: cfg.downForMs })].filter(
            (a): a is Alert => !!a,
          ),
        )
        if (cfg.once && !last.behind && !last.held) return
      } catch (e) {
        const detail = errText(e)
        log('monitor.poll_error', { error: detail })
        const a = conditions.update('rpc', false, {
          title: 'chain RPC failing (owner events are not being read)',
          detail: detail.slice(0, 200),
          forMs: cfg.downForMs,
        })
        if (a) await deliver([a])
        if (cfg.once) throw e
      }
      // catching up: go on at once; otherwise the regular interval
      if (!last?.behind || last.held) await sleep(cfg.pollMs)
    }
  }

  async function settingsCheck() {
    try {
      await deliver(settingsAlerts(await chain.snapshot(), cfg.expected, conditions))
    } catch (e) {
      log('monitor.settings_error', { error: errText(e) })
    }
  }

  async function healthLoop() {
    let lastSettings = 0
    let lastBeat = 0
    while (!stopping) {
      const now = Date.now()
      if (now - lastSettings >= cfg.stateMs) {
        lastSettings = now
        await settingsCheck()
      }
      try {
        await deliver(
          await runLiveness({
            checks: cfg.checks,
            lagUrl: cfg.lagUrl,
            maxLagS: cfg.maxLagS,
            downForMs: cfg.downForMs,
            lagForMs: cfg.lagForMs,
            conditions,
            self: d.self,
            fetchImpl: d.fetchImpl,
          }),
        )
      } catch (e) {
        log('monitor.health_error', { error: errText(e) })
      }
      status.failing = conditions.failing()
      if (cfg.heartbeatUrl && now - lastBeat >= cfg.heartbeatMs) {
        lastBeat = now
        await (d.fetchImpl ?? fetch)(cfg.heartbeatUrl, { signal: AbortSignal.timeout(10_000) })
          .then((r) => r.body?.cancel())
          .catch(() => log('monitor.heartbeat_failed', {}))
      }
      await sleep(cfg.healthMs)
    }
  }

  const done = cfg.once
    ? settingsCheck().then(chainLoop)
    : Promise.all([chainLoop(), healthLoop()]).then(() => {})
  return {
    status: () => ({ ...status, failing: conditions.failing() }),
    stop() {
      stopping = true
      for (const w of [...wakers]) w()
    },
    done,
  }
}
