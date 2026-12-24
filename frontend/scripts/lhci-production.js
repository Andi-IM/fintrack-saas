'use strict'

/**
 * Production Lighthouse CI runner for issue #92 findings 11/17/20.
 *
 * Builds and serves the normal production bundle (`next build` + `next start`)
 * with no fake flags, then runs the locked LHCI CLI (frontend/e2e workspace)
 * against the authenticated fixture routes defined in .lighthouserc*.json.
 *
 * Required environment:
 *   LHCI_EMAIL, LHCI_PASSWORD        Supabase fixture member credentials (CI secrets)
 *   NEXT_PUBLIC_SUPABASE_URL         real disposable Supabase project URL
 *   NEXT_PUBLIC_SUPABASE_ANON_KEY    its anon key
 * Public Supabase values may also come from frontend/.env.local.
 */
const { spawn } = require('child_process')
const fs = require('fs')
const net = require('net')
const path = require('path')

const FRONTEND_DIR = path.resolve(__dirname, '..')
const E2E_DIR = path.join(FRONTEND_DIR, 'e2e')
const APP_ORIGIN = 'http://127.0.0.1:3000'
const PORT = 3000
const LHCI_CONFIGS = ['.lighthouserc.json', '.lighthouserc.mobile.json']
const FAKE_FLAGS = ['FINTRACK_E2E', 'BYPASS_AUTH', 'NEXT_PUBLIC_IS_TESTING']

let serverProcess = null

function parseEnvFile(contents) {
  const values = {}
  for (const rawLine of contents.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    const match = line.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=(.*)$/)
    if (!match) continue
    let value = match[2].trim()
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1)
    }
    values[match[1]] = value
  }
  return values
}

function loadMissingPublicEnv() {
  const sources = ['.env.local', '.env.production.local'].map((name) => path.join(FRONTEND_DIR, name))
  for (const key of ['NEXT_PUBLIC_SUPABASE_URL', 'NEXT_PUBLIC_SUPABASE_ANON_KEY']) {
    if (process.env[key]) continue
    for (const file of sources) {
      if (!fs.existsSync(file)) continue
      const value = parseEnvFile(fs.readFileSync(file, 'utf8'))[key]
      if (value) {
        process.env[key] = value
        break
      }
    }
  }
}

function isPortOpen(port) {
  return new Promise((resolve) => {
    const socket = net.connect({ port, host: '127.0.0.1' })
    const finish = (isOpen) => {
      socket.destroy()
      resolve(isOpen)
    }
    socket.setTimeout(1000)
    socket.once('connect', () => finish(true))
    socket.once('timeout', () => finish(false))
    socket.once('error', () => finish(false))
  })
}

function runNode(scriptPath, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [scriptPath, ...args], {
      cwd: options.cwd ?? FRONTEND_DIR,
      stdio: 'inherit',
      env: options.env ?? process.env,
    })
    child.once('error', reject)
    child.once('exit', (code, signal) => {
      if (code === 0) resolve()
      else reject(new Error(`${path.basename(scriptPath)} ${args.join(' ')} exited with ${code ?? signal}`))
    })
  })
}

function startServer(nextBin) {
  return spawn(
    process.execPath,
    [nextBin, 'start', '--hostname', '127.0.0.1', '--port', String(PORT)],
    {
      cwd: FRONTEND_DIR,
      stdio: 'inherit',
      env: { ...process.env, NODE_ENV: 'production', PORT: String(PORT), HOSTNAME: '127.0.0.1' },
    }
  )
}

async function waitForServer(child, origin, timeoutMs = 60000) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    if (child.exitCode !== null) {
      throw new Error(`next start exited early with code ${child.exitCode}`)
    }
    try {
      const response = await fetch(`${origin}/login`, { redirect: 'manual' })
      if (response.status < 500) return
    } catch {
      // server not listening yet
    }
    await new Promise((resolve) => setTimeout(resolve, 500))
  }
  throw new Error(`Timed out waiting for ${origin}`)
}

function stopServer(child) {
  if (!child || child.exitCode !== null) return Promise.resolve()
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL')
      } catch {
        // already gone
      }
      resolve()
    }, 5000)
    child.once('exit', () => {
      clearTimeout(timer)
      resolve()
    })
    try {
      child.kill('SIGTERM')
    } catch {
      clearTimeout(timer)
      resolve()
    }
  })
}

async function main() {
  for (const flag of FAKE_FLAGS) {
    if (process.env[flag] === 'true') {
      throw new Error(`Refusing to run production Lighthouse with fake flag ${flag}=true`)
    }
  }
  if (!process.env.LHCI_EMAIL || !process.env.LHCI_PASSWORD) {
    throw new Error('LHCI_EMAIL and LHCI_PASSWORD environment variables are required')
  }

  loadMissingPublicEnv()
  if (!process.env.NEXT_PUBLIC_SUPABASE_URL || !process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY) {
    throw new Error(
      'NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY are required (env or frontend/.env.local)'
    )
  }
  if (await isPortOpen(PORT)) {
    throw new Error(`Port ${PORT} is already in use; stop other servers before running the production perf runner`)
  }

  const nextBin = require.resolve('next/dist/bin/next', { paths: [FRONTEND_DIR] })
  const lhciCli = require.resolve('@lhci/cli/src/cli.js', { paths: [E2E_DIR] })
  const artifactsDir = path.join(E2E_DIR, '.lighthouseci', 'artifacts')
  fs.rmSync(artifactsDir, { recursive: true, force: true })

  console.log('[lhci-production] Building production bundle...')
  await runNode(nextBin, ['build'], { env: { ...process.env, NODE_ENV: 'production' } })

  console.log('[lhci-production] Starting production server...')
  serverProcess = startServer(nextBin)
  try {
    await waitForServer(serverProcess, APP_ORIGIN)
    for (const config of LHCI_CONFIGS) {
      const configPath = path.join(FRONTEND_DIR, config)
      if (!fs.existsSync(configPath)) throw new Error(`Missing LHCI config: ${configPath}`)
      console.log(`[lhci-production] Running ${config}...`)
      await runNode(lhciCli, ['autorun', '--config', configPath], { cwd: E2E_DIR })
    }
    console.log('[lhci-production] All Lighthouse budgets passed.')
  } finally {
    await stopServer(serverProcess)
    serverProcess = null
  }
}

main().catch((error) => {
  console.error(`[lhci-production] ${error instanceof Error ? error.message : String(error)}`)
  process.exitCode = 1
})
