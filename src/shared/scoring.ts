import type {
  ImpactBreakdown,
  ImpactDimension,
  ImpactWeights,
  LagSeverity,
  MemoryPressureLevel,
  ProcessSample,
  ProcessState,
  ScoringPreset,
  SystemSnapshot
} from './types';

export const PRESET_WEIGHTS: Record<Exclude<ScoringPreset, 'adaptive' | 'custom'>, ImpactWeights> = {
  balanced: { cpu: 0.45, memory: 0.30, diskIO: 0.15, responsiveness: 0.10 },
  cpuFocus: { cpu: 0.65, memory: 0.15, diskIO: 0.10, responsiveness: 0.10 },
  memoryFocus: { cpu: 0.25, memory: 0.55, diskIO: 0.10, responsiveness: 0.10 },
  ioFocus: { cpu: 0.25, memory: 0.20, diskIO: 0.45, responsiveness: 0.10 }
};

export interface PresetMeta {
  id: ScoringPreset;
  label: string;
  description: string;
}

export const SCORING_PRESETS: PresetMeta[] = [
  {
    id: 'adaptive',
    label: '智能自适应',
    description: '根据系统当前内存压力、Swap 与 CPU 负载自动调节各维度权重，最贴近真实卡顿体感'
  },
  {
    id: 'balanced',
    label: '均衡模式',
    description: 'CPU 45% · 内存 30% · 磁盘 I/O 15% · 唤醒与线程 10%'
  },
  {
    id: 'cpuFocus',
    label: 'CPU 敏感',
    description: '优先定位高 CPU 占用、风扇狂转或主线程阻塞进程'
  },
  {
    id: 'memoryFocus',
    label: '内存紧张',
    description: '优先定位内存泄漏、大量 Swap / 分页交换引发的切换卡顿'
  },
  {
    id: 'ioFocus',
    label: '磁盘密集',
    description: '优先定位索引构建、备份或高频磁盘写入引发的 I/O 阻塞'
  },
  {
    id: 'custom',
    label: '自定义权重',
    description: '通过下方滑块自由分配四个维度的计算权重'
  }
];

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function normalizeWeights(weights: ImpactWeights): ImpactWeights {
  const cpu = Math.max(0, weights.cpu);
  const memory = Math.max(0, weights.memory);
  const diskIO = Math.max(0, weights.diskIO);
  const responsiveness = Math.max(0, weights.responsiveness);
  const sum = cpu + memory + diskIO + responsiveness;
  if (sum <= 0.0001) {
    return { ...PRESET_WEIGHTS.balanced };
  }
  return {
    cpu: cpu / sum,
    memory: memory / sum,
    diskIO: diskIO / sum,
    responsiveness: responsiveness / sum
  };
}

export function severityFromScore(score: number): LagSeverity {
  if (score < 20) return 'low';
  if (score < 45) return 'moderate';
  if (score < 70) return 'high';
  return 'critical';
}

export function severityLabel(severity: LagSeverity): string {
  switch (severity) {
    case 'low':
      return '流畅';
    case 'moderate':
      return '轻微负载';
    case 'high':
      return '明显卡顿';
    case 'critical':
      return '严重卡顿';
  }
}

export function memoryPressureLabel(level: MemoryPressureLevel): string {
  switch (level) {
    case 'normal':
      return '正常';
    case 'warning':
      return '警告';
    case 'critical':
      return '危急';
    case 'unknown':
      return '未知';
  }
}

export function dimensionLabel(dim: ImpactDimension): string {
  switch (dim) {
    case 'cpu':
      return 'CPU';
    case 'memory':
      return '内存';
    case 'diskIO':
      return '磁盘 I/O';
    case 'responsiveness':
      return '唤醒与线程';
  }
}

export function dimensionShortTag(dim: ImpactDimension): string {
  switch (dim) {
    case 'cpu':
      return 'CPU';
    case 'memory':
      return '内存';
    case 'diskIO':
      return 'I/O';
    case 'responsiveness':
      return '唤醒';
  }
}

export function resolveEffectiveWeights(
  preset: ScoringPreset,
  customWeights: ImpactWeights,
  system: SystemSnapshot
): ImpactWeights {
  if (preset === 'custom') {
    return normalizeWeights(customWeights);
  }
  if (preset !== 'adaptive') {
    return normalizeWeights(PRESET_WEIGHTS[preset]);
  }

  const swapGB = system.swapUsedBytes / 1_073_741_824;
  const totalDiskMBps =
    (system.totalDiskReadBytesPerSec + system.totalDiskWriteBytesPerSec) / 1_048_576;

  if (system.memoryPressure === 'critical' || swapGB >= 4.0) {
    return normalizeWeights({ cpu: 0.30, memory: 0.48, diskIO: 0.14, responsiveness: 0.08 });
  }
  if (
    system.memoryPressure === 'warning' ||
    system.memoryUsedRatio >= 0.82 ||
    swapGB >= 1.5
  ) {
    return normalizeWeights({ cpu: 0.36, memory: 0.40, diskIO: 0.15, responsiveness: 0.09 });
  }
  if (
    system.cpuTotalPercent >= 70.0 ||
    system.loadAverage1m >= Math.max(1, system.logicalCoreCount) * 1.1
  ) {
    return normalizeWeights({ cpu: 0.58, memory: 0.20, diskIO: 0.12, responsiveness: 0.10 });
  }
  if (totalDiskMBps >= 120.0) {
    return normalizeWeights({ cpu: 0.35, memory: 0.23, diskIO: 0.32, responsiveness: 0.10 });
  }
  return normalizeWeights(PRESET_WEIGHTS.balanced);
}

export interface RawScoreInput {
  cpuPercent: number;
  memoryBytes: number;
  diskReadBytesPerSec: number;
  diskWriteBytesPerSec: number;
  idleWakeupsPerSec: number;
  pageInsPerSec: number;
  threadCount: number;
  state: ProcessState;
}

function pressureMultiplierFor(
  pressure: MemoryPressureLevel,
  memoryUsedRatio: number,
  swapGB: number,
  preset: ScoringPreset
): number {
  let mult: number;
  switch (pressure) {
    case 'normal':
      if (memoryUsedRatio > 0.80 || swapGB > 1.0) {
        mult = 1.05;
      } else if (memoryUsedRatio > 0.65) {
        mult = 0.85;
      } else {
        mult = 0.70;
      }
      break;
    case 'warning':
      mult = 1.35;
      break;
    case 'critical':
      mult = 1.70;
      break;
    default:
      mult = memoryUsedRatio > 0.85 ? 1.30 : memoryUsedRatio > 0.70 ? 1.0 : 0.80;
      break;
  }

  if (preset === 'memoryFocus') {
    mult = Math.max(1.05, mult);
  }
  return mult;
}

export function computeImpactBreakdown(
  input: RawScoreInput,
  system: SystemSnapshot,
  preset: ScoringPreset,
  customWeights: ImpactWeights
): ImpactBreakdown {
  const weights = resolveEffectiveWeights(preset, customWeights, system);
  const cores = Math.max(1, system.logicalCoreCount);

  // 1. CPU contention score (0..100)
  const safeCPU = Math.max(0, input.cpuPercent);
  const systemCPUShare = safeCPU / cores;
  const systemCurve = 100 * (1 - Math.exp(-systemCPUShare / 22));
  const singleCoreCurve = 100 * (1 - Math.exp(-safeCPU / 110));
  const cpuScore = clamp(0.65 * systemCurve + 0.35 * singleCoreCurve, 0, 100);

  // 2. Memory pressure impact score (0..100)
  const totalRAM = Math.max(1, system.totalMemoryBytes);
  const memPercent = (Math.max(0, input.memoryBytes) / totalRAM) * 100;
  const footprintCurve = 100 * (1 - Math.exp(-memPercent / 13));
  const pageInCurve = 100 * (1 - Math.exp(-Math.max(0, input.pageInsPerSec) / 60));
  const swapGB = system.swapUsedBytes / 1_073_741_824;
  const pressureMult = pressureMultiplierFor(
    system.memoryPressure,
    system.memoryUsedRatio,
    swapGB,
    preset
  );
  const memoryScore = clamp((0.82 * footprintCurve + 0.18 * pageInCurve) * pressureMult, 0, 100);

  // 3. Disk I/O saturation score (0..100)
  const readMBps = Math.max(0, input.diskReadBytesPerSec) / 1_048_576;
  const writeMBps = Math.max(0, input.diskWriteBytesPerSec) / 1_048_576;
  const effectiveMBps = readMBps + 1.25 * writeMBps;
  const uninterruptibleBonus = input.state === 'uninterruptible' ? 18 : 0;
  const diskIOScore = clamp(100 * (1 - Math.exp(-effectiveMBps / 55)) + uninterruptibleBonus, 0, 100);

  // 4. Responsiveness / Wakeups & Thread explosion score (0..100)
  const wakeupCurve = 100 * (1 - Math.exp(-Math.max(0, input.idleWakeupsPerSec) / 320));
  const excessThreads = Math.max(0, input.threadCount - 32);
  const threadCurve = 100 * (1 - Math.exp(-excessThreads / 110));
  const responsivenessScore = clamp(0.70 * wakeupCurve + 0.30 * threadCurve, 0, 100);

  // 5. Weighted mean (65%) + Peak bottleneck (35%)
  const weightedMean =
    weights.cpu * cpuScore +
    weights.memory * memoryScore +
    weights.diskIO * diskIOScore +
    weights.responsiveness * responsivenessScore;
  const peakBottleneck = Math.max(cpuScore, memoryScore, diskIOScore, responsivenessScore);
  const totalScore = clamp(0.65 * weightedMean + 0.35 * peakBottleneck, 0, 100);

  const ranked: Array<[ImpactDimension, number]> = [
    ['cpu', cpuScore * (0.5 + weights.cpu)],
    ['memory', memoryScore * (0.5 + weights.memory)],
    ['diskIO', diskIOScore * (0.5 + weights.diskIO)],
    ['responsiveness', responsivenessScore * (0.5 + weights.responsiveness)]
  ];
  ranked.sort((a, b) => b[1] - a[1]);

  return {
    cpuScore,
    memoryScore,
    diskIOScore,
    responsivenessScore,
    effectiveWeights: weights,
    weightedMean,
    peakBottleneck,
    totalScore,
    dominantDimension: ranked[0][0],
    severity: severityFromScore(totalScore)
  };
}

export function scoreProcessSample(
  sample: ProcessSample,
  system: SystemSnapshot,
  preset: ScoringPreset,
  customWeights: ImpactWeights
): ImpactBreakdown {
  return computeImpactBreakdown(
    {
      cpuPercent: sample.cpuPercent,
      memoryBytes: sample.memoryFootprintBytes,
      diskReadBytesPerSec: sample.diskReadBytesPerSec,
      diskWriteBytesPerSec: sample.diskWriteBytesPerSec,
      idleWakeupsPerSec: sample.idleWakeupsPerSec,
      pageInsPerSec: sample.pageInsPerSec,
      threadCount: sample.threadCount,
      state: sample.state
    },
    system,
    preset,
    customWeights
  );
}

export function computeSystemLagScore(params: {
  cpuTotalPercent: number;
  memoryUsedRatio: number;
  memoryPressure: MemoryPressureLevel;
  swapUsedBytes: number;
  loadAverage1m: number;
  logicalCoreCount: number;
  totalDiskReadBytesPerSec: number;
  totalDiskWriteBytesPerSec: number;
}): number {
  const cpuLag = 100 * (1 - Math.exp(-clamp(params.cpuTotalPercent, 0, 100) / 45));

  let memLag = 100 * (1 - Math.exp(-Math.max(0, params.memoryUsedRatio - 0.35) / 0.32));
  if (params.memoryPressure === 'warning') memLag = Math.max(memLag, 58);
  if (params.memoryPressure === 'critical') memLag = Math.max(memLag, 88);

  const swapGB = params.swapUsedBytes / 1_073_741_824;
  if (swapGB > 0.5) {
    memLag = Math.min(100, memLag + Math.min(25, swapGB * 4.5));
  }

  const loadPerCore = params.loadAverage1m / Math.max(1, params.logicalCoreCount);
  const loadLag =
    params.loadAverage1m > 0
      ? 100 * (1 - Math.exp(-Math.max(0, loadPerCore - 0.3) / 1.1))
      : cpuLag * 0.6;

  const diskMBps =
    (params.totalDiskReadBytesPerSec + 1.2 * params.totalDiskWriteBytesPerSec) / 1_048_576;
  const ioLag = 100 * (1 - Math.exp(-diskMBps / 120));

  const weighted = 0.40 * cpuLag + 0.35 * memLag + 0.15 * loadLag + 0.10 * ioLag;
  const peak = Math.max(cpuLag, memLag, loadLag, ioLag);
  return clamp(0.65 * weighted + 0.35 * peak, 0, 100);
}
