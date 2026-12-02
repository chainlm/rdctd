// `pnpm monitor`: the monitor alone, for a local look or a replay. The cursor is kept in memory (never in the
// service's database) and alerts are printed unless MONITOR_DRY_RUN=0. Examples:
//   MONITOR_FROM_BLOCK=deploy MONITOR_ONCE=1 pnpm --filter @rdctd/monitor monitor   # every owner event since the deploy
//   pnpm --filter @rdctd/monitor monitor                                              # follow the chain from now
import { log } from './log.ts'
import { describeMonitorConfig, errText, loadMonitorConfig } from './monitor/config.ts'
import { startMonitor } from './monitor/index.ts'
import { memoryStateStore } from './monitor/state.ts'

const env = { ...process.env, MONITOR_DRY_RUN: process.env.MONITOR_DRY_RUN ?? '1' }
const cfg = loadMonitorConfig(env)
log('monitor.config', describeMonitorConfig(cfg))
const m = startMonitor({ cfg, log, store: memoryStateStore() })
for (const sig of ['SIGTERM', 'SIGINT'] as const) process.on(sig, () => m.stop())
m.done
  .then(() => process.exit(0))
  .catch((e) => {
    log('fatal', { error: errText(e) })
    process.exit(1)
  })
