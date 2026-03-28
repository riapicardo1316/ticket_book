/**
 * Discovery Engine IPC Handler
 *
 * Handles all discovery_* IPC messages from container agents.
 * Dispatches to script subprocesses for environment scanning.
 * Follows the same pattern as google-workspace/host.ts.
 */
import { spawn } from 'child_process';
import fs from 'fs';
import path from 'path';
import pino from 'pino';
const logger = pino({
    level: process.env.LOG_LEVEL || 'info',
    transport: { target: 'pino-pretty', options: { colorize: true } },
});
async function runScript(script, args) {
    const scriptPath = path.join(process.cwd(), '.claude', 'skills', 'discovery-engine', 'scripts', `${script}.ts`);
    return new Promise((resolve) => {
        const proc = spawn('npx', ['tsx', scriptPath], {
            cwd: process.cwd(),
            env: { ...process.env, NANOCLAW_ROOT: process.cwd() },
            stdio: ['pipe', 'pipe', 'pipe'],
        });
        let stdout = '';
        proc.stdout.on('data', (data) => {
            stdout += data.toString();
        });
        proc.stdin.write(JSON.stringify(args));
        proc.stdin.end();
        const timer = setTimeout(() => {
            proc.kill('SIGTERM');
            resolve({ success: false, message: 'Script timed out (120s)' });
        }, 120000);
        proc.on('close', (code) => {
            clearTimeout(timer);
            if (code !== 0) {
                resolve({ success: false, message: `Script exited with code: ${code}` });
                return;
            }
            try {
                const lines = stdout.trim().split('\n');
                resolve(JSON.parse(lines[lines.length - 1]));
            }
            catch {
                resolve({
                    success: false,
                    message: `Failed to parse output: ${stdout.slice(0, 200)}`,
                });
            }
        });
        proc.on('error', (err) => {
            clearTimeout(timer);
            resolve({ success: false, message: `Failed to spawn: ${err.message}` });
        });
    });
}
function writeResult(dataDir, sourceGroup, requestId, result) {
    const resultsDir = path.join(dataDir, 'ipc', sourceGroup, 'discovery_results');
    fs.mkdirSync(resultsDir, { recursive: true });
    fs.writeFileSync(path.join(resultsDir, `${requestId}.json`), JSON.stringify(result));
}
/**
 * Handle Discovery Engine IPC messages.
 *
 * @returns true if message was handled, false if not a discovery_* message
 */
export async function handleDiscoveryIpc(data, sourceGroup, isMain, dataDir) {
    const type = data.type;
    if (!type?.startsWith('discovery_scan_')) {
        return false;
    }
    const requestId = data.requestId;
    if (!requestId) {
        logger.warn({ type }, 'Discovery request blocked: missing requestId');
        return true;
    }
    logger.info({ type, requestId, sourceGroup }, 'Processing Discovery Engine request');
    let result;
    switch (type) {
        case 'discovery_scan_sheets':
            result = await runScript('scan-sheets', {
                groupFolder: data.groupFolder || sourceGroup,
                ...(data.options || {}),
            });
            break;
        case 'discovery_scan_gmail':
            result = await runScript('scan-gmail', {
                groupFolder: data.groupFolder || sourceGroup,
                ...(data.options || {}),
            });
            break;
        case 'discovery_scan_calendar':
            result = await runScript('scan-calendar', {
                groupFolder: data.groupFolder || sourceGroup,
                ...(data.options || {}),
            });
            break;
        default:
            return false;
    }
    writeResult(dataDir, sourceGroup, requestId, result);
    if (result.success) {
        logger.info({ type, requestId }, 'Discovery Engine request completed');
    }
    else {
        logger.error({ type, requestId, message: result.message }, 'Discovery Engine request failed');
    }
    return true;
}
