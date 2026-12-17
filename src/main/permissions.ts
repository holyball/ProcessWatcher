import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type {
  PermissionCheckItem,
  PermissionReport,
  PlatformId
} from '../shared/types';

const execFileAsync = promisify(execFile);

export interface PermissionProbeResults {
  platform: PlatformId;
  processCollectionOk: boolean;
  detailedMetricsOk: boolean;
  fullDiskAccessOk?: boolean;
  isElevated: boolean;
}

/**
 * Pure report builder converting probe flags into clear, actionable per-OS Chinese guidance.
 */
export function buildPermissionReport(probe: PermissionProbeResults): PermissionReport {
  const items: PermissionCheckItem[] = [];

  // 1. Core Process Enumeration
  items.push({
    id: 'processCollection',
    title: '基础进程树与 CPU / 内存采集',
    status: probe.processCollectionOk ? 'granted' : 'denied',
    required: true,
    summary: probe.processCollectionOk
      ? '已正常采集全部运行进程与父子关系'
      : '当前无法读取系统进程列表，核心监控功能受限',
    guidance:
      probe.platform === 'darwin'
        ? '请确保 ProcessWatcher 未运行在受限沙箱中，并在「系统设置 → 隐私与安全性」中允许本应用运行。'
        : probe.platform === 'win32'
          ? '请确保 Windows WMI / PowerShell CIM 服务已启动，或尝试右键「以管理员身份运行」。'
          : '请检查 /proc 文件系统挂载与当前用户读取权限（如 hidepid 限制）。',
    settingsTarget: probe.platform === 'darwin' ? 'macPrivacy' : undefined
  });

  // 2. Detailed Metrics (Memory Pressure / Wakeups / Disk I/O / Orphan Detection)
  items.push({
    id: 'detailedMetrics',
    title:
      probe.platform === 'darwin'
        ? '深度指标采集（物理内存足迹 / 唤醒 / 孤儿识别）'
        : probe.platform === 'linux'
          ? '深度指标采集（/proc I/O 与 PSI 内存压力）'
          : '深度性能计数器（磁盘 I/O 与工作集内存）',
    status: probe.detailedMetricsOk ? 'granted' : 'limited',
    required: false,
    summary: probe.detailedMetricsOk
      ? '已获取完整的系统压力、唤醒频率与孤儿进程托管表'
      : '部分增强指标受限，已自动降级为基础 CPU 与常驻内存模式',
    guidance:
      probe.platform === 'darwin'
        ? '需允许调用系统自带的 top / sysctl / launchctl 工具；若被安全软件拦截，请放行 ProcessWatcher。'
        : probe.platform === 'linux'
          ? 'Linux 普通用户仅可读取本人进程的 /proc/<pid>/io；若需读取系统进程 I/O，可使用具备 CAP_SYS_PTRACE 权限或 sudo 启动。'
          : '请确认 Windows 性能计数器未禁用（可通过管理员终端运行 lodctr /r 修复）。'
  });

  // 3. macOS Full Disk Access (Optional — for reading protected bundle metadata & paths)
  if (probe.platform === 'darwin') {
    items.push({
      id: 'fullDiskAccess',
      title: '完全磁盘访问权限（可选）',
      status: probe.fullDiskAccessOk ? 'granted' : 'limited',
      required: false,
      summary: probe.fullDiskAccessOk
        ? '已授权，可无障碍读取所有受保护路径下的应用包 Info.plist 元数据'
        : '未授权（不影响日常监控；授权后可读取受 TCC 保护目录中的应用元信息）',
      guidance:
        '打开「系统设置 → 隐私与安全性 → 完全磁盘访问权限」，点击左下角「+」添加 ProcessWatcher 并打开开关，重启应用后生效。',
      settingsTarget: 'macFullDiskAccess'
    });
  }

  // 4. Elevated / Admin Privileges (Optional — only needed for terminating/restarting root/system processes)
  items.push({
    id: 'elevatedControl',
    title: probe.platform === 'win32' ? '管理员控制权限（可选）' : '跨用户 / root 进程控制权限（可选）',
    status: probe.isElevated ? 'granted' : 'limited',
    required: false,
    summary: probe.isElevated
      ? '当前具备管理员/root 权限，可结束或重启任意进程'
      : '当前为普通用户权限（日常推荐）：可正常结束/重启本人打开的软件与孤儿进程，无法操作 root/系统进程',
    guidance:
      probe.platform === 'darwin'
        ? '日常使用普通用户权限最安全，可正常退出/重启 Chrome、VS Code、Java 孤儿进程等。如确需终止 root 系统进程，可在终端使用 sudo 启动或通过活动监视器认证处理。'
        : probe.platform === 'win32'
          ? '日常使用普通权限即可管理本人软件；如确需结束系统服务或管理员启动的进程，请右键应用图标选择「以管理员身份运行」。'
          : '日常使用普通权限即可管理本人进程；如确需操作其他用户或系统守护进程，请通过 sudo 或 pkexec 启动。'
  });

  return {
    platform: probe.platform,
    checkedAt: Date.now(),
    hasCriticalIssue: items.some((i) => i.status === 'denied'),
    hasOptionalLimit: items.some((i) => i.status === 'limited'),
    isElevated: probe.isElevated,
    items
  };
}

/**
 * Probes real OS permissions & tool availability for the active platform.
 */
export async function probePlatformPermissions(
  platform: PlatformId,
  lastProcessCount: number
): Promise<PermissionReport> {
  const isElevated = await checkIsElevated(platform);

  if (platform === 'darwin') {
    const [psOk, detailedOk, fdaOk] = await Promise.all([
      lastProcessCount > 0 ? Promise.resolve(true) : testExec('/bin/ps', ['-axo', 'pid=']),
      Promise.all([
        testExec('/bin/launchctl', ['list']),
        testExec('/usr/sbin/sysctl', ['-n', 'kern.memorystatus_vm_pressure_level'])
      ]).then(([a, b]) => a && b),
      checkMacOSFullDiskAccess()
    ]);

    return buildPermissionReport({
      platform,
      processCollectionOk: psOk,
      detailedMetricsOk: detailedOk,
      fullDiskAccessOk: fdaOk,
      isElevated
    });
  }

  if (platform === 'linux') {
    const [procOk, ioOk] = await Promise.all([
      fs
        .access('/proc')
        .then(() => true)
        .catch(() => false),
      fs
        .access(`/proc/${process.pid}/io`)
        .then(() => true)
        .catch(() => false)
    ]);
    return buildPermissionReport({
      platform,
      processCollectionOk: procOk,
      detailedMetricsOk: ioOk,
      isElevated
    });
  }

  if (platform === 'win32') {
    const ok = lastProcessCount > 0;
    return buildPermissionReport({
      platform,
      processCollectionOk: ok,
      detailedMetricsOk: ok,
      isElevated
    });
  }

  return buildPermissionReport({
    platform,
    processCollectionOk: lastProcessCount > 0,
    detailedMetricsOk: false,
    isElevated
  });
}

async function testExec(cmd: string, args: string[]): Promise<boolean> {
  try {
    await execFileAsync(cmd, args, { timeout: 2500, maxBuffer: 4 * 1024 * 1024 });
    return true;
  } catch {
    return false;
  }
}

async function checkIsElevated(platform: PlatformId): Promise<boolean> {
  if (platform === 'win32') {
    try {
      await execFileAsync('net', ['session'], { timeout: 2000 });
      return true;
    } catch {
      return false;
    }
  }
  return typeof process.geteuid === 'function' ? process.geteuid() === 0 : false;
}

/**
 * Non-intrusively probes macOS Full Disk Access by checking read permission on a standard
 * TCC-protected file without triggering a blocking system dialog.
 */
async function checkMacOSFullDiskAccess(): Promise<boolean> {
  const candidates = [
    path.join(os.homedir(), 'Library/Application Support/com.apple.TCC/TCC.db'),
    '/Library/Application Support/com.apple.TCC/TCC.db',
    path.join(os.homedir(), 'Library/Safari/Bookmarks.plist')
  ];

  for (const file of candidates) {
    try {
      await fs.access(file, fs.constants.R_OK);
      return true;
    } catch (err: unknown) {
      const code = err && typeof err === 'object' && 'code' in err ? String(err.code) : '';
      if (code === 'EPERM' || code === 'EACCES') {
        return false;
      }
      // ENOENT -> try next candidate
    }
  }
  return false;
}

export function resolveMacSettingsURL(
  target: 'macFullDiskAccess' | 'macPrivacy' | 'macLoginItems'
): string {
  switch (target) {
    case 'macFullDiskAccess':
      return 'x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles';
    case 'macPrivacy':
      return 'x-apple.systempreferences:com.apple.preference.security?Privacy';
    case 'macLoginItems':
      return 'x-apple.systempreferences:com.apple.LoginItems-Settings.extension';
  }
}
