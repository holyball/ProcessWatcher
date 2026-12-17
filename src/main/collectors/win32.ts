import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import os from 'node:os';
import type {
  MemoryPressureLevel,
  ProcessSample,
  SystemSnapshot
} from '../../shared/types';
import { computeSystemLagScore, severityFromScore } from '../../shared/scoring';
import { readNodeCPUDeltas, type CPUTickSnapshot } from './cpuDelta';

const execFileAsync = promisify(execFile);

interface WinPowerShellPayload {
  swapUsedBytes: number;
  swapTotalBytes: number;
  processes: Array<{
    pid: number;
    ppid: number;
    name: string;
    path: string;
    cmd: string;
    threads: number;
    cpu: number;
    privMem: number;
    rss: number;
    ioRead: number;
    ioWrite: number;
    pageFaults: number;
  }>;
}

const WIN_QUERY_SCRIPT = `
$ErrorActionPreference = 'SilentlyContinue'
$perfMap = @{}
Get-CimInstance Win32_PerfFormattedData_PerfProc_Process | ForEach-Object {
  if ($_.IDProcess -ne $null) { $perfMap[[int]$_.IDProcess] = $_ }
}
$pf = Get-CimInstance Win32_PageFileUsage
$swapUsed = 0; $swapTotal = 0
foreach ($p in $pf) {
  $swapUsed += ([double]$p.CurrentUsage * 1048576)
  $swapTotal += ([double]$p.AllocatedBaseSize * 1048576)
}
$list = Get-CimInstance Win32_Process | ForEach-Object {
  $pidVal = [int]$_.ProcessId
  $perf = $perfMap[$pidVal]
  [PSCustomObject]@{
    pid = $pidVal
    ppid = [int]$_.ParentProcessId
    name = [string]$_.Name
    path = [string]$_.ExecutablePath
    cmd = [string]$_.CommandLine
    threads = [int]$_.ThreadCount
    cpu = if ($perf) { [double]$perf.PercentProcessorTime } else { 0 }
    privMem = if ($perf) { [double]$perf.WorkingSetPrivate } else { [double]$_.WorkingSetSize }
    rss = if ($perf) { [double]$perf.WorkingSet } else { [double]$_.WorkingSetSize }
    ioRead = if ($perf) { [double]$perf.IOReadBytesPersec } else { 0 }
    ioWrite = if ($perf) { [double]$perf.IOWriteBytesPersec } else { 0 }
    pageFaults = if ($perf) { [double]$perf.PageFaultsPersec } else { 0 }
  }
}
[PSCustomObject]@{
  swapUsedBytes = $swapUsed
  swapTotalBytes = $swapTotal
  processes = @($list)
} | ConvertTo-Json -Compress -Depth 4
`;

export class Win32Collector {
  private prevCPUTicks: CPUTickSnapshot | null = null;
  private logicalCores = Math.max(1, os.cpus().length);

  async collect(): Promise<{ system: SystemSnapshot; processes: ProcessSample[] }> {
    const now = Date.now();
    const cpu = readNodeCPUDeltas(this.prevCPUTicks);
    this.prevCPUTicks = cpu.nextSnapshot;

    const payload = await this.queryWindowsCIM();

    let totalDiskRead = 0;
    let totalDiskWrite = 0;

    const processes: ProcessSample[] = (payload?.processes ?? []).map((p) => {
      const readRate = Math.max(0, p.ioRead || 0);
      const writeRate = Math.max(0, p.ioWrite || 0);
      totalDiskRead += readRate;
      totalDiskWrite += writeRate;

      const isSystem =
        p.pid === 0 ||
        p.pid === 4 ||
        /^C:\\Windows\\System32/i.test(p.path || '') ||
        p.name === 'System' ||
        p.name === 'System Idle Process';

      return {
        pid: p.pid,
        ppid: p.ppid,
        user: isSystem ? 'SYSTEM' : os.userInfo().username,
        name: p.name || `PID ${p.pid}`,
        command: p.cmd || p.path || p.name,
        executablePath: p.path || '',
        state: p.cpu > 0.5 ? 'running' : 'sleeping',
        isSystemProcess: isSystem,
        cpuPercent: Math.min(this.logicalCores * 100, Math.max(0, p.cpu || 0)),
        memoryFootprintBytes: Math.max(0, p.privMem || p.rss || 0),
        residentMemoryBytes: Math.max(0, p.rss || 0),
        diskReadBytesPerSec: readRate,
        diskWriteBytesPerSec: writeRate,
        idleWakeupsPerSec: Math.max(0, (p.pageFaults || 0) * 0.25),
        pageInsPerSec: Math.max(0, p.pageFaults || 0),
        threadCount: Math.max(1, p.threads || 1)
      };
    });

    const totalMem = os.totalmem();
    const freeMem = os.freemem();
    const usedMem = Math.max(0, totalMem - freeMem);
    const memoryUsedRatio = totalMem > 0 ? usedMem / totalMem : 0;
    const swapUsed = payload?.swapUsedBytes ?? 0;
    const swapTotal = payload?.swapTotalBytes ?? 0;

    let pressure: MemoryPressureLevel = 'normal';
    if (memoryUsedRatio >= 0.90 || swapUsed > 4 * 1_073_741_824) pressure = 'critical';
    else if (memoryUsedRatio >= 0.78 || swapUsed > 1.5 * 1_073_741_824) pressure = 'warning';

    const systemLagScore = computeSystemLagScore({
      cpuTotalPercent: cpu.totalPercent,
      memoryUsedRatio,
      memoryPressure: pressure,
      swapUsedBytes: swapUsed,
      loadAverage1m: 0,
      logicalCoreCount: this.logicalCores,
      totalDiskReadBytesPerSec: totalDiskRead,
      totalDiskWriteBytesPerSec: totalDiskWrite
    });

    const system: SystemSnapshot = {
      timestamp: now,
      platform: 'win32',
      hostname: os.hostname(),
      osRelease: os.release(),
      logicalCoreCount: this.logicalCores,
      physicalCoreCount: this.logicalCores,
      cpuUserPercent: cpu.userPercent,
      cpuSystemPercent: cpu.systemPercent,
      cpuIdlePercent: cpu.idlePercent,
      cpuTotalPercent: cpu.totalPercent,
      totalMemoryBytes: totalMem,
      usedMemoryBytes: usedMem,
      activeMemoryBytes: usedMem,
      wiredMemoryBytes: 0,
      compressedMemoryBytes: 0,
      freeMemoryBytes: freeMem,
      swapUsedBytes: swapUsed,
      swapTotalBytes: swapTotal,
      memoryUsedRatio,
      memoryPressure: pressure,
      loadAverage1m: 0,
      loadAverage5m: 0,
      loadAverage15m: 0,
      totalDiskReadBytesPerSec: totalDiskRead,
      totalDiskWriteBytesPerSec: totalDiskWrite,
      processCount: processes.length,
      systemLagScore,
      severity: severityFromScore(systemLagScore)
    };

    return { system, processes };
  }

  private async queryWindowsCIM(): Promise<WinPowerShellPayload | null> {
    try {
      const { stdout } = await execFileAsync(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', WIN_QUERY_SCRIPT],
        { timeout: 6000, maxBuffer: 24 * 1024 * 1024 }
      );
      return JSON.parse(stdout) as WinPowerShellPayload;
    } catch {
      return null;
    }
  }
}
