// 初版: Claude Code / Opus 5.5 / 2026-12-02 (#490)
// tauri-driver で Tauri 版を起動し、WebdriverIO のセッションを渡す（export-pdf.test.ts から切り出した）。

import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { access, mkdir, mkdtemp } from 'node:fs/promises'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { setTimeout } from 'node:timers/promises'
import { promisify } from 'node:util'

import { remote } from 'webdriverio'

export const exec = promisify(execFile)
const host = '127.0.0.1'
const port = 4444
const nativePort = 4445

type Browser = Awaited<ReturnType<typeof remote>>

/** 起動したアプリ */
export interface TauriRun {
  readonly browser: Browser
  /** 起動したアプリの実行ファイル */
  readonly application: string
  /** Edge WebDriver のプロセス ID（ダイアログの操作に使う） */
  readonly nativeProcessId: string
  /** 実行ごとの出力先（`target/tauri-e2e/tauri-*`） */
  readonly outputDir: string
}

const checkPort = async (localPort: number): Promise<void> => {
  const server = createServer()
  await new Promise<void>((resolve, reject) => {
    server.once('error', (cause) => {
      reject(new Error(`WebDriver 用ポート ${String(localPort)} を使用できません`, { cause }))
    })
    server.listen({ host, port: localPort, exclusive: true }, resolve)
  })
  await new Promise<void>((resolve, reject) => {
    server.close((error) => {
      if (error === undefined) resolve()
      else reject(error)
    })
  })
}

/** `profile` のビルド（`debug` か `release`）の Tauri 版を起動し、`run` が終わったら閉じる */
export const withTauri = async (
  profile: 'debug' | 'release',
  run: (session: TauriRun) => Promise<void>,
): Promise<void> => {
  const { stdout } = await exec('cargo', ['metadata', '--no-deps', '--format-version', '1'])
  const metadata: unknown = JSON.parse(stdout)
  assert.ok(typeof metadata === 'object' && metadata !== null && 'target_directory' in metadata)
  assert.ok(typeof metadata.target_directory === 'string')
  const application = join(metadata.target_directory, profile, 'tepst-tauri.exe')
  await access(application)
  await Promise.all([checkPort(port), checkPort(nativePort)])

  const results = join(import.meta.dirname, '../../target/tauri-e2e')
  await mkdir(results, { recursive: true })
  const outputDir = await mkdtemp(join(results, 'tauri-'))
  const driver = spawn('tauri-driver', ['--port', String(port), '--native-port', String(nativePort)], {
    stdio: 'inherit',
    windowsHide: true,
    env: { ...process.env, WEBVIEW2_USER_DATA_FOLDER: join(outputDir, 'webview') },
  })
  let driverError: Error | undefined
  driver.on('error', (error) => {
    driverError = error
  })

  try {
    if (driver.pid === undefined) {
      await new Promise<never>((_resolve, reject) => driver.once('error', reject))
    }
    const { stdout: nativeProcessId } = await exec(
      'pwsh',
      [
        '-NoProfile',
        '-NonInteractive',
        '-File',
        join(import.meta.dirname, 'driver-ports.ps1'),
        String(driver.pid),
        String(port),
        String(nativePort),
      ],
      { timeout: 20_000, windowsHide: true },
    )
    // tauri-driver 経由で Edge WebDriver が応答することを、セッションを開く前に確かめる。
    const statusUrl = `http://${host}:${String(port)}/status`
    let isReady = false
    for (let attempt = 0; attempt < 50; attempt += 1) {
      if (driverError !== undefined) {
        throw driverError
      }
      assert.equal(driver.exitCode, null, 'tauri-driver が起動中に終了しました')
      isReady = await fetch(statusUrl, { signal: AbortSignal.timeout(1000) }).then(
        (response) => response.ok,
        () => false,
      )
      if (isReady) break
      await setTimeout(100)
    }
    assert.ok(isReady, 'tauri-driver と Edge WebDriver の起動を確認できませんでした')
    const capabilities = { browserName: 'webview2', 'tauri:options': { application } }
    const browser = await remote({
      hostname: host,
      port,
      logLevel: 'warn',
      connectionRetryCount: 0,
      connectionRetryTimeout: 30_000,
      capabilities,
    })
    try {
      await run({ browser, application, nativeProcessId: nativeProcessId.trim(), outputDir })
    } catch (error) {
      await browser.deleteSession().catch((cleanupError: unknown) => {
        console.warn('WebDriver セッションの終了に失敗しました', cleanupError)
      })
      throw error
    }
    await browser.deleteSession()
  } finally {
    driver.kill()
  }
}
