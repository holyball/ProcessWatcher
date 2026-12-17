import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import type { BatchTerminateResult, PlatformId, RestartResult } from '../shared/types';

const execFileAsync = promisify(execFile);

export interface RestartRequest {
  pid: number;
  name: string;
  executablePath: string;
  command: string;
  isSystemProcess: boolean;
  force: boolean;
}

export interface ResolvedRestartTarget {
  kind: 'macAppBundle' | 'executable';
  launchPath: string;
  args: string[];
  displayTarget: string;
}

/**
 * Resolves how a process should be relaunched across macOS, Windows, and Linux.
 * Uses OS-level identity & privilege checks (`pid`, `isSystemProcess`) rather than hardcoded name lists.
 */
export function resolveRestartTarget(
  req: RestartRequest,
  platform: PlatformId,
  selfPid: number = process.pid
): { target?: ResolvedRestartTarget; error?: string } {
  if (
    req.pid <= 1 ||
    req.pid === selfPid ||
    (platform === 'win32' && req.pid === 4) ||
    req.isSystemProcess
  ) {
    return { error: '为保护系统稳定性，不支持重启关键系统进程或监控程序自身。' };
  }

  const rawPath = (req.executablePath || '').trim();
  const rawCmd = (req.command || '').trim();

  // macOS .app bundle: relaunch the outer .app cleanly via LaunchServices (`open -a`)
  if (platform === 'darwin') {
    const inspect = rawPath || rawCmd;
    const bundleMatch = /^(.+?\/([^/]+)\.app)\/Contents\//i.exec(inspect);
    if (bundleMatch) {
      const appBundlePath = bundleMatch[1];
      const appBundleName = bundleMatch[2];
      // Dev-mode Electron inside node_modules shouldn't be relaunched via `open Electron.app` without project args
      if (
        appBundleName.toLowerCase() === 'electron' &&
        /\/node_modules\/electron\//i.test(inspect)
      ) {
        if (!rawPath) {
          return { error: '无法解析开发态 Electron 可执行路径。' };
        }
        return {
          target: {
            kind: 'executable',
            launchPath: rawPath,
            args: extractTrailingArgs(rawCmd, rawPath),
            displayTarget: req.name
          }
        };
      }
      return {
        target: {
          kind: 'macAppBundle',
          launchPath: appBundlePath,
          args: [],
          displayTarget: `${appBundleName}.app`
        }
      };
    }
  }

  if (!rawPath) {
    return { error: '未获取到该进程的可执行文件路径，无法自动重启。' };
  }

  return {
    target: {
      kind: 'executable',
      launchPath: rawPath,
      args: extractTrailingArgs(rawCmd, rawPath),
      displayTarget: req.name
    }
  };
}

/**
 * Extracts CLI arguments following the executable path in a command line string.
 */
export function extractTrailingArgs(command: string, executablePath: string): string[] {
  if (!command) return [];
  let rest = command.trim();
  if (executablePath && rest.startsWith(executablePath)) {
    rest = rest.slice(executablePath.length).trim();
  } else if (executablePath && rest.startsWith(`"${executablePath}"`)) {
    rest = rest.slice(executablePath.length + 2).trim();
  } else {
    // Drop first token
    const m = /^(?:"[^"]+"|'[^']+'|\S+)\s*(.*)$/.exec(rest);
    rest = m ? m[1].trim() : '';
  }
  if (!rest) return [];

  const args: string[] = [];
  const tokenRe = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let match: RegExpExecArray | null;
  while ((match = tokenRe.exec(rest)) !== null) {
    args.push(match[1] ?? match[2] ?? match[3]);
  }
  return args;
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err: unknown) {
    // EPERM means the process still exists, just owned by another user
    if (err && typeof err === 'object' && 'code' in err && err.code === 'EPERM') {
      return true;
    }
    return false;
  }
}

async function waitForProcessExit(pid: number, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!isPidAlive(pid)) return true;
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  return !isPidAlive(pid);
}

export function filterSafeTerminatePids(
  pids: number[],
  platform: PlatformId,
  selfPid: number = process.pid
): { allowed: number[]; rejected: Array<{ pid: number; reason: string }> } {
  const unique = Array.from(new Set(pids));
  const allowed: number[] = [];
  const rejected: Array<{ pid: number; reason: string }> = [];

  for (const pid of unique) {
    if (!Number.isInteger(pid) || pid <= 1 || pid === selfPid || (platform === 'win32' && pid === 4)) {
      rejected.push({ pid, reason: '受保护的系统进程或当前应用自身' });
    } else {
      allowed.push(pid);
    }
  }

  return { allowed, rejected };
}

export async function terminateProcessesBatchSafe(
  pids: number[],
  force: boolean,
  platform: PlatformId,
  selfPid: number = process.pid
): Promise<BatchTerminateResult> {
  const { allowed, rejected } = filterSafeTerminatePids(pids, platform, selfPid);
  const succeededPids: number[] = [];
  const failed: Array<{ pid: number; reason: string }> = [...rejected];

  await Promise.all(
    allowed.map(async (pid) => {
      try {
        if (platform === 'win32') {
          const args = force ? ['/PID', String(pid), '/F'] : ['/PID', String(pid)];
          await execFileAsync('taskkill', args);
        } else {
          process.kill(pid, force ? 'SIGKILL' : 'SIGTERM');
        }
        succeededPids.push(pid);
      } catch (err) {
        const code = err && typeof err === 'object' && 'code' in err ? String(err.code) : '';
        if (code === 'ESRCH') {
          // Already exited
          succeededPids.push(pid);
        } else {
          const reason = err instanceof Error ? err.message : String(err);
          failed.push({ pid, reason });
        }
      }
    })
  );

  const actionLabel = force ? '强制清理' : '清理';
  let message: string;
  if (succeededPids.length === 0 && failed.length === 0) {
    message = '没有需要清理的孤儿进程。';
  } else if (failed.length === 0) {
    message = `已${actionLabel} ${succeededPids.length} 个孤儿进程。`;
  } else if (succeededPids.length === 0) {
    message = `${actionLabel}失败（共 ${failed.length} 个进程，可能需要管理员权限）。`;
  } else {
    message = `已${actionLabel} ${succeededPids.length} 个孤儿进程，${failed.length} 个失败。`;
  }

  return {
    ok: succeededPids.length > 0 && failed.length === 0,
    succeededPids,
    failed,
    message
  };
}

/**
 * Gracefully (or forcefully) terminates a process, waits for it to exit,
 * and relaunches it cleanly detached from ProcessWatcher.
 */
export async function restartProcessSafe(
  req: RestartRequest,
  platform: PlatformId
): Promise<RestartResult> {
  const resolved = resolveRestartTarget(req, platform);
  if (!resolved.target) {
    return { ok: false, message: resolved.error ?? '无法重启该进程。' };
  }

  const target = resolved.target;

  // Step 1: Terminate existing process
  try {
    if (platform === 'win32') {
      const killArgs = req.force ? ['/PID', String(req.pid), '/F'] : ['/PID', String(req.pid)];
      await execFileAsync('taskkill', killArgs);
    } else {
      process.kill(req.pid, req.force ? 'SIGKILL' : 'SIGTERM');
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      message: `停止 PID ${req.pid} 失败：${msg}（可能需要管理员权限）`
    };
  }

  // Step 2: Wait for old process to exit so single-instance apps (like Electron/Chrome) launch cleanly
  let exited = await waitForProcessExit(req.pid, req.force ? 2500 : 3500);
  if (!exited && !req.force) {
    // Graceful SIGTERM timed out (likely hung app) -> escalate to force kill so restart succeeds
    try {
      if (platform === 'win32') {
        await execFileAsync('taskkill', ['/PID', String(req.pid), '/F']);
      } else {
        process.kill(req.pid, 'SIGKILL');
      }
      exited = await waitForProcessExit(req.pid, 2000);
    } catch {
      // Ignore if already exited between checks
      exited = !isPidAlive(req.pid);
    }
  }

  if (!exited) {
    return {
      ok: false,
      message: `PID ${req.pid} 未能在超时内退出，已中止重启以避免多实例冲突。`
    };
  }

  // Brief settle delay for macOS LaunchServices / file locks to release
  await new Promise((resolve) => setTimeout(resolve, 250));

  // Step 3: Relaunch cleanly detached
  try {
    if (target.kind === 'macAppBundle') {
      await execFileAsync('/usr/bin/open', [target.launchPath]);
    } else {
      const child = spawn(target.launchPath, target.args, {
        detached: true,
        stdio: 'ignore',
        windowsHide: false
      });
      child.unref();
    }

    return {
      ok: true,
      message: `已重启 ${target.displayTarget}（原 PID ${req.pid}）。`
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      message: `旧进程已结束，但重新启动 ${target.displayTarget} 失败：${msg}`
    };
  }
}
