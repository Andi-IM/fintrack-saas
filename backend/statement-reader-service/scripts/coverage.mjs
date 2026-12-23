#!/usr/bin/env node
/**
 * Run the backend test suite with Node's built-in V8 coverage and write an
 * lcov report whose SF paths are repository-root relative, so Codecov can
 * match them to backend/statement-reader-service/src/** without guessing.
 */
import { spawnSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const serviceRoot = join(dirname(fileURLToPath(import.meta.url)), '..')
const result = spawnSync(
  process.execPath,
  [
    '--import',
    'tsx',
    '--experimental-test-coverage',
    '--test-coverage-include=src/**',
    '--test-reporter=lcov',
    '--test',
    'tests/*.test.ts',
  ],
  { cwd: serviceRoot, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }
)

process.stderr.write(result.stderr ?? '')
if (result.status !== 0) {
  process.stdout.write(result.stdout ?? '')
  process.exit(result.status ?? 1)
}

const lcov = (result.stdout ?? '').replace(
  /^SF:/gm,
  'SF:backend/statement-reader-service/'
)
mkdirSync(join(serviceRoot, 'coverage'), { recursive: true })
writeFileSync(join(serviceRoot, 'coverage', 'lcov.info'), lcov)
console.log('coverage/lcov.info written')
