// 初版: Claude Code / claude-opus-5-5 / 2026-10-31 (#28)
// tauri dev を TEPST_DEV_PORT のポートで起動する。devUrl は tauri.conf.json に固定で書くので、ここで上書きする（07 §2）

import { run } from '@tauri-apps/cli'

import { devPort, TAURI_DEFAULT_DEV_PORT } from './dev-port.ts'

const port = devPort(TAURI_DEFAULT_DEV_PORT)
await run(['dev', '--config', JSON.stringify({ build: { devUrl: `http://localhost:${String(port)}` } })], 'tauri')
