// The monitor process. With DATABASE_URL the scan position survives a restart (rdctd_app.monitor_state); without it
// the position is kept in memory, for a local look or a replay:
//   MONITOR_FROM_BLOCK=deploy MONITOR_ONCE=1 MONITOR_DRY_RUN=1 pnpm --filter @rdctd/monitor start   # every owner event since the deploy
//   MONITOR_DRY_RUN=1 pnpm --filter @rdctd/monitor start                                             # follow the chain from now
import pg from 'pg'
import { log } from './log.ts'
import { describeMonitorConfig, errText, loadMonitorConfig } from './config.ts'
import { startMonitor } from './index.ts'
import { memoryStateStore, pgStateStore } from './state.ts'

const cfg = loadMonitorConfig(process.env)
log('monitor.config', describeMonitorConfig(cfg))
if (!cfg.enabled) {
  log('monitor.disabled')
  // stay up: a container that exits is restarted in a loop
  setInterval(() => {}, 1 << 30)
} else {
  const pool = cfg.databaseUrl ? new pg.Pool({ connectionString: cfg.databaseUrl, max: 2, application_name: 'rdctd_monitor' }) : undefined
  const store = pool ? pgStateStore(pool, cfg.network.chain.id) : memoryStateStore()
  const m = startMonitor({ cfg, log, store })
  for (const sig of ['SIGTERM', 'SIGINT'] as const) process.on(sig, () => m.stop())
  m.done
    .then(() => pool?.end())
    .then(() => process.exit(0))
    .catch((e) => {
      log('fatal', { error: errText(e) })
      process.exit(1)
    })
}
