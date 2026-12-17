import fs from 'node:fs/promises';
import os from 'node:os';
import type {
  MemoryPressureLevel,
  ProcessSample,
  ProcessState,
  SystemSnapshot
} from '../../shared/types';
import { computeSystemLagScore, severityFromScore } from '../../shared/scoring';
import { readNodeCPUDeltas, type CPUTickSnapshot } from './cpuDelta';

interface PrevLinuxProc {
  cpuTicks: number;
  readBytes: number;
  writeBytes: number;
  ctxtSwitches: number;
  majFlt: number;
  timestamp: number;
}

const LINUX_CLK_TCK = 100;

export class LinuxCollector {
  private prevCPUTicks: CPUTickSnapshot | null = null;
  private prevProcs = new Map<number, PrevLinuxProc>();
  private logicalCores = Math.max(1, os.cpus().length);

  async collect(): Promise<{ system: SystemSnapshot; processes: ProcessSample[] }> {
    const now = Date.now();
    const cpu = readNodeCPUDeltas(this.prevCPUTicks);
    this.prevCPUTicks = cpu.nextSnapshot;

    const [memInfo, pressure, procEntries] = await Promise.all([
      this.readMemInfo(),
      this.readMemoryPSI(),
      this.readProcProcesses(now)
    ]);

    let totalDiskRead = 0;
    let totalDiskWrite = 0;
    for (const p of procEntries) {
      totalDiskRead += p.diskReadBytesPerSec;
      totalDiskWrite += p.diskWriteBytesPerSec;
    }

    const totalMem = memInfo.totalBytes || os.totalmem();
    const usedMem = Math.max(0, totalMem - memInfo.availableBytes);
    const memoryUsedRatio = totalMem > 0 ? usedMem / totalMem : 0;

    let resolvedPressure = pressure;
    if (resolvedPressure === 'unknown') {
      if (memoryUsedRatio >= 0.90) resolvedPressure = 'critical';
      else if (memoryUsedRatio >= 0.78) resolvedPressure = 'warning';
      else resolvedPressure = 'normal';
    }

    const [load1, load5, load15] = os.loadavg();
    const systemLagScore = computeSystemLagScore({
      cpuTotalPercent: cpu.totalPercent,
      memoryUsedRatio,
      memoryPressure: resolvedPressure,
      swapUsedBytes: memInfo.swapUsedBytes,
      loadAverage1m: load1,
      logicalCoreCount: this.logicalCores,
      totalDiskReadBytesPerSec: totalDiskRead,
      totalDiskWriteBytesPerSec: totalDiskWrite
    });

    const system: SystemSnapshot = {
      timestamp: now,
      platform: 'linux',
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
      activeMemoryBytes: memInfo.activeBytes,
      wiredMemoryBytes: 0,
      compressedMemoryBytes: 0,
      freeMemoryBytes: memInfo.freeBytes,
      swapUsedBytes: memInfo.swapUsedBytes,
      swapTotalBytes: memInfo.swapTotalBytes,
      memoryUsedRatio,
      memoryPressure: resolvedPressure,
      loadAverage1m: load1,
      loadAverage5m: load5,
      loadAverage15m: load15,
      totalDiskReadBytesPerSec: totalDiskRead,
      totalDiskWriteBytesPerSec: totalDiskWrite,
      processCount: procEntries.length,
      systemLagScore,
      severity: severityFromScore(systemLagScore)
    };

    return { system, processes: procEntries };
  }

  private async readMemInfo(): Promise<{
    totalBytes: number;
    availableBytes: number;
    activeBytes: number;
    freeBytes: number;
    swapTotalBytes: number;
    swapUsedBytes: number;
  }> {
    try {
      const content = await fs.readFile('/proc/meminfo', 'utf8');
      const map = new Map<string, number>();
      for (const line of content.split('\n')) {
        const m = /^(\w+):\s+(\d+)/.exec(line);
        if (m) map.set(m[1], Number.parseInt(m[2], 10) * 1024);
      }
      const total = map.get('MemTotal') ?? os.totalmem();
      const free = map.get('MemFree') ?? os.freemem();
      const available = map.get('MemAvailable') ?? free;
      const active = map.get('Active') ?? Math.max(0, total - available);
      const swapTotal = map.get('SwapTotal') ?? 0;
      const swapFree = map.get('SwapFree') ?? swapTotal;
      return {
        totalBytes: total,
        availableBytes: available,
        activeBytes: active,
        freeBytes: free,
        swapTotalBytes: swapTotal,
        swapUsedBytes: Math.max(0, swapTotal - swapFree)
      };
    } catch {
      const total = os.totalmem();
      const free = os.freemem();
      return {
        totalBytes: total,
        availableBytes: free,
        activeBytes: total - free,
        freeBytes: free,
        swapTotalBytes: 0,
        swapUsedBytes: 0
      };
    }
  }

  private async readMemoryPSI(): Promise<MemoryPressureLevel> {
    try {
      const content = await fs.readFile('/proc/pressure/memory', 'utf8');
      const someMatch = /some\s+avg10=([0-9.]+)/.exec(content);
      const fullMatch = /full\s+avg10=([0-9.]+)/.exec(content);
      const some10 = someMatch ? Number.parseFloat(someMatch[1]) : 0;
      const full10 = fullMatch ? Number.parseFloat(fullMatch[1]) : 0;
      if (full10 >= 10 || some10 >= 30) return 'critical';
      if (full10 >= 2 || some10 >= 10) return 'warning';
      return 'normal';
    } catch {
      return 'unknown';
    }
  }

  private async readProcProcesses(now: number): Promise<ProcessSample[]> {
    let entries: string[];
    try {
      entries = await fs.readdir('/proc');
    } catch {
      return [];
    }

    const pids = entries
      .filter((e) => /^\d+$/.test(e))
      .map((e) => Number.parseInt(e, 10));

    const activeSet = new Set(pids);
    const results: ProcessSample[] = [];

    await Promise.all(
      pids.map(async (pid) => {
        try {
          const statRaw = await fs.readFile(`/proc/${pid}/stat`, 'utf8');
          const rparen = statRaw.lastIndexOf(')');
          const lparen = statRaw.indexOf('(');
          if (lparen === -1 || rparen === -1) return;

          const comm = statRaw.slice(lparen + 1, rparen);
          const rest = statRaw.slice(rparen + 2).split(/\s+/);
          if (rest.length < 22) return;

          const stateChar = rest[0];
          const ppid = Number.parseInt(rest[1], 10) || 0;
          const majFlt = Number.parseInt(rest[9], 10) || 0;
          const utime = Number.parseInt(rest[11], 10) || 0;
          const stime = Number.parseInt(rest[12], 10) || 0;
          const numThreads = Number.parseInt(rest[17], 10) || 1;
          const rssPages = Number.parseInt(rest[21], 10) || 0;
          const rssBytes = rssPages * 4096;

          const [statusRaw, ioRaw, cmdRaw, exePath, cgroupRaw] = await Promise.all([
            fs.readFile(`/proc/${pid}/status`, 'utf8').catch(() => ''),
            fs.readFile(`/proc/${pid}/io`, 'utf8').catch(() => ''),
            fs.readFile(`/proc/${pid}/cmdline`, 'utf8').catch(() => ''),
            fs.readlink(`/proc/${pid}/exe`).catch(() => ''),
            fs.readFile(`/proc/${pid}/cgroup`, 'utf8').catch(() => '')
          ]);

          let uid = 0;
          let ctxtSwitches = 0;
          let vmRssBytes = rssBytes;
          if (statusRaw) {
            const uidM = /^Uid:\s+(\d+)/m.exec(statusRaw);
            if (uidM) uid = Number.parseInt(uidM[1], 10);
            const rssM = /^VmRSS:\s+(\d+)/m.exec(statusRaw);
            if (rssM) vmRssBytes = Number.parseInt(rssM[1], 10) * 1024;
            const volM = /^voluntary_ctxt_switches:\s+(\d+)/m.exec(statusRaw);
            const nonVolM = /^nonvoluntary_ctxt_switches:\s+(\d+)/m.exec(statusRaw);
            ctxtSwitches =
              (volM ? Number.parseInt(volM[1], 10) : 0) +
              (nonVolM ? Number.parseInt(nonVolM[1], 10) : 0);
          }

          let readBytes = 0;
          let writeBytes = 0;
          if (ioRaw) {
            const rM = /^read_bytes:\s+(\d+)/m.exec(ioRaw);
            const wM = /^write_bytes:\s+(\d+)/m.exec(ioRaw);
            if (rM) readBytes = Number.parseInt(rM[1], 10);
            if (wM) writeBytes = Number.parseInt(wM[1], 10);
          }

          const totalTicks = utime + stime;
          let cpuPercent = 0;
          let diskReadRate = 0;
          let diskWriteRate = 0;
          let wakeupsRate = 0;
          let pageInsRate = 0;

          const prev = this.prevProcs.get(pid);
          if (prev && now > prev.timestamp) {
            const dtSec = (now - prev.timestamp) / 1000;
            if (dtSec >= 0.1) {
              if (totalTicks >= prev.cpuTicks) {
                cpuPercent = Math.min(
                  this.logicalCores * 100,
                  ((totalTicks - prev.cpuTicks) / LINUX_CLK_TCK / dtSec) * 100
                );
              }
              if (readBytes >= prev.readBytes) {
                diskReadRate = (readBytes - prev.readBytes) / dtSec;
              }
              if (writeBytes >= prev.writeBytes) {
                diskWriteRate = (writeBytes - prev.writeBytes) / dtSec;
              }
              if (ctxtSwitches >= prev.ctxtSwitches) {
                wakeupsRate = (ctxtSwitches - prev.ctxtSwitches) / dtSec;
              }
              if (majFlt >= prev.majFlt) {
                pageInsRate = (majFlt - prev.majFlt) / dtSec;
              }
            }
          }

          this.prevProcs.set(pid, {
            cpuTicks: totalTicks,
            readBytes,
            writeBytes,
            ctxtSwitches,
            majFlt,
            timestamp: now
          });

          const command = cmdRaw.replace(/\0/g, ' ').trim() || comm;
          const managedByInit = cgroupRaw ? isSystemdServiceCgroup(cgroupRaw) : undefined;
          results.push({
            pid,
            ppid,
            user: uid === 0 ? 'root' : `uid:${uid}`,
            name: comm,
            command,
            executablePath: exePath,
            managedByInit,
            state: mapLinuxState(stateChar),
            isSystemProcess: uid === 0 || uid < 1000,
            cpuPercent,
            memoryFootprintBytes: vmRssBytes,
            residentMemoryBytes: vmRssBytes,
            diskReadBytesPerSec: diskReadRate,
            diskWriteBytesPerSec: diskWriteRate,
            idleWakeupsPerSec: wakeupsRate,
            pageInsPerSec: pageInsRate,
            threadCount: Math.max(1, numThreads)
          });
        } catch {
          // Process exited mid-read
        }
      })
    );

    for (const pid of this.prevProcs.keys()) {
      if (!activeSet.has(pid)) this.prevProcs.delete(pid);
    }

    return results;
  }
}

export function isSystemdServiceCgroup(cgroupContent: string): boolean {
  return /\.service(\/|$|\s)/i.test(cgroupContent);
}

function mapLinuxState(ch: string): ProcessState {
  switch (ch) {
    case 'R':
      return 'running';
    case 'D':
      return 'uninterruptible';
    case 'S':
    case 'I':
      return 'sleeping';
    case 'T':
    case 't':
      return 'stopped';
    case 'Z':
      return 'zombie';
    default:
      return 'unknown';
  }
}
