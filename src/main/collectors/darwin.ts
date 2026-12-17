import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import os from 'node:os';
import type {
  MemoryPressureLevel,
  ProcessSample,
  ProcessState,
  SystemSnapshot
} from '../../shared/types';
import { computeSystemLagScore, severityFromScore } from '../../shared/scoring';
import { isMacOSSystemCorePath } from '../../shared/orphan';
import { readNodeCPUDeltas, type CPUTickSnapshot } from './cpuDelta';

const execFileAsync = promisify(execFile);

interface TopProcessExtra {
  physMemBytes: number;
  threads: number;
  idleWakeups: number;
  pageIns: number;
}

interface PreviousTopEntry {
  idleWakeups: number;
  pageIns: number;
  timestamp: number;
}

export class DarwinCollector {
  private prevCPUTicks: CPUTickSnapshot | null = null;
  private prevTopByPid = new Map<number, PreviousTopEntry>();
  private prevSystemDisk: { readBytes: number; writeBytes: number; timestamp: number } | null = null;
  private bundleDisplayNameCache = new Map<string, string | null>();
  private physicalCores = Math.max(1, os.cpus().length);
  private logicalCores = Math.max(1, os.cpus().length);
  private initializedCores = false;

  async collect(): Promise<{ system: SystemSnapshot; processes: ProcessSample[] }> {
    const now = Date.now();
    if (!this.initializedCores) {
      await this.initCoreCounts();
      this.initializedCores = true;
    }

    const cpu = readNodeCPUDeltas(this.prevCPUTicks);
    this.prevCPUTicks = cpu.nextSnapshot;

    const [memInfo, psRows, topInfo, launchdPids] = await Promise.all([
      this.readMemoryInfo(),
      this.readPSProcesses(),
      this.readTopEnrichment(),
      this.readLaunchdManagedPids()
    ]);

    // Warm Info.plist display name cache once per unique .app bundle path
    await this.warmBundleDisplayNames(psRows);

    const processes: ProcessSample[] = [];
    const activePids = new Set<number>();

    for (const row of psRows) {
      activePids.add(row.pid);
      const topExtra = topInfo.byPid.get(row.pid);

      let wakeupsPerSec = 0;
      let pageInsPerSec = 0;
      let physFootprint = row.rssBytes;
      let threadCount = 1;

      if (topExtra) {
        if (topExtra.physMemBytes > 0) {
          physFootprint = topExtra.physMemBytes;
        }
        threadCount = Math.max(1, topExtra.threads);

        const prev = this.prevTopByPid.get(row.pid);
        if (prev && now > prev.timestamp) {
          const dtSec = (now - prev.timestamp) / 1000;
          if (dtSec >= 0.2) {
            if (topExtra.idleWakeups >= prev.idleWakeups) {
              wakeupsPerSec = (topExtra.idleWakeups - prev.idleWakeups) / dtSec;
            }
            if (topExtra.pageIns >= prev.pageIns) {
              pageInsPerSec = (topExtra.pageIns - prev.pageIns) / dtSec;
            }
          }
        }
        this.prevTopByPid.set(row.pid, {
          idleWakeups: topExtra.idleWakeups,
          pageIns: topExtra.pageIns,
          timestamp: now
        });
      }

      const displayName = resolveDarwinDisplayName(
        row.executablePath,
        row.command,
        row.pid,
        (bundlePath) => this.bundleDisplayNameCache.get(bundlePath) ?? undefined
      );

      const inspectPath = row.executablePath || row.command;
      const isSystemCorePath = isMacOSSystemCorePath(inspectPath);

      // OS-level init ownership: registered in user launchctl list or system launchd domain,
      // on-demand macOS XPC / App Extension bundle, or SIP-protected macOS system core path
      const managedByInit =
        launchdPids !== null
          ? launchdPids.has(row.pid) || isMacOSXPCOrExtensionBundle(inspectPath) || isSystemCorePath
          : undefined;

      processes.push({
        pid: row.pid,
        ppid: row.ppid,
        user: row.user,
        name: displayName,
        command: row.command,
        executablePath: row.executablePath,
        tty: row.tty,
        managedByInit,
        state: row.state,
        isSystemProcess:
          row.uid < 500 || row.user === 'root' || row.user.startsWith('_') || isSystemCorePath,
        cpuPercent: row.cpuPercent,
        memoryFootprintBytes: physFootprint,
        residentMemoryBytes: row.rssBytes,
        diskReadBytesPerSec: 0,
        diskWriteBytesPerSec: 0,
        idleWakeupsPerSec: wakeupsPerSec,
        pageInsPerSec,
        threadCount
      });
    }

    // Prune exited PIDs
    for (const pid of this.prevTopByPid.keys()) {
      if (!activePids.has(pid)) {
        this.prevTopByPid.delete(pid);
      }
    }

    // Compute system-wide Disk Read/Write B/s from `top` Disks header delta
    let totalDiskReadBytesPerSec = 0;
    let totalDiskWriteBytesPerSec = 0;
    if (topInfo.systemDiskBytes) {
      const prev = this.prevSystemDisk;
      if (prev && now > prev.timestamp) {
        const dtSec = (now - prev.timestamp) / 1000;
        if (dtSec >= 0.2) {
          totalDiskReadBytesPerSec = Math.max(
            0,
            (topInfo.systemDiskBytes.readBytes - prev.readBytes) / dtSec
          );
          totalDiskWriteBytesPerSec = Math.max(
            0,
            (topInfo.systemDiskBytes.writeBytes - prev.writeBytes) / dtSec
          );
        }
      }
      this.prevSystemDisk = {
        readBytes: topInfo.systemDiskBytes.readBytes,
        writeBytes: topInfo.systemDiskBytes.writeBytes,
        timestamp: now
      };
    }

    const [load1, load5, load15] = os.loadavg();
    const totalMem = os.totalmem();
    const usedMem = Math.min(totalMem, memInfo.active + memInfo.wired + memInfo.compressed);
    const memoryUsedRatio = totalMem > 0 ? usedMem / totalMem : 0;

    const systemLagScore = computeSystemLagScore({
      cpuTotalPercent: cpu.totalPercent,
      memoryUsedRatio,
      memoryPressure: memInfo.pressure,
      swapUsedBytes: memInfo.swapUsed,
      loadAverage1m: load1,
      logicalCoreCount: this.logicalCores,
      totalDiskReadBytesPerSec,
      totalDiskWriteBytesPerSec
    });

    const system: SystemSnapshot = {
      timestamp: now,
      platform: 'darwin',
      hostname: os.hostname(),
      osRelease: os.release(),
      logicalCoreCount: this.logicalCores,
      physicalCoreCount: this.physicalCores,
      cpuUserPercent: cpu.userPercent,
      cpuSystemPercent: cpu.systemPercent,
      cpuIdlePercent: cpu.idlePercent,
      cpuTotalPercent: cpu.totalPercent,
      totalMemoryBytes: totalMem,
      usedMemoryBytes: usedMem,
      activeMemoryBytes: memInfo.active,
      wiredMemoryBytes: memInfo.wired,
      compressedMemoryBytes: memInfo.compressed,
      freeMemoryBytes: memInfo.free,
      swapUsedBytes: memInfo.swapUsed,
      swapTotalBytes: memInfo.swapTotal,
      memoryUsedRatio,
      memoryPressure: memInfo.pressure,
      loadAverage1m: load1,
      loadAverage5m: load5,
      loadAverage15m: load15,
      totalDiskReadBytesPerSec,
      totalDiskWriteBytesPerSec,
      processCount: processes.length,
      systemLagScore,
      severity: severityFromScore(systemLagScore)
    };

    return { system, processes };
  }

  private async initCoreCounts(): Promise<void> {
    try {
      const { stdout } = await execFileAsync('/usr/sbin/sysctl', [
        '-n',
        'hw.logicalcpu',
        'hw.physicalcpu'
      ]);
      const lines = stdout.trim().split(/\s+/);
      const logical = Number.parseInt(lines[0], 10);
      const physical = Number.parseInt(lines[1], 10);
      if (Number.isFinite(logical) && logical > 0) this.logicalCores = logical;
      if (Number.isFinite(physical) && physical > 0) this.physicalCores = physical;
    } catch {
      this.logicalCores = Math.max(1, os.cpus().length);
      this.physicalCores = this.logicalCores;
    }
  }

  private async readMemoryInfo(): Promise<{
    active: number;
    wired: number;
    compressed: number;
    free: number;
    swapUsed: number;
    swapTotal: number;
    pressure: MemoryPressureLevel;
  }> {
    let pressure: MemoryPressureLevel = 'unknown';
    let swapUsed = 0;
    let swapTotal = 0;
    let active = 0;
    let wired = 0;
    let compressed = 0;
    let free = os.freemem();

    try {
      const { stdout } = await execFileAsync('/usr/sbin/sysctl', [
        '-n',
        'kern.memorystatus_vm_pressure_level'
      ]);
      const val = Number.parseInt(stdout.trim(), 10);
      if (val === 1) pressure = 'normal';
      else if (val === 2) pressure = 'warning';
      else if (val === 4) pressure = 'critical';
    } catch {
      // Keep unknown
    }

    try {
      const { stdout } = await execFileAsync('/usr/sbin/sysctl', ['-n', 'vm.swapusage']);
      // Format: total = 2048.00M  used = 512.00M  free = 1536.00M  (encrypted)
      const totalMatch = /total\s*=\s*([0-9.]+)([KMGTP]?)/i.exec(stdout);
      const usedMatch = /used\s*=\s*([0-9.]+)([KMGTP]?)/i.exec(stdout);
      if (totalMatch) swapTotal = parseSizeUnit(Number(totalMatch[1]), totalMatch[2]);
      if (usedMatch) swapUsed = parseSizeUnit(Number(usedMatch[1]), usedMatch[2]);
    } catch {
      // Keep 0
    }

    try {
      const { stdout } = await execFileAsync('/usr/bin/vm_stat', []);
      const pageSizeMatch = /page size of (\d+) bytes/i.exec(stdout);
      const pageSize = pageSizeMatch ? Number.parseInt(pageSizeMatch[1], 10) : 16384;

      const grab = (label: string): number => {
        const re = new RegExp(`${label}:\\s+(\\d+)`, 'i');
        const m = re.exec(stdout);
        return m ? Number.parseInt(m[1], 10) : 0;
      };

      const anonymous = grab('Anonymous pages');
      const purgeable = grab('Pages purgeable');
      const activePages = grab('Pages active');
      const wiredPages = grab('Pages wired down');
      const compressedPages = grab('Pages occupied by compressor');
      const freePages = grab('Pages free');

      const appPages = anonymous > purgeable ? anonymous - purgeable : activePages;
      active = appPages * pageSize;
      wired = wiredPages * pageSize;
      compressed = compressedPages * pageSize;
      free = freePages * pageSize;
    } catch {
      active = Math.max(0, os.totalmem() - free);
    }

    return { active, wired, compressed, free, swapUsed, swapTotal, pressure };
  }

  private async readPSProcesses(): Promise<
    Array<{
      pid: number;
      ppid: number;
      uid: number;
      user: string;
      tty: string;
      cpuPercent: number;
      rssBytes: number;
      state: ProcessState;
      name: string;
      command: string;
      executablePath: string;
    }>
  > {
    try {
      const { stdout } = await execFileAsync(
        '/bin/ps',
        ['-axo', 'pid=,ppid=,uid=,user=,tty=,%cpu=,rss=,state=,command='],
        { maxBuffer: 16 * 1024 * 1024 }
      );
      return parseDarwinPSOutput(stdout);
    } catch {
      return [];
    }
  }

  private async readTopEnrichment(): Promise<{
    byPid: Map<number, TopProcessExtra>;
    systemDiskBytes: { readBytes: number; writeBytes: number } | null;
  }> {
    const byPid = new Map<number, TopProcessExtra>();
    let systemDiskBytes: { readBytes: number; writeBytes: number } | null = null;

    try {
      const { stdout } = await execFileAsync(
        '/usr/bin/top',
        ['-l', '1', '-stats', 'pid,mem,th,idlew,pageins'],
        { timeout: 3000, maxBuffer: 16 * 1024 * 1024 }
      );

      // Parse header: Disks: 123456/12G read, 78910/8500M written.
      const diskMatch = /Disks:\s*\d+\/([0-9.]+)([BKMGTP]?)\s+read,\s*\d+\/([0-9.]+)([BKMGTP]?)\s+written/i.exec(
        stdout
      );
      if (diskMatch) {
        systemDiskBytes = {
          readBytes: parseSizeUnit(Number(diskMatch[1]), diskMatch[2]),
          writeBytes: parseSizeUnit(Number(diskMatch[3]), diskMatch[4])
        };
      }

      const lines = stdout.split('\n');
      let inTable = false;
      for (const line of lines) {
        const trimmed = line.trim();
        if (!inTable) {
          if (trimmed.startsWith('PID ') && trimmed.includes('MEM')) {
            inTable = true;
          }
          continue;
        }
        if (!trimmed) continue;
        const parts = trimmed.split(/\s+/);
        if (parts.length < 5) continue;

        const pid = Number.parseInt(parts[0], 10);
        if (!Number.isFinite(pid)) continue;

        const physMemBytes = parseTopSize(parts[1]);
        const threads = Number.parseInt(parts[2].split('/')[0], 10) || 1;
        const idleWakeups = Number.parseInt(parts[3].replace(/[+-]$/, ''), 10) || 0;
        const pageIns = Number.parseInt(parts[4].replace(/[+-]$/, ''), 10) || 0;

        byPid.set(pid, { physMemBytes, threads, idleWakeups, pageIns });
      }
    } catch {
      // Optional enrichment: ps output still provides complete process tree + CPU + RSS
    }

    return { byPid, systemDiskBytes };
  }

  private async readLaunchdManagedPids(): Promise<Set<number> | null> {
    const [userRes, systemRes] = await Promise.allSettled([
      execFileAsync('/bin/launchctl', ['list'], {
        timeout: 2000,
        maxBuffer: 4 * 1024 * 1024
      }),
      execFileAsync('/bin/launchctl', ['print', 'system'], {
        timeout: 2000,
        maxBuffer: 4 * 1024 * 1024
      })
    ]);

    if (userRes.status !== 'fulfilled') {
      return null;
    }

    const pids = parseLaunchctlList(userRes.value.stdout);
    if (systemRes.status === 'fulfilled') {
      for (const pid of parseLaunchctlPrintSystemServices(systemRes.value.stdout)) {
        pids.add(pid);
      }
    }
    return pids;
  }

  private async warmBundleDisplayNames(
    rows: Array<{ executablePath: string; command: string }>
  ): Promise<void> {
    const missing = new Set<string>();
    for (const row of rows) {
      const bundlePath = extractOwningAppBundlePath(row.executablePath || row.command);
      if (bundlePath && !this.bundleDisplayNameCache.has(bundlePath)) {
        missing.add(bundlePath);
      }
    }
    if (missing.size === 0) return;

    await Promise.all(
      Array.from(missing).map(async (bundlePath) => {
        const name = await readBundleDisplayNameFromPlist(bundlePath);
        this.bundleDisplayNameCache.set(bundlePath, name);
      })
    );
  }
}

export function parseLaunchctlList(stdout: string): Set<number> {
  const pids = new Set<number>();
  for (const line of stdout.split('\n')) {
    const m = /^\s*(\d+)\s+/.exec(line);
    if (m) {
      const pid = Number.parseInt(m[1], 10);
      if (Number.isFinite(pid) && pid > 0) pids.add(pid);
    }
  }
  return pids;
}

/**
 * Parses active system-domain service PIDs from `launchctl print system` output
 * (e.g. `com.apple.loginwindow`, which runs under the console user's UID once logged in
 * and therefore does not appear in user-level `launchctl list`).
 */
export function parseLaunchctlPrintSystemServices(stdout: string): Set<number> {
  const pids = new Set<number>();
  let inServicesBlock = false;

  for (const line of stdout.split('\n')) {
    if (!inServicesBlock) {
      if (/^\s*services\s*=\s*\{/.test(line)) {
        inServicesBlock = true;
      }
      continue;
    }
    if (/^\s*\}/.test(line)) {
      inServicesBlock = false;
      continue;
    }
    const m = /^\s*(\d+)\s+/.exec(line);
    if (m) {
      const pid = Number.parseInt(m[1], 10);
      if (Number.isFinite(pid) && pid > 0) pids.add(pid);
    }
  }

  return pids;
}

export { isMacOSSystemCorePath };

function isMacOSXPCOrExtensionBundle(pathStr: string): boolean {
  return /\.(xpc|appex)\/Contents\/MacOS\//i.test(pathStr);
}

/**
 * Extracts the `.app` bundle directory that directly owns `/Contents/MacOS/<binary>`.
 */
export function extractOwningAppBundlePath(pathStr: string): string | null {
  if (!pathStr) return null;
  const marker = '.app/Contents/MacOS/';
  const idx = pathStr.lastIndexOf(marker);
  if (idx === -1) return null;
  return `${pathStr.slice(0, idx)}.app`;
}

async function readBundleDisplayNameFromPlist(appBundlePath: string): Promise<string | null> {
  try {
    const plistPath = `${appBundlePath}/Contents/Info.plist`;
    const { stdout } = await execFileAsync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', plistPath], {
      timeout: 1500,
      maxBuffer: 2 * 1024 * 1024
    });
    const parsed = JSON.parse(stdout) as {
      CFBundleDisplayName?: unknown;
      CFBundleName?: unknown;
    };
    const display =
      typeof parsed.CFBundleDisplayName === 'string' && parsed.CFBundleDisplayName.trim()
        ? parsed.CFBundleDisplayName.trim()
        : typeof parsed.CFBundleName === 'string' && parsed.CFBundleName.trim()
          ? parsed.CFBundleName.trim()
          : null;
    return display;
  } catch {
    return null;
  }
}

export function parseDarwinPSOutput(stdout: string) {
  const results: Array<{
    pid: number;
    ppid: number;
    uid: number;
    user: string;
    tty: string;
    cpuPercent: number;
    rssBytes: number;
    state: ProcessState;
    name: string;
    command: string;
    executablePath: string;
  }> = [];

  for (const rawLine of stdout.split('\n')) {
    const line = rawLine.trim();
    if (!line) continue;

    // Columns (with optional TTY): PID PPID UID USER [TTY] %CPU RSS STATE COMMAND...
    const matchWithTTY =
      /^(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(\S+)\s+([0-9.]+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(line);
    const matchLegacy =
      !matchWithTTY
        ? /^(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+([0-9.]+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(line)
        : null;

    if (!matchWithTTY && !matchLegacy) continue;

    const pid = Number.parseInt((matchWithTTY ?? matchLegacy)![1], 10);
    const ppid = Number.parseInt((matchWithTTY ?? matchLegacy)![2], 10);
    const uid = Number.parseInt((matchWithTTY ?? matchLegacy)![3], 10);
    const user = (matchWithTTY ?? matchLegacy)![4];
    const tty = matchWithTTY ? matchWithTTY[5] : '??';
    const cpuPercent = Number.parseFloat(matchWithTTY ? matchWithTTY[6] : matchLegacy![5]) || 0;
    const rssKB = Number.parseInt(matchWithTTY ? matchWithTTY[7] : matchLegacy![6], 10) || 0;
    const stateCode = matchWithTTY ? matchWithTTY[8] : matchLegacy![7];
    const command = (matchWithTTY ? matchWithTTY[9] : matchLegacy![8]).trim();

    const executablePath = extractExecutablePath(command);
    const name = resolveDarwinDisplayName(executablePath, command, pid);

    results.push({
      pid,
      ppid,
      uid,
      user,
      tty,
      cpuPercent,
      rssBytes: rssKB * 1024,
      state: parseUnixState(stateCode),
      name,
      command,
      executablePath
    });
  }

  return results;
}

function extractExecutablePath(command: string): string {
  if (!command) return '';

  // Handle macOS .app bundle paths (which may contain spaces, e.g. "Visual Studio Code.app", "Google Chrome Helper (Renderer).app")
  const macOSBinMarker = '.app/Contents/MacOS/';
  const lastBinIdx = command.lastIndexOf(macOSBinMarker);
  if (lastBinIdx !== -1) {
    const afterBin = lastBinIdx + macOSBinMarker.length;
    const tail = command.slice(afterBin);
    // Stop before CLI flags (" -..."), path args (" /...", " ./...", " .."), or standalone " ."
    const argMatch = /\s+(?:-|\/|\.(?:\/|\s|$))/.exec(tail);
    const binName = (argMatch ? tail.slice(0, argMatch.index) : tail).trim();
    return `${command.slice(0, afterBin)}${binName}`;
  }

  const appContentsMarker = '.app/Contents/';
  const appIdx = command.indexOf(appContentsMarker);
  if (appIdx !== -1) {
    const tail = command.slice(appIdx + appContentsMarker.length);
    const argMatch = /\s+(?:-|\/|\.(?:\/|\s|$))/.exec(tail);
    const relPath = (argMatch ? tail.slice(0, argMatch.index) : tail).trim();
    return `${command.slice(0, appIdx + appContentsMarker.length)}${relPath}`;
  }

  const firstSpace = command.indexOf(' ');
  const token = firstSpace !== -1 ? command.slice(0, firstSpace) : command;
  return token.startsWith('/') ? token : '';
}

/**
 * Resolves a macOS process's human-readable name from its owning `.app` bundle's `Info.plist`
 * (`CFBundleDisplayName` / `CFBundleName`), falling back to the `.app` bundle folder name or
 * executable basename — without hardcoded app/runtime name lists.
 */
export function resolveDarwinDisplayName(
  execPath: string,
  command: string,
  pid: number,
  lookupBundleDisplayName?: (appBundlePath: string) => string | undefined
): string {
  const inspect = execPath || command;
  const owningBundlePath = extractOwningAppBundlePath(inspect);

  if (owningBundlePath) {
    const folderMatch = /\/([^/]+)\.app$/i.exec(owningBundlePath);
    const folderName = folderMatch ? folderMatch[1] : '';
    const plistName = lookupBundleDisplayName?.(owningBundlePath);
    const resolvedName = plistName || folderName;

    if (resolvedName) {
      // Structural context when running a dev app directly from <project>/node_modules/electron/
      const devProjMatch = /\/([^/]+)\/node_modules\/electron\//i.exec(owningBundlePath);
      if (devProjMatch) {
        return `${resolvedName} (${devProjMatch[1]})`;
      }
      return resolvedName;
    }
  }

  if (execPath) {
    const parts = execPath.split('/');
    const base = parts[parts.length - 1];
    if (base) return base;
  }
  if (command) {
    const first = command.split(/\s+/)[0];
    const base = first.split('/').pop();
    if (base) return base;
  }
  return pid === 0 ? 'kernel_task' : `PID ${pid}`;
}

function parseUnixState(code: string): ProcessState {
  const ch = code.charAt(0).toUpperCase();
  switch (ch) {
    case 'R':
      return 'running';
    case 'U':
    case 'D':
      return 'uninterruptible';
    case 'S':
    case 'I':
      return 'sleeping';
    case 'T':
      return 'stopped';
    case 'Z':
      return 'zombie';
    default:
      return 'unknown';
  }
}

function parseTopSize(raw: string): number {
  const cleaned = raw.replace(/[+-]$/, '');
  const m = /^([0-9.]+)([BKMGTP]?)$/i.exec(cleaned);
  if (!m) return 0;
  return parseSizeUnit(Number(m[1]), m[2]);
}

function parseSizeUnit(value: number, unit: string): number {
  if (!Number.isFinite(value)) return 0;
  switch (unit.toUpperCase()) {
    case 'T':
      return value * 1024 * 1024 * 1024 * 1024;
    case 'G':
      return value * 1024 * 1024 * 1024;
    case 'M':
      return value * 1024 * 1024;
    case 'K':
      return value * 1024;
    default:
      return value;
  }
}
