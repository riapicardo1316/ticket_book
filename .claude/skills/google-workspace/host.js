/**
 * Google Workspace IPC Handler
 *
 * Handles all gw_* IPC messages from container agents.
 * Dispatches to script subprocesses that use googleapis.
 * Follows the same pattern as x-integration/host.ts.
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
    const scriptPath = path.join(process.cwd(), '.claude', 'skills', 'google-workspace', 'scripts', `${script}.ts`);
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
    const resultsDir = path.join(dataDir, 'ipc', sourceGroup, 'gw_results');
    fs.mkdirSync(resultsDir, { recursive: true });
    fs.writeFileSync(path.join(resultsDir, `${requestId}.json`), JSON.stringify(result));
}
/**
 * Handle Google Workspace IPC messages.
 *
 * @returns true if message was handled, false if not a gw_* message
 */
export async function handleGoogleWorkspaceIpc(data, sourceGroup, isMain, dataDir) {
    const type = data.type;
    if (!type?.startsWith('gw_')) {
        return false;
    }
    const requestId = data.requestId;
    if (!requestId) {
        logger.warn({ type }, 'Google Workspace request blocked: missing requestId');
        return true;
    }
    logger.info({ type, requestId, sourceGroup }, 'Processing Google Workspace request');
    let result;
    switch (type) {
        case 'gw_drive_upload':
            if (!data.filePath || !data.driveFolderPath) {
                result = { success: false, message: 'Missing filePath or driveFolderPath' };
                break;
            }
            result = await runScript('drive-upload', {
                filePath: data.filePath,
                driveFolderPath: data.driveFolderPath,
                fileName: data.fileName,
            });
            break;
        case 'gw_drive_download':
            if (!data.fileId || !data.destPath) {
                result = { success: false, message: 'Missing fileId or destPath' };
                break;
            }
            result = await runScript('drive-download', {
                fileId: data.fileId,
                destPath: data.destPath,
            });
            break;
        case 'gw_drive_ensure_folder':
            if (!data.folderPath) {
                result = { success: false, message: 'Missing folderPath' };
                break;
            }
            result = await runScript('drive-ensure-folder', {
                folderPath: data.folderPath,
            });
            break;
        case 'gw_calendar_check':
            if (!data.startDate || !data.endDate) {
                result = { success: false, message: 'Missing startDate or endDate' };
                break;
            }
            result = await runScript('calendar-check', {
                startDate: data.startDate,
                endDate: data.endDate,
            });
            break;
        case 'gw_calendar_create':
            if (!data.title || !data.start || !data.end) {
                result = { success: false, message: 'Missing title, start, or end' };
                break;
            }
            result = await runScript('calendar-create', {
                title: data.title,
                start: data.start,
                end: data.end,
                attendees: data.attendees,
                description: data.description,
            });
            break;
        case 'gw_gmail_send_reply':
            if (!isMain) {
                logger.warn({ sourceGroup, type }, 'Gmail send blocked: not main group');
                result = { success: false, message: 'Only the main group can send Gmail replies' };
                break;
            }
            if (!data.threadId || !data.to || !data.subject || !data.body) {
                result = { success: false, message: 'Missing threadId, to, subject, or body' };
                break;
            }
            result = await runScript('gmail-send-reply', {
                threadId: data.threadId,
                to: data.to,
                subject: data.subject,
                body: data.body,
            });
            break;
        default:
            return false;
    }
    writeResult(dataDir, sourceGroup, requestId, result);
    if (result.success) {
        logger.info({ type, requestId }, 'Google Workspace request completed');
    }
    else {
        logger.error({ type, requestId, message: result.message }, 'Google Workspace request failed');
    }
    return true;
}
//# sourceMappingURL=host.js.map