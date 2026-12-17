import type {
  HistoryWindowSeconds,
  MemoryPressureLevel,
  MonitorPayload,
  ProcessSample,
  SystemSnapshot
} from './types';
import { computeSystemLagScore, severityFromScore } from './scoring';

export const HISTORY_WINDOW_OPTIONS: Array<{ seconds: HistoryWindowSeconds; label: string }> = [
  { seconds: 0, label: '实时' },
  { seconds: 15, label: '15秒' },
  { seconds: 30, label: '30秒' },
  { seconds: 60, label: '1分钟' },
  { seconds: 180, label: '3分钟' }
];

const MAX_RETENTION_MS = 185_000;

interface StoredRawSnapshot {
  timestamp: number;
  system: SystemSnapshot;
  processByPid: Map<number, ProcessSample>;
}

function pressureToNumeric(level: MemoryPressureLevel): number {
  switch (level) {
    case 'critical':
      return 3;
    case 'warning':
      return 2;
    case 'normal':
      return 1;
    default:
      return 0;
  }
}

function numericToPressure(val: number): MemoryPressureLevel {
  if (val >= 2.55) return 'critical';
  if (val >= 1.55) return 'warning';
  if (val >= 0.5) return 'normal';
  return 'unknown';
}

/**
 * Computes time-decayed weighted mean: newer samples receive exponentially higher weight
 * so the metric responds smoothly while filtering out single-tick noise.
 */
function timeDecayedMean(
  entries: Array<{ value: number; ageMs: number }>,
  tauMs: number
): number {
  if (entries.length === 0) return 0;
  let weightedSum = 0;
  let weightTotal = 0;
  for (const e of entries) {
    const w = Math.exp(-Math.max(0, e.ageMs) / Math.max(1000, tauMs));
    weightedSum += e.value * w;
    weightTotal += w;
  }
  return weightTotal > 0 ? weightedSum / weightTotal : 0;
}

/**
 * Computes the P-th percentile (e.g. 0.90 for P90) of a numeric array.
 */
function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  if (values.length === 1) return values[0];
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor((sorted.length - 1) * p)));
  return sorted[idx];
}

/**
 * Blends 75% time-decayed mean + 25% P90:
 * - Suppresses isolated single-tick spikes (neither mean nor P90 jumps much for 1 blip)
 * - Preserves sustained load and recurring micro-stutters (both mean and P90 stay elevated)
 */
function sustainedMetric(
  entries: Array<{ value: number; ageMs: number }>,
  tauMs: number
): number {
  if (entries.length === 0) return 0;
  if (entries.length === 1) return entries[0].value;
  const mean = timeDecayedMean(entries, tauMs);
  // Only apply P90 burst blend once we have at least 4 samples so 1 blip in 2 samples doesn't dominate
  if (entries.length < 4) {
    return mean;
  }
  const p90 = percentile(
    entries.map((e) => e.value),
    0.9
  );
  return 0.75 * mean + 0.25 * p90;
}

/**
 * Maintains a rolling buffer of raw OS snapshots (up to 3 minutes) and produces
 * time-windowed smoothed `SystemSnapshot` and `ProcessSample[]` on demand.
 * Switching window sizes (0s / 15s / 30s / 60s / 180s) recomputes immediately from retained history.
 */
export class SlidingWindowAggregator {
  private buffer: StoredRawSnapshot[] = [];

  push(raw: MonitorPayload): void {
    const ts = raw.system.timestamp;
    const processByPid = new Map<number, ProcessSample>();
    for (const proc of raw.processes) {
      processByPid.set(proc.pid, proc);
    }

    this.buffer.push({
      timestamp: ts,
      system: raw.system,
      processByPid
    });

    const cutoff = ts - MAX_RETENTION_MS;
    while (this.buffer.length > 1 && this.buffer[0].timestamp < cutoff) {
      this.buffer.shift();
    }
  }

  getLatestRaw(): MonitorPayload | null {
    const latest = this.buffer[this.buffer.length - 1];
    if (!latest) return null;
    return {
      system: latest.system,
      processes: Array.from(latest.processByPid.values())
    };
  }

  aggregate(windowSeconds: HistoryWindowSeconds): MonitorPayload | null {
    const latest = this.buffer[this.buffer.length - 1];
    if (!latest) return null;

    // Realtime mode: return latest raw snapshot tagged with windowSeconds = 0
    if (windowSeconds === 0 || this.buffer.length === 1) {
      return {
        system: {
          ...latest.system,
          windowSeconds,
          windowSampleCount: 1,
          instantCpuTotalPercent: latest.system.cpuTotalPercent,
          instantSystemLagScore: latest.system.systemLagScore
        },
        processes: Array.from(latest.processByPid.values()).map((p) => ({
          ...p,
          instantCpuPercent: p.cpuPercent,
          instantMemoryFootprintBytes: p.memoryFootprintBytes,
          sampleCountInWindow: 1
        }))
      };
    }

    const now = latest.timestamp;
    const windowMs = windowSeconds * 1000;
    const cutoff = now - windowMs;
    const windowSnapshots = this.buffer.filter((s) => s.timestamp >= cutoff);
    if (windowSnapshots.length === 0) {
      windowSnapshots.push(latest);
    }

    const tauMs = windowMs * 0.45;
    const totalWindowSamples = windowSnapshots.length;

    // 1. Aggregate system-level metrics across the time window
    const sysCPUUser = timeDecayedMean(
      windowSnapshots.map((s) => ({ value: s.system.cpuUserPercent, ageMs: now - s.timestamp })),
      tauMs
    );
    const sysCPUSys = timeDecayedMean(
      windowSnapshots.map((s) => ({ value: s.system.cpuSystemPercent, ageMs: now - s.timestamp })),
      tauMs
    );
    const sysCPUTotal = Math.min(
      100,
      sustainedMetric(
        windowSnapshots.map((s) => ({ value: s.system.cpuTotalPercent, ageMs: now - s.timestamp })),
        tauMs
      )
    );
    const sysCPUIdle = Math.max(0, 100 - sysCPUTotal);

    const sysUsedMem = timeDecayedMean(
      windowSnapshots.map((s) => ({ value: s.system.usedMemoryBytes, ageMs: now - s.timestamp })),
      tauMs
    );
    const sysActiveMem = timeDecayedMean(
      windowSnapshots.map((s) => ({ value: s.system.activeMemoryBytes, ageMs: now - s.timestamp })),
      tauMs
    );
    const sysWiredMem = timeDecayedMean(
      windowSnapshots.map((s) => ({ value: s.system.wiredMemoryBytes, ageMs: now - s.timestamp })),
      tauMs
    );
    const sysCompressedMem = timeDecayedMean(
      windowSnapshots.map((s) => ({
        value: s.system.compressedMemoryBytes,
        ageMs: now - s.timestamp
      })),
      tauMs
    );
    const sysSwapUsed = timeDecayedMean(
      windowSnapshots.map((s) => ({ value: s.system.swapUsedBytes, ageMs: now - s.timestamp })),
      tauMs
    );
    const sysDiskRead = sustainedMetric(
      windowSnapshots.map((s) => ({
        value: s.system.totalDiskReadBytesPerSec,
        ageMs: now - s.timestamp
      })),
      tauMs
    );
    const sysDiskWrite = sustainedMetric(
      windowSnapshots.map((s) => ({
        value: s.system.totalDiskWriteBytesPerSec,
        ageMs: now - s.timestamp
      })),
      tauMs
    );

    const pressureEntries = windowSnapshots
      .map((s) => ({
        value: pressureToNumeric(s.system.memoryPressure),
        ageMs: now - s.timestamp
      }))
      .filter((e) => e.value > 0);
    const smoothedPressure =
      pressureEntries.length > 0
        ? numericToPressure(timeDecayedMean(pressureEntries, tauMs))
        : latest.system.memoryPressure;

    const totalMem = latest.system.totalMemoryBytes;
    const memRatio = totalMem > 0 ? Math.min(1, sysUsedMem / totalMem) : latest.system.memoryUsedRatio;

    const windowedLagScore = computeSystemLagScore({
      cpuTotalPercent: sysCPUTotal,
      memoryUsedRatio: memRatio,
      memoryPressure: smoothedPressure,
      swapUsedBytes: sysSwapUsed,
      loadAverage1m: latest.system.loadAverage1m,
      logicalCoreCount: latest.system.logicalCoreCount,
      totalDiskReadBytesPerSec: sysDiskRead,
      totalDiskWriteBytesPerSec: sysDiskWrite
    });

    const system: SystemSnapshot = {
      ...latest.system,
      windowSeconds,
      windowSampleCount: totalWindowSamples,
      cpuUserPercent: sysCPUUser,
      cpuSystemPercent: sysCPUSys,
      cpuIdlePercent: sysCPUIdle,
      cpuTotalPercent: sysCPUTotal,
      instantCpuTotalPercent: latest.system.cpuTotalPercent,
      usedMemoryBytes: Math.round(sysUsedMem),
      activeMemoryBytes: Math.round(sysActiveMem),
      wiredMemoryBytes: Math.round(sysWiredMem),
      compressedMemoryBytes: Math.round(sysCompressedMem),
      swapUsedBytes: Math.round(sysSwapUsed),
      memoryUsedRatio: memRatio,
      memoryPressure: smoothedPressure,
      totalDiskReadBytesPerSec: sysDiskRead,
      totalDiskWriteBytesPerSec: sysDiskWrite,
      systemLagScore: windowedLagScore,
      instantSystemLagScore: latest.system.systemLagScore,
      severity: severityFromScore(windowedLagScore)
    };

    // 2. Aggregate per-process metrics for every currently live PID across its observations in the window
    const processes: ProcessSample[] = [];

    for (const current of latest.processByPid.values()) {
      const pid = current.pid;
      const cpuEntries: Array<{ value: number; ageMs: number }> = [];
      const memEntries: Array<{ value: number; ageMs: number }> = [];
      const rssEntries: Array<{ value: number; ageMs: number }> = [];
      const readEntries: Array<{ value: number; ageMs: number }> = [];
      const writeEntries: Array<{ value: number; ageMs: number }> = [];
      const wakeEntries: Array<{ value: number; ageMs: number }> = [];
      const pageInEntries: Array<{ value: number; ageMs: number }> = [];

      for (const snap of windowSnapshots) {
        const hit = snap.processByPid.get(pid);
        if (!hit) continue;
        const ageMs = now - snap.timestamp;
        cpuEntries.push({ value: hit.cpuPercent, ageMs });
        memEntries.push({ value: hit.memoryFootprintBytes, ageMs });
        rssEntries.push({ value: hit.residentMemoryBytes, ageMs });
        readEntries.push({ value: hit.diskReadBytesPerSec, ageMs });
        writeEntries.push({ value: hit.diskWriteBytesPerSec, ageMs });
        wakeEntries.push({ value: hit.idleWakeupsPerSec, ageMs });
        pageInEntries.push({ value: hit.pageInsPerSec, ageMs });
      }

      // Mild persistence damping for brand-new 1-tick ephemeral processes when window has matured
      const rampSamples = Math.min(4, totalWindowSamples);
      const persistenceFactor =
        rampSamples > 1 && cpuEntries.length < rampSamples
          ? 0.55 + 0.45 * (cpuEntries.length / rampSamples)
          : 1.0;

      const smoothCPU = sustainedMetric(cpuEntries, tauMs) * persistenceFactor;
      const smoothMem = Math.round(timeDecayedMean(memEntries, tauMs));
      const smoothRss = Math.round(timeDecayedMean(rssEntries, tauMs));
      const smoothRead = sustainedMetric(readEntries, tauMs) * persistenceFactor;
      const smoothWrite = sustainedMetric(writeEntries, tauMs) * persistenceFactor;
      const smoothWake = sustainedMetric(wakeEntries, tauMs) * persistenceFactor;
      const smoothPageIns = sustainedMetric(pageInEntries, tauMs) * persistenceFactor;

      processes.push({
        ...current,
        cpuPercent: smoothCPU,
        memoryFootprintBytes: smoothMem,
        residentMemoryBytes: smoothRss,
        diskReadBytesPerSec: smoothRead,
        diskWriteBytesPerSec: smoothWrite,
        idleWakeupsPerSec: smoothWake,
        pageInsPerSec: smoothPageIns,
        instantCpuPercent: current.cpuPercent,
        instantMemoryFootprintBytes: current.memoryFootprintBytes,
        sampleCountInWindow: cpuEntries.length
      });
    }

    return { system, processes };
  }
}
