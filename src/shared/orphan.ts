import type { OrphanConfidence, PlatformId, ProcessSample } from './types';

export interface OrphanDetectionResult {
  isOrphan: boolean;
  confidence?: OrphanConfidence;
  reason?: string;
}

export interface OrphanDetectionContext {
  /** Top-level `.app` bundles that currently have a live, managed (non-orphan) process running. */
  activeAppBundles?: Set<string>;
}

const INTENTIONAL_DAEMON_BINARIES = new Set([
  'adb',
  'hdc',
  'ssh-agent',
  'gpg-agent',
  'scdaemon',
  'dirmngr',
  'keyboxd',
  'tmux',
  'screen',
  'watchman',
  'colima',
  'limactl',
  'lima-guestagent',
  'podman',
  'dockerd',
  'containerd',
  'dbus-daemon',
  'pulseaudio',
  'pipewire',
  'fcitx',
  'fcitx5',
  'ibus-daemon'
]);

/**
 * Identifies SIP-protected macOS OS core paths (e.g. `/System/Library/CoreServices/loginwindow.app`,
 * system frameworks, and `/usr/libexec/`). Intentionally excludes `/System/Applications/` so
 * user-launched Apple apps like Safari or Terminal remain regular user applications.
 */
export function isMacOSSystemCorePath(pathStr: string): boolean {
  if (!pathStr) return false;
  return (
    pathStr.startsWith('/System/Library/') ||
    pathStr.startsWith('/System/iOSSupport/') ||
    pathStr.startsWith('/usr/libexec/') ||
    pathStr.startsWith('/sbin/') ||
    pathStr.startsWith('/usr/sbin/')
  );
}

/**
 * Extracts the outermost macOS `.app` bundle path from an executable or command string.
 * For example, `/Applications/ChatGPT.app/Contents/Frameworks/.../browser_crashpad_handler`
 * resolves to `/Applications/ChatGPT.app`.
 */
export function extractTopLevelAppBundlePath(pathStr: string): string | null {
  if (!pathStr) return null;
  const trimmed = pathStr.trim();
  const match = /\.app\/Contents\//i.exec(trimmed);
  if (!match) return null;

  const bundlePath = trimmed.slice(0, match.index + 4);
  if (!bundlePath.startsWith('/') || /[\t=]|--/.test(bundlePath)) {
    return null;
  }
  return bundlePath;
}

/**
 * Collects all top-level macOS `.app` bundle paths that currently have at least one live,
 * legitimately rooted process (registered with launchd / system service, or descended from
 * a managed ancestor such as a live terminal/IDE).
 *
 * Detached companion processes (e.g. Crashpad / crash handlers under `Foo.app/Contents/Frameworks/...`)
 * that live inside an active bundle are functioning companions, not orphans.
 */
export function collectActiveAppBundles(
  samples: ProcessSample[],
  livePids: Set<number>,
  platform: PlatformId
): Set<string> {
  const active = new Set<string>();
  if (platform !== 'darwin') return active;

  const sampleByPid = new Map<number, ProcessSample>();
  for (const s of samples) {
    sampleByPid.set(s.pid, s);
  }

  const managedMemo = new Map<number, boolean>();

  const hasManagedAncestry = (pid: number, visiting: Set<number>): boolean => {
    const cached = managedMemo.get(pid);
    if (cached !== undefined) return cached;
    if (visiting.has(pid)) return false;

    const sample = sampleByPid.get(pid);
    if (!sample) return false;

    if (sample.pid <= 1 || sample.isSystemProcess || sample.managedByInit === true) {
      managedMemo.set(pid, true);
      return true;
    }

    if (sample.ppid === 1 && sample.managedByInit === false) {
      managedMemo.set(pid, false);
      return false;
    }

    if (sample.ppid > 1) {
      if (!livePids.has(sample.ppid)) {
        managedMemo.set(pid, false);
        return false;
      }
      visiting.add(pid);
      const parentManaged = hasManagedAncestry(sample.ppid, visiting);
      visiting.delete(pid);
      managedMemo.set(pid, parentManaged);
      return parentManaged;
    }

    // managedByInit === undefined (e.g. launchctl unavailable): avoid false negatives
    managedMemo.set(pid, true);
    return true;
  };

  for (const sample of samples) {
    const bundlePath = extractTopLevelAppBundlePath(sample.executablePath || sample.command);
    if (!bundlePath) continue;
    if (hasManagedAncestry(sample.pid, new Set())) {
      active.add(bundlePath);
    }
  }

  return active;
}

/**
 * Checks whether a PID-1 detached process exhibits clear intentional background daemon/server
 * characteristics (e.g. `adb ... fork-server`, `hdc -m -s ...`, `--daemon`, `ssh-agent`, `tmux`).
 * Such processes are flagged as low-confidence/uncertain and unchecked by default in batch cleanup.
 */
export function isLikelyIntentionalDaemon(sample: ProcessSample): boolean {
  const cmd = (sample.command || '').trim();
  const execPath = (sample.executablePath || '').trim();

  if (
    /\bfork-server\b/i.test(cmd) ||
    /(?:^|\s)--daemon(?:\s|=|$)/i.test(cmd) ||
    /\b(?:GradleDaemon|KotlinCompileDaemon)\b/.test(cmd)
  ) {
    return true;
  }

  const rawBase = execPath
    ? execPath.split('/').pop() ?? ''
    : (cmd.split(/\s+/)[0]?.split('/').pop() ?? sample.name);
  const baseName = rawBase.toLowerCase();

  if (INTENTIONAL_DAEMON_BINARIES.has(baseName)) {
    return true;
  }

  // HarmonyOS hdc server mode (`hdc -m -s <addr>`) even if invoked via wrapper path
  if (/(?:^|\/)hdc\b.*\s-m\b/i.test(cmd)) {
    return true;
  }

  return false;
}

/**
 * OS-native orphan process detection with false-positive guards:
 *
 * 1. Dead parent PID (Windows & Unix): `ppid > 1` no longer exists in the live process table.
 * 2. Unmanaged PID 1 reparenting (macOS / Linux):
 *    - macOS: `ppid === 1` (launchd), non-system user process, and PID is NOT registered in
 *      user/system `launchctl` domains (`managedByInit === false`).
 *      * Excludes SIP system core paths (`/System/Library/...`, e.g. `loginwindow`).
 *      * Excludes detached companion processes (e.g. Crashpad / crash handlers) whose owning
 *        `.app` bundle still has a live managed process running.
 *      * Downgrades intentional self-daemonizing tools (`adb fork-server`, `hdc -m -s`, `tmux`,
 *        etc.) to `confidence: 'uncertain'` so they are unchecked by default during cleanup.
 *    - Linux: `ppid === 1`, non-system user process, and its `/proc/<pid>/cgroup` does not belong
 *      to a systemd `.service` unit (`managedByInit === false`).
 */
export function detectOrphanProcess(
  sample: ProcessSample,
  livePids: Set<number>,
  platform: PlatformId,
  context?: OrphanDetectionContext
): OrphanDetectionResult {
  // Kernel / Init roots are never orphans
  if (sample.pid <= 1) {
    return { isOrphan: false };
  }
  if (platform === 'win32' && sample.pid === 4) {
    return { isOrphan: false };
  }

  const inspectPath = sample.executablePath || sample.command;
  if (platform === 'darwin' && isMacOSSystemCorePath(inspectPath)) {
    return { isOrphan: false };
  }

  // Case 1: Recorded parent PID > 1 no longer exists in the live process table
  if (sample.ppid > 1 && !livePids.has(sample.ppid)) {
    if (!sample.isSystemProcess) {
      return {
        isOrphan: true,
        confidence: 'high',
        reason: `父进程 (PID ${sample.ppid}) 已退出，当前进程孤立残留`
      };
    }
  }

  // Case 2: Unix process reparented to PID 1 without being owned by the OS service manager
  if (
    platform !== 'win32' &&
    sample.ppid === 1 &&
    !sample.isSystemProcess &&
    sample.managedByInit === false
  ) {
    if (platform === 'darwin') {
      const topAppBundle = extractTopLevelAppBundlePath(inspectPath);
      if (topAppBundle) {
        if (context?.activeAppBundles?.has(topAppBundle)) {
          // Companion process (e.g. Crashpad / helper) of a currently running .app bundle
          return { isOrphan: false };
        }
        return {
          isOrphan: true,
          confidence: 'high',
          reason: '所属应用已退出，但该伴生进程仍残留挂载在 launchd (PID 1) 下'
        };
      }
    }

    if (isLikelyIntentionalDaemon(sample)) {
      const reason =
        platform === 'darwin'
          ? '主动脱离终端挂在 launchd (PID 1) 下的后台常驻服务（如调试/守护进程），默认不勾选，确认不再需要后再清理'
          : '主动脱离终端挂在 PID 1 下的后台常驻服务（如调试/守护进程），默认不勾选，确认不再需要后再清理';
      return {
        isOrphan: true,
        confidence: 'uncertain',
        reason
      };
    }

    const reason =
      platform === 'darwin'
        ? '直接挂载在 launchd (PID 1) 下且不在 launchctl 托管列表中，疑似父进程退出后被收养的孤儿进程'
        : '直接挂载在 PID 1 下且不属于 systemd 服务单元，疑似父进程退出后被收养的孤儿进程';

    return {
      isOrphan: true,
      confidence: 'high',
      reason
    };
  }

  return { isOrphan: false };
}
