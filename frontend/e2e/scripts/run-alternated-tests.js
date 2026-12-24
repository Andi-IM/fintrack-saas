import { spawn, spawnSync, execSync } from 'child_process';
import crypto from 'crypto';
import net from 'net';
import fs from 'fs';
import path from 'path';

/**
 * Fake E2E runner.
 *
 * Contract (ADR-097): fakes only ever run on `next dev`. The production build
 * carries no fake flags, so this runner never calls `pnpm build`. The reset
 * secret is generated per run and stays in Node; it is never exposed to the
 * browser. Performance gates live in the separate production runner.
 */

const RESET_SECRET = crypto.randomBytes(32).toString('hex');

let serverProcess = null;
let originalEnvLocal = false;
let usingBackupEnv = false;

function restoreEnv() {
    if (usingBackupEnv) {
        const envLocalPath = path.resolve('..', '.env.local');
        const envBackupPath = path.resolve('..', '.env.local.backup');

        if (fs.existsSync(envLocalPath)) {
            try { fs.unlinkSync(envLocalPath); } catch(e) {}
        }

        if (originalEnvLocal && fs.existsSync(envBackupPath)) {
            try { fs.renameSync(envBackupPath, envLocalPath); } catch(e) {}
            console.log(`Restored original .env.local from backup`);
        } else if (fs.existsSync(envBackupPath)) {
            try { fs.unlinkSync(envBackupPath); } catch(e) {}
        }
    }
}

function cleanupAndExit(code = 0) {
    if (serverProcess) {
        console.log('Stopping Next.js development server...');
        if (process.platform === 'win32') {
            try { execSync(`taskkill /pid ${serverProcess.pid} /T /F`); } catch (err) {}
        } else {
            try { process.kill(-serverProcess.pid); } catch (err) {}
        }
        serverProcess = null;
    }
    restoreEnv();
    process.exit(code);
}

process.on('SIGINT', () => cleanupAndExit(1));
process.on('SIGTERM', () => cleanupAndExit(1));
process.on('uncaughtException', (err) => {
    console.error('Uncaught exception:', err);
    cleanupAndExit(1);
});

function killPort3000() {
    try {
        if (process.platform === 'win32') {
            const output = execSync('netstat -ano | findstr :3000').toString();
            const lines = output.split('\n');
            for (const line of lines) {
                const parts = line.trim().split(/\s+/);
                if (parts.length >= 5 && parts[1].includes(':3000') && parts[3] === 'LISTENING') {
                    const pid = parts[4];
                    if (pid && pid !== '0') {
                        console.log(`Killing zombie process ${pid} on port 3000...`);
                        execSync(`taskkill /pid ${pid} /T /F`);
                    }
                }
            }
        } else {
            try {
                execSync('lsof -i :3000 -t | xargs kill -9', { stdio: 'ignore' });
            } catch (err) {}
        }
    } catch (e) {
        // Ignore if no process found or kill fails
    }
}

function setupEnv() {
    const envFileName = process.env.ENV_FILE || '.env.test.local';
    const envSourcePath = path.resolve('..', envFileName);
    const envLocalPath = path.resolve('..', '.env.local');
    const envBackupPath = path.resolve('..', '.env.local.backup');

    if (!fs.existsSync(envSourcePath)) {
        throw new Error(`Env file not found: ${envSourcePath}`);
    }

    if (fs.existsSync(envLocalPath)) {
        fs.renameSync(envLocalPath, envBackupPath);
        originalEnvLocal = true;
        console.log(`Backed up existing .env.local to .env.local.backup`);
    }

    fs.copyFileSync(envSourcePath, envLocalPath);
    console.log(`Copied ${envFileName} to .env.local for native Next.js testing.`);
    usingBackupEnv = true;
}

function checkPort(port, host) {
    return new Promise((resolve) => {
        const socket = new net.Socket();
        const onError = () => {
            socket.destroy();
            resolve(false);
        };
        socket.setTimeout(1000);
        socket.on('error', onError);
        socket.on('timeout', onError);
        socket.connect(port, host, () => {
            socket.end();
            resolve(true);
        });
    });
}

async function waitPort(port, host, timeoutMs) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
        const isOpen = await checkPort(port, host);
        if (isOpen) return true;
        await new Promise((resolve) => setTimeout(resolve, 500));
    }
    throw new Error(`Timeout waiting for port ${port}`);
}

function runCommand(cmd, args, extraEnv = {}) {
    console.log(`\n======================================================`);
    console.log(`Executing: ${cmd} ${args.join(' ')}`);
    console.log(`======================================================\n`);

    const result = spawnSync(cmd, args, {
        shell: true,
        stdio: 'inherit',
        env: {
            ...process.env,
            ...extraEnv
        }
    });

    if (result.status !== 0) {
        throw new Error(`Command failed with exit code ${result.status}: ${cmd} ${args.join(' ')}`);
    }
}

const SPECS = [
    { name: 'E2E Auth Test', spec: './test/specs/auth.e2e.js' },
    { name: 'E2E Receipts Test', spec: './test/specs/receipts.e2e.js' },
    { name: 'E2E Cash Flow Test', spec: './test/specs/cash-flow.e2e.js' },
];

async function main() {
    killPort3000();

    try {
        for (const entry of SPECS) {
            if (!fs.existsSync(entry.spec)) {
                throw new Error(`Missing E2E spec: ${entry.spec}`);
            }
        }

        setupEnv();

        console.log('\nStarting Next.js development server with E2E fakes...');
        serverProcess = spawn('pnpm', ['--dir', '..', 'dev', '--hostname', '127.0.0.1', '--port', '3000'], {
            shell: true,
            detached: process.platform !== 'win32',
            stdio: 'inherit',
            env: {
                ...process.env,
                PORT: '3000',
                HOSTNAME: '127.0.0.1',
                // Fake mode is only valid for the dev server (ADR-097).
                FINTRACK_E2E: 'true',
                FINTRACK_E2E_RESET_SECRET: RESET_SECRET
            }
        });

        await waitPort(3000, '127.0.0.1', 60000);
        console.log('Next.js development server is active! Starting test sequence...');

        for (const entry of SPECS) {
            console.log(`\n[RUN] Starting: ${entry.name}`);
            runCommand('npx', ['wdio', 'run', 'wdio.conf.js', '--spec', entry.spec], {
                NO_START_SERVER: 'true',
                FINTRACK_E2E_RESET_SECRET: RESET_SECRET
            });
            console.log(`[PASS] Completed: ${entry.name}`);
        }

        console.log('\nAll E2E specs passed.');
    } catch (error) {
        console.error('\nE2E execution failed!');
        console.error(error.message);
        process.exitCode = 1;
    } finally {
        cleanupAndExit(process.exitCode || 0);
    }
}

main();
