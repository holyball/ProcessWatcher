import { formatBytes, formatCPU } from './format';
import { collectActiveAppBundles, detectOrphanProcess } from './orphan';
import { computeImpactBreakdown, memoryPressureLabel, scoreProcessSample } from './scoring';
import type {
  ImpactWeights,
  MetricScope,
  ProcessNode,
  ProcessSample,
  ProcessSortKey,
  ScoringPreset,
  SystemSnapshot
} from './types';

export interface TreeBuildResult {
  roots: ProcessNode[];
  nodesByPid: Map<number, ProcessNode>;
  parentByPid: Map<number, number>;
  totalOrphanCount: number;
}

export interface VisibleTreeRow {
  node: ProcessNode;
  depth: number;
  isExpanded: boolean;
  hasVisibleChildren: boolean;
  ancestorHasNextSibling: boolean[];
  isLastSibling: boolean;
}

export function compareProcessNodes(
  lhs: ProcessNode,
  rhs: ProcessNode,
  key: ProcessSortKey,
  scope: MetricScope,
  ascending: boolean
): number {
  let diff = 0;
  switch (key) {
    case 'impactScore': {
      const l = scope === 'subtree' ? lhs.treeImpact.totalScore : lhs.selfImpact.totalScore;
      const r = scope === 'subtree' ? rhs.treeImpact.totalScore : rhs.selfImpact.totalScore;
      diff = r - l;
      break;
    }
    case 'cpu': {
      const l = scope === 'subtree' ? lhs.treeCPUPercent : lhs.sample.cpuPercent;
      const r = scope === 'subtree' ? rhs.treeCPUPercent : rhs.sample.cpuPercent;
      diff = r - l;
      break;
    }
    case 'memory': {
      const l = scope === 'subtree' ? lhs.treeMemoryBytes : lhs.sample.memoryFootprintBytes;
      const r = scope === 'subtree' ? rhs.treeMemoryBytes : rhs.sample.memoryFootprintBytes;
      diff = r - l;
      break;
    }
    case 'diskIO': {
      const l =
        scope === 'subtree'
          ? lhs.treeDiskReadBytesPerSec + lhs.treeDiskWriteBytesPerSec
          : lhs.sample.diskReadBytesPerSec + lhs.sample.diskWriteBytesPerSec;
      const r =
        scope === 'subtree'
          ? rhs.treeDiskReadBytesPerSec + rhs.treeDiskWriteBytesPerSec
          : rhs.sample.diskReadBytesPerSec + rhs.sample.diskWriteBytesPerSec;
      diff = r - l;
      break;
    }
    case 'wakeups': {
      const l = scope === 'subtree' ? lhs.treeWakeupsPerSec : lhs.sample.idleWakeupsPerSec;
      const r = scope === 'subtree' ? rhs.treeWakeupsPerSec : rhs.sample.idleWakeupsPerSec;
      diff = r - l;
      break;
    }
    case 'childCount':
      diff = rhs.descendantCount - lhs.descendantCount;
      break;
    case 'name':
      diff = lhs.sample.name.localeCompare(rhs.sample.name, undefined, { sensitivity: 'base' });
      break;
  }

  if (diff === 0) {
    diff = lhs.sample.pid - rhs.sample.pid;
  }
  return ascending ? -diff : diff;
}

export function buildProcessTree(params: {
  samples: ProcessSample[];
  system: SystemSnapshot;
  preset: ScoringPreset;
  customWeights: ImpactWeights;
  flattenInitRoot?: boolean;
  sortBy?: ProcessSortKey;
  scope?: MetricScope;
  ascending?: boolean;
}): TreeBuildResult {
  const {
    samples,
    system,
    preset,
    customWeights,
    flattenInitRoot = true,
    sortBy = 'impactScore',
    scope = 'subtree',
    ascending = false
  } = params;

  const sampleByPid = new Map<number, ProcessSample>();
  const livePids = new Set<number>();
  for (const s of samples) {
    sampleByPid.set(s.pid, s);
    livePids.add(s.pid);
  }
  const activeAppBundles = collectActiveAppBundles(samples, livePids, system.platform);

  let totalOrphanCount = 0;

  const childrenMap = new Map<number, number[]>();
  const parentByPid = new Map<number, number>();
  const rootPids: number[] = [];

  for (const s of samples) {
    parentByPid.set(s.pid, s.ppid);
    if (s.ppid === s.pid || !sampleByPid.has(s.ppid)) {
      rootPids.push(s.pid);
    } else {
      const list = childrenMap.get(s.ppid);
      if (list) list.push(s.pid);
      else childrenMap.set(s.ppid, [s.pid]);
    }
  }

  const nodesByPid = new Map<number, ProcessNode>();
  const visited = new Set<number>();

  const buildNode = (pid: number, ancestors: Set<number>): ProcessNode | null => {
    const sample = sampleByPid.get(pid);
    if (!sample || ancestors.has(pid)) return null;

    ancestors.add(pid);
    visited.add(pid);

    const childPids = childrenMap.get(pid) ?? [];
    const childNodes: ProcessNode[] = [];
    for (const cPid of childPids) {
      const child = buildNode(cPid, ancestors);
      if (child) childNodes.push(child);
    }
    ancestors.delete(pid);

    childNodes.sort((a, b) => compareProcessNodes(a, b, sortBy, scope, ascending));

    const selfImpact = scoreProcessSample(sample, system, preset, customWeights);
    const orphanInfo = detectOrphanProcess(sample, livePids, system.platform, { activeAppBundles });
    if (orphanInfo.isOrphan) {
      totalOrphanCount += 1;
    }

    let treeCPUPercent = sample.cpuPercent;
    let treeMemoryBytes = sample.memoryFootprintBytes;
    let treeDiskReadBytesPerSec = sample.diskReadBytesPerSec;
    let treeDiskWriteBytesPerSec = sample.diskWriteBytesPerSec;
    let treeWakeupsPerSec = sample.idleWakeupsPerSec;
    let treePageInsPerSec = sample.pageInsPerSec;
    let treeThreadCount = sample.threadCount;
    let descendantCount = 0;
    let treeOrphanCount = orphanInfo.isOrphan ? 1 : 0;

    for (const child of childNodes) {
      treeCPUPercent += child.treeCPUPercent;
      treeMemoryBytes += child.treeMemoryBytes;
      treeDiskReadBytesPerSec += child.treeDiskReadBytesPerSec;
      treeDiskWriteBytesPerSec += child.treeDiskWriteBytesPerSec;
      treeWakeupsPerSec += child.treeWakeupsPerSec;
      treePageInsPerSec += child.treePageInsPerSec;
      treeThreadCount += child.treeThreadCount;
      descendantCount += 1 + child.descendantCount;
      treeOrphanCount += child.treeOrphanCount;
    }

    const treeImpact =
      childNodes.length === 0
        ? selfImpact
        : computeImpactBreakdown(
            {
              cpuPercent: treeCPUPercent,
              memoryBytes: treeMemoryBytes,
              diskReadBytesPerSec: treeDiskReadBytesPerSec,
              diskWriteBytesPerSec: treeDiskWriteBytesPerSec,
              idleWakeupsPerSec: treeWakeupsPerSec,
              pageInsPerSec: treePageInsPerSec,
              threadCount: treeThreadCount,
              state: sample.state
            },
            system,
            preset,
            customWeights
          );

    const node: ProcessNode = {
      sample,
      selfImpact,
      treeImpact,
      isOrphan: orphanInfo.isOrphan,
      orphanConfidence: orphanInfo.confidence,
      orphanReason: orphanInfo.reason,
      treeOrphanCount,
      treeCPUPercent,
      treeMemoryBytes,
      treeDiskReadBytesPerSec,
      treeDiskWriteBytesPerSec,
      treeWakeupsPerSec,
      treePageInsPerSec,
      treeThreadCount,
      descendantCount,
      children: childNodes
    };
    nodesByPid.set(pid, node);
    return node;
  };

  const topRoots: ProcessNode[] = [];
  const activeAncestors = new Set<number>();

  for (const pid of rootPids) {
    const node = buildNode(pid, activeAncestors);
    if (node) topRoots.push(node);
  }
  for (const s of samples) {
    if (!visited.has(s.pid)) {
      const node = buildNode(s.pid, activeAncestors);
      if (node) topRoots.push(node);
    }
  }

  // Promote direct children of OS init root (macOS launchd PID 1, Linux systemd/init PID 1, Windows System PID 0/4)
  // so user apps & services sit cleanly at depth 0 while keeping their full subtrees intact!
  let displayRoots = topRoots;
  if (flattenInitRoot) {
    const unwrapped: ProcessNode[] = [];
    for (const root of topRoots) {
      const pid = root.sample.pid;
      if (pid === 0) {
        unwrapped.push({
          ...root,
          treeImpact: root.selfImpact,
          treeOrphanCount: root.isOrphan ? 1 : 0,
          treeCPUPercent: root.sample.cpuPercent,
          treeMemoryBytes: root.sample.memoryFootprintBytes,
          treeDiskReadBytesPerSec: root.sample.diskReadBytesPerSec,
          treeDiskWriteBytesPerSec: root.sample.diskWriteBytesPerSec,
          treeWakeupsPerSec: root.sample.idleWakeupsPerSec,
          treePageInsPerSec: root.sample.pageInsPerSec,
          treeThreadCount: root.sample.threadCount,
          descendantCount: 0,
          children: []
        });
        for (const child of root.children) {
          if (child.sample.pid === 1 || (system.platform === 'win32' && child.sample.pid === 4)) {
            unwrapped.push(...child.children);
          } else {
            unwrapped.push(child);
          }
        }
      } else if (pid === 1 || (system.platform === 'win32' && pid === 4)) {
        unwrapped.push(...root.children);
      } else {
        unwrapped.push(root);
      }
    }
    displayRoots = unwrapped;
  }

  displayRoots.sort((a, b) => compareProcessNodes(a, b, sortBy, scope, ascending));

  return {
    roots: displayRoots,
    nodesByPid,
    parentByPid,
    totalOrphanCount
  };
}

export function filterProcessTree(params: {
  roots: ProcessNode[];
  searchQuery: string;
  hideSystemProcesses: boolean;
  onlyHighImpact: boolean;
  onlyOrphans?: boolean;
  scope: MetricScope;
}): { roots: ProcessNode[]; autoExpandedPids: Set<number> } {
  const query = params.searchQuery.trim().toLowerCase();
  const hasQuery = query.length > 0;
  const autoExpandedPids = new Set<number>();

  const matchesSelf = (node: ProcessNode): boolean => {
    if (params.hideSystemProcesses && node.sample.isSystemProcess) return false;
    if (params.onlyOrphans && !node.isOrphan) return false;
    if (params.onlyHighImpact) {
      const score =
        params.scope === 'subtree' ? node.treeImpact.totalScore : node.selfImpact.totalScore;
      if (score < 15) return false;
    }
    if (hasQuery) {
      return (
        node.sample.name.toLowerCase().includes(query) ||
        String(node.sample.pid).includes(query) ||
        node.sample.command.toLowerCase().includes(query) ||
        node.sample.executablePath.toLowerCase().includes(query)
      );
    }
    return true;
  };

  const visit = (node: ProcessNode): ProcessNode | null => {
    const filteredChildren = node.children
      .map(visit)
      .filter((c): c is ProcessNode => c !== null);
    const selfOk = matchesSelf(node);
    if (selfOk || filteredChildren.length > 0) {
      if ((hasQuery || params.onlyOrphans) && filteredChildren.length > 0) {
        autoExpandedPids.add(node.sample.pid);
      }
      return {
        ...node,
        children: filteredChildren
      };
    }
    return null;
  };

  const roots = params.roots.map(visit).filter((n): n is ProcessNode => n !== null);
  return { roots, autoExpandedPids };
}

export function flattenVisibleTree(
  roots: ProcessNode[],
  expandedPids: Set<number>
): VisibleTreeRow[] {
  const rows: VisibleTreeRow[] = [];

  const walk = (nodes: ProcessNode[], depth: number, ancestorHasNext: boolean[]) => {
    nodes.forEach((node, idx) => {
      const isLast = idx === nodes.length - 1;
      const hasVisibleChildren = node.children.length > 0;
      const isExpanded = hasVisibleChildren && expandedPids.has(node.sample.pid);

      rows.push({
        node,
        depth,
        isExpanded,
        hasVisibleChildren,
        ancestorHasNextSibling: ancestorHasNext,
        isLastSibling: isLast
      });

      if (isExpanded) {
        const nextContinuations = depth > 0 ? [...ancestorHasNext, !isLast] : ancestorHasNext;
        walk(node.children, depth + 1, nextContinuations);
      }
    });
  };

  walk(roots, 0, []);
  return rows;
}

export function getAncestryChain(
  pid: number,
  nodesByPid: Map<number, ProcessNode>,
  parentByPid: Map<number, number>
): ProcessNode[] {
  const chain: ProcessNode[] = [];
  const visited = new Set<number>();
  let cur: number | undefined = pid;

  while (cur !== undefined && !visited.has(cur)) {
    const node = nodesByPid.get(cur);
    if (!node) break;
    visited.add(cur);
    chain.push(node);
    const parent = parentByPid.get(cur);
    if (parent !== undefined && parent !== cur && nodesByPid.has(parent)) {
      cur = parent;
    } else {
      cur = undefined;
    }
  }
  return chain.reverse();
}

export function generateDiagnosisText(
  system: SystemSnapshot,
  topRoots: ProcessNode[]
): string {
  const top = topRoots[0];
  if (!top) {
    return '正在采集系统与进程性能数据…';
  }

  const topScore = top.treeImpact.totalScore;
  if (system.systemLagScore < 20 && topScore < 20) {
    return `当前设备运行流畅，未检测到明显卡顿源（CPU ${Math.round(system.cpuTotalPercent)}%，内存压力${memoryPressureLabel(system.memoryPressure)}）。`;
  }

  const childHint = top.descendantCount > 0 ? `（含 ${top.descendantCount} 个子进程）` : '';
  const memStr = formatBytes(top.treeMemoryBytes);
  const cpuStr = formatCPU(top.treeCPUPercent);
  const ioMBps = (top.treeDiskReadBytesPerSec + top.treeDiskWriteBytesPerSec) / 1_048_576;

  const reasons: string[] = [];
  if (top.treeImpact.cpuScore >= 30) reasons.push(`CPU ${cpuStr}`);
  if (top.treeImpact.memoryScore >= 30) reasons.push(`内存 ${memStr}`);
  if (top.treeImpact.diskIOScore >= 25 && ioMBps >= 1) {
    reasons.push(`磁盘 I/O ${ioMBps.toFixed(1)} MB/s`);
  }
  if (top.treeImpact.responsivenessScore >= 30) {
    reasons.push(`唤醒/切换 ${Math.round(top.treeWakeupsPerSec)}/s`);
  }
  if (reasons.length === 0) {
    reasons.push(`CPU ${cpuStr}、内存 ${memStr}`);
  }

  const pressureHint =
    system.memoryPressure === 'critical'
      ? '；系统内存压力危急，正在频繁使用 Swap'
      : system.memoryPressure === 'warning'
        ? '；系统内存压力偏高'
        : '';

  return `首要卡顿影响源：${top.sample.name}${childHint} — 影响分 ${Math.round(topScore)}（${reasons.join('、')}）${pressureHint}`;
}
