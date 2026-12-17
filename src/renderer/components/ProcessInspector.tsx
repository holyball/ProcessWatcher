import React, { useState } from 'react';
import {
  Activity,
  ChevronRight,
  Copy,
  FolderOpen,
  Ghost,
  GitBranch,
  Info,
  ListTree,
  OctagonX,
  Power,
  RotateCw,
  Sliders
} from 'lucide-react';
import type {
  HistoryPoint,
  ImpactBreakdown,
  ImpactDimension,
  MetricScope,
  ProcessNode,
  SystemSnapshot
} from '../../shared/types';
import { formatBytes, formatBytesPerSec, formatCPU } from '../../shared/format';
import { dimensionLabel, severityLabel } from '../../shared/scoring';
import { SparklineChart } from './SparklineChart';
import { scoreColorHex, scoreTextClass } from './SystemHealthHeader';

function stateLabel(state: string): string {
  switch (state) {
    case 'running':
      return '运行中';
    case 'sleeping':
      return '休眠';
    case 'uninterruptible':
      return '磁盘/内核等待';
    case 'stopped':
      return '已暂停';
    case 'zombie':
      return '僵尸进程';
    default:
      return '未知';
  }
}

function dimensionColorHex(dim: ImpactDimension): string {
  switch (dim) {
    case 'cpu':
      return '#38bdf8';
    case 'memory':
      return '#a78bfa';
    case 'diskIO':
      return '#2dd4bf';
    case 'responsiveness':
      return '#fbbf24';
  }
}

interface ProcessInspectorProps {
  node: ProcessNode | null;
  ancestry: ProcessNode[];
  history: HistoryPoint[];
  metricScope: MetricScope;
  system: SystemSnapshot;
  onSelectPid: (pid: number) => void;
  onRevealPath: (path: string) => void;
  onCopyReport: (node: ProcessNode) => void;
  onTerminate: (pid: number, force: boolean) => void;
  onRestart: (node: ProcessNode, force: boolean) => Promise<void>;
}

export const ProcessInspector: React.FC<ProcessInspectorProps> = ({
  node,
  ancestry,
  history,
  metricScope,
  system,
  onSelectPid,
  onRevealPath,
  onCopyReport,
  onTerminate,
  onRestart
}) => {
  const [confirmAction, setConfirmAction] = useState<
    { kind: 'kill'; force: boolean } | { kind: 'restart' } | null
  >(null);
  const [isRestarting, setIsRestarting] = useState<boolean>(false);

  if (!node) {
    return (
      <aside className="h-full flex flex-col items-center justify-center text-center p-6 text-slate-500 bg-slate-900/40 border-l border-slate-800/80">
        <Sliders className="w-8 h-8 mb-2 opacity-40" />
        <p className="text-xs leading-relaxed">
          在左侧进程树中选择任意进程，查看四维权重拆解、实时趋势图与父子血缘链
        </p>
      </aside>
    );
  }

  const s = node.sample;
  const canKill = s.pid > 1 && !(system.platform === 'win32' && s.pid === 4);
  const canRestart = canKill && !s.isSystemProcess && Boolean(s.executablePath || s.command);
  const useSubtree = metricScope === 'subtree' && node.descendantCount > 0;
  const activeImpact: ImpactBreakdown = useSubtree ? node.treeImpact : node.selfImpact;
  const w = activeImpact.effectiveWeights;

  const cpuVal = useSubtree ? node.treeCPUPercent : s.cpuPercent;
  const memVal = useSubtree ? node.treeMemoryBytes : s.memoryFootprintBytes;
  const ioVal = useSubtree
    ? node.treeDiskReadBytesPerSec + node.treeDiskWriteBytesPerSec
    : s.diskReadBytesPerSec + s.diskWriteBytesPerSec;
  const wakeVal = useSubtree ? node.treeWakeupsPerSec : s.idleWakeupsPerSec;
  const threadsVal = useSubtree ? node.treeThreadCount : s.threadCount;

  const dimensionRows: Array<{
    dim: ImpactDimension;
    score: number;
    weight: number;
    detail: string;
  }> = [
    { dim: 'cpu', score: activeImpact.cpuScore, weight: w.cpu, detail: formatCPU(cpuVal) },
    { dim: 'memory', score: activeImpact.memoryScore, weight: w.memory, detail: formatBytes(memVal) },
    {
      dim: 'diskIO',
      score: activeImpact.diskIOScore,
      weight: w.diskIO,
      detail: formatBytesPerSec(ioVal)
    },
    {
      dim: 'responsiveness',
      score: activeImpact.responsivenessScore,
      weight: w.responsiveness,
      detail: `${Math.round(wakeVal)}/s · ${threadsVal} 线程`
    }
  ];

  return (
    <aside className="flex-1 h-full min-h-0 overflow-y-auto overscroll-contain p-3.5 space-y-3 bg-slate-900/40 border-l border-slate-800/80">
      {/* 1. Process Header & Actions */}
      <section className="p-3 rounded-xl bg-slate-950/75 border border-slate-800/80 space-y-2.5">
        <div>
          <h2 className="text-sm font-semibold text-slate-100 break-all">{s.name}</h2>
          <div className="flex flex-wrap items-center gap-1.5 mt-1.5 text-[11px]">
            <span className="px-2 py-0.5 rounded-full bg-slate-800 text-slate-200 tabular-nums">
              PID {s.pid}
            </span>
            <span className="text-slate-400 tabular-nums">PPID {s.ppid}</span>
            <span
              className={`px-2 py-0.5 rounded-full ${
                s.state === 'uninterruptible'
                  ? 'bg-rose-500/20 text-rose-300'
                  : 'bg-slate-800/80 text-slate-300'
              }`}
            >
              {stateLabel(s.state)}
            </span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 pt-1">
          {s.executablePath && (
            <button
              onClick={() => onRevealPath(s.executablePath)}
              className="flex items-center gap-1 px-2 py-1 rounded-md text-[11px] bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700/80 transition cursor-pointer"
            >
              <FolderOpen className="w-3 h-3" />
              定位文件
            </button>
          )}
          <button
            onClick={() => onCopyReport(node)}
            className="flex items-center gap-1 px-2 py-1 rounded-md text-[11px] bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700/80 transition cursor-pointer"
          >
            <Copy className="w-3 h-3" />
            复制报告
          </button>

          {canKill && (
            <div className="flex items-center gap-1.5 ml-auto">
              {canRestart && (
                <button
                  disabled={isRestarting}
                  onClick={() => setConfirmAction({ kind: 'restart' })}
                  className="flex items-center gap-1 px-2 py-1 rounded-md text-[11px] bg-sky-500/15 hover:bg-sky-500/25 text-sky-300 border border-sky-500/35 transition cursor-pointer disabled:opacity-50"
                  title="先停止当前进程再自动重新启动该应用"
                >
                  <RotateCw className={`w-3 h-3 ${isRestarting ? 'animate-spin' : ''}`} />
                  {isRestarting ? '重启中' : '重启'}
                </button>
              )}
              <button
                disabled={isRestarting}
                onClick={() => setConfirmAction({ kind: 'kill', force: false })}
                className="flex items-center gap-1 px-2 py-1 rounded-md text-[11px] bg-slate-800 hover:bg-amber-500/20 text-amber-300 border border-amber-500/30 transition cursor-pointer disabled:opacity-50"
              >
                <Power className="w-3 h-3" />
                退出
              </button>
              <button
                disabled={isRestarting}
                onClick={() => setConfirmAction({ kind: 'kill', force: true })}
                className="flex items-center gap-1 px-2 py-1 rounded-md text-[11px] bg-rose-500/15 hover:bg-rose-500/25 text-rose-300 border border-rose-500/35 transition cursor-pointer disabled:opacity-50"
              >
                <OctagonX className="w-3 h-3" />
                强杀
              </button>
            </div>
          )}
        </div>

        {confirmAction?.kind === 'kill' && (
          <div className="p-2.5 rounded-lg bg-rose-950/60 border border-rose-500/40 text-xs space-y-2">
            <p className="text-rose-200">
              确认{confirmAction.force ? '强制结束 (SIGKILL)' : '正常退出 (SIGTERM)'}「{s.name}」
              (PID {s.pid})？
            </p>
            <div className="flex justify-end gap-2">
              <button
                onClick={() => setConfirmAction(null)}
                className="px-2.5 py-1 rounded bg-slate-800 text-slate-200 hover:bg-slate-700 cursor-pointer"
              >
                取消
              </button>
              <button
                onClick={() => {
                  onTerminate(s.pid, confirmAction.force);
                  setConfirmAction(null);
                }}
                className="px-2.5 py-1 rounded bg-rose-600 text-white hover:bg-rose-500 cursor-pointer font-medium"
              >
                确认执行
              </button>
            </div>
          </div>
        )}

        {confirmAction?.kind === 'restart' && (
          <div className="p-2.5 rounded-lg bg-sky-950/60 border border-sky-500/40 text-xs space-y-2">
            <p className="text-sky-100 leading-relaxed">
              确认重启「{s.name}」(PID {s.pid})？将先终止旧进程，等待退出后自动重新启动。
            </p>
            <div className="flex justify-end gap-2">
              <button
                onClick={() => setConfirmAction(null)}
                className="px-2.5 py-1 rounded bg-slate-800 text-slate-200 hover:bg-slate-700 cursor-pointer"
              >
                取消
              </button>
              <button
                onClick={async () => {
                  setConfirmAction(null);
                  setIsRestarting(true);
                  try {
                    await onRestart(node, false);
                  } finally {
                    setIsRestarting(false);
                  }
                }}
                className="px-2.5 py-1 rounded bg-sky-600 text-white hover:bg-sky-500 cursor-pointer font-medium"
              >
                正常重启
              </button>
              <button
                onClick={async () => {
                  setConfirmAction(null);
                  setIsRestarting(true);
                  try {
                    await onRestart(node, true);
                  } finally {
                    setIsRestarting(false);
                  }
                }}
                className="px-2.5 py-1 rounded bg-amber-600 text-white hover:bg-amber-500 cursor-pointer font-medium"
                title="应用已卡死无响应时，立即强制结束并重新启动"
              >
                强制重启
              </button>
            </div>
          </div>
        )}
      </section>

      {/* 1.5 Orphan Process Warning Card */}
      {node.isOrphan && (
        <section
          className={`p-3 rounded-xl space-y-2 border ${
            node.orphanConfidence === 'uncertain'
              ? 'bg-amber-500/10 border-amber-500/35'
              : 'bg-fuchsia-500/10 border-fuchsia-500/35'
          }`}
        >
          <div
            className={`flex items-center gap-1.5 text-xs font-semibold ${
              node.orphanConfidence === 'uncertain' ? 'text-amber-300' : 'text-fuchsia-300'
            }`}
          >
            <Ghost className="w-4 h-4 shrink-0" />
            {node.orphanConfidence === 'uncertain'
              ? '检测到脱离托管的后台常驻服务'
              : '检测到疑似孤儿进程'}
          </div>
          <p
            className={`text-[11px] leading-relaxed ${
              node.orphanConfidence === 'uncertain' ? 'text-amber-100/85' : 'text-fuchsia-100/85'
            }`}
          >
            {node.orphanReason ?? '该进程与原父进程已脱离，独立挂在系统根进程下。'}
          </p>
          {canKill && (
            <div className="flex items-center gap-2 pt-0.5">
              <button
                onClick={() => setConfirmAction({ kind: 'kill', force: false })}
                className={`px-2.5 py-1 rounded-md text-[11px] font-medium border transition cursor-pointer ${
                  node.orphanConfidence === 'uncertain'
                    ? 'bg-amber-500/20 hover:bg-amber-500/30 text-amber-200 border-amber-500/40'
                    : 'bg-fuchsia-500/20 hover:bg-fuchsia-500/30 text-fuchsia-200 border-fuchsia-500/40'
                }`}
              >
                {node.orphanConfidence === 'uncertain' ? '结束该后台服务' : '清理该孤儿进程'}
              </button>
            </div>
          )}
        </section>
      )}

      {/* 2. Ancestry Breadcrumb */}
      {ancestry.length > 0 && (
        <section className="p-3 rounded-xl bg-slate-950/75 border border-slate-800/80 space-y-1.5">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-400">
            <GitBranch className="w-3.5 h-3.5 text-sky-400" />
            进程血缘链（父 → 子）
          </div>
          <div className="flex flex-wrap items-center gap-1">
            {ancestry.map((anc, idx) => (
              <React.Fragment key={anc.sample.pid}>
                {idx > 0 && <ChevronRight className="w-3 h-3 text-slate-600 shrink-0" />}
                <button
                  onClick={() => onSelectPid(anc.sample.pid)}
                  className={`px-2 py-0.5 rounded-full text-[11px] transition cursor-pointer ${
                    anc.sample.pid === s.pid
                      ? 'bg-sky-500/20 text-sky-300 border border-sky-500/40 font-medium'
                      : 'bg-slate-800/80 text-slate-300 hover:bg-slate-700'
                  }`}
                >
                  {anc.sample.name} ({anc.sample.pid})
                </button>
              </React.Fragment>
            ))}
          </div>
        </section>
      )}

      {/* 3. Subtree vs Self Score Tiles */}
      <section className={`grid gap-2.5 ${node.descendantCount > 0 ? 'grid-cols-2' : 'grid-cols-1'}`}>
        <ScoreTile
          title={node.descendantCount > 0 ? `整棵进程树 (+${node.descendantCount})` : '综合卡顿影响分'}
          impact={node.treeImpact}
          cpu={node.treeCPUPercent}
          mem={node.treeMemoryBytes}
          highlighted
        />
        {node.descendantCount > 0 && (
          <ScoreTile
            title="仅当前单进程"
            impact={node.selfImpact}
            cpu={s.cpuPercent}
            mem={s.memoryFootprintBytes}
          />
        )}
      </section>

      {/* 4. 4-Dimension Breakdown */}
      <section className="p-3 rounded-xl bg-slate-950/75 border border-slate-800/80 space-y-2.5">
        <div className="flex items-center justify-between text-[11px]">
          <span className="font-semibold text-slate-300">多维权重拆解</span>
          <span className="text-slate-400">{useSubtree ? '口径: 含子进程' : '口径: 仅自身'}</span>
        </div>

        <div className="space-y-2.5">
          {dimensionRows.map(({ dim, score, weight, detail }) => {
            const color = dimensionColorHex(dim);
            return (
              <div key={dim} className="space-y-1">
                <div className="flex items-center justify-between text-[11px] gap-2">
                  <div className="flex items-center gap-1.5">
                    <span className="font-medium text-slate-200">{dimensionLabel(dim)}</span>
                    <span className="text-[10px] text-slate-500 tabular-nums">
                      权重 {Math.round(weight * 100)}%
                    </span>
                  </div>
                  <div className="flex items-center gap-2 tabular-nums">
                    <span className="text-[10px] text-slate-400">{detail}</span>
                    <span className="font-semibold w-9 text-right" style={{ color }}>
                      {Math.round(score)} 分
                    </span>
                  </div>
                </div>
                <div className="h-1.5 w-full rounded-full bg-slate-800 overflow-hidden">
                  <div
                    className="h-full rounded-full transition-all duration-300"
                    style={{
                      width: `${Math.max(2, Math.min(100, score))}%`,
                      backgroundColor: color
                    }}
                  />
                </div>
              </div>
            );
          })}
        </div>

        <div className="pt-2 border-t border-slate-800/80 flex items-center justify-between text-[10.5px] tabular-nums">
          <span className="text-slate-400">
            加权均值 {activeImpact.weightedMean.toFixed(1)} (×65%) + 短板峰值{' '}
            {activeImpact.peakBottleneck.toFixed(1)} (×35%)
          </span>
          <span className={`font-bold ${scoreTextClass(activeImpact.totalScore)}`}>
            = {activeImpact.totalScore.toFixed(1)}
          </span>
        </div>
      </section>

      {/* 5. Trend Sparkline */}
      <section className="p-3 rounded-xl bg-slate-950/75 border border-slate-800/80 space-y-2">
        <div className="flex items-center justify-between text-[11px]">
          <span className="flex items-center gap-1.5 font-semibold text-slate-300">
            <Activity className="w-3.5 h-3.5 text-sky-400" />
            实时影响分趋势
          </span>
          <span className="text-slate-400 tabular-nums">最近 {history.length} 次采样</span>
        </div>
        <SparklineChart
          points={history}
          strokeColor={scoreColorHex(node.treeImpact.totalScore)}
        />
      </section>

      {/* 6. Direct Children */}
      {node.children.length > 0 && (
        <section className="p-3 rounded-xl bg-slate-950/75 border border-slate-800/80 space-y-2">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-300">
            <ListTree className="w-3.5 h-3.5 text-sky-400" />
            直接子进程（{node.children.length} 个 · 共 {node.descendantCount} 个后代）
          </div>
          <div className="space-y-1">
            {node.children.slice(0, 12).map((child) => (
              <button
                key={child.sample.pid}
                onClick={() => onSelectPid(child.sample.pid)}
                className="w-full flex items-center justify-between gap-2 px-2 py-1.5 rounded-lg bg-slate-900/70 hover:bg-slate-800 text-[11px] transition cursor-pointer"
              >
                <div className="flex items-center gap-1.5 min-w-0">
                  <span className="truncate text-slate-200">{child.sample.name}</span>
                  {child.descendantCount > 0 && (
                    <span className="text-[10px] text-sky-400 shrink-0">
                      +{child.descendantCount}
                    </span>
                  )}
                  {child.isOrphan && (
                    <span className="text-[9px] px-1 rounded bg-fuchsia-500/20 text-fuchsia-300 shrink-0">
                      孤儿
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-2.5 shrink-0 tabular-nums">
                  <span className="text-slate-400 w-11 text-right">
                    {formatCPU(child.treeCPUPercent)}
                  </span>
                  <span className="text-slate-400 w-14 text-right">
                    {formatBytes(child.treeMemoryBytes)}
                  </span>
                  <span
                    className={`font-semibold w-8 text-right ${scoreTextClass(child.treeImpact.totalScore)}`}
                  >
                    {child.treeImpact.totalScore.toFixed(1)}
                  </span>
                </div>
              </button>
            ))}
            {node.children.length > 12 && (
              <p className="text-[10px] text-slate-500 pt-1">
                其余 {node.children.length - 12} 个子进程可在左侧进程树展开查看
              </p>
            )}
          </div>
        </section>
      )}

      {/* 7. Technical Metadata */}
      <section className="p-3 rounded-xl bg-slate-950/75 border border-slate-800/80 space-y-1.5 text-[11px]">
        <div className="flex items-center gap-1.5 font-semibold text-slate-300 mb-1">
          <Info className="w-3.5 h-3.5 text-slate-400" />
          进程详细信息
        </div>
        <MetaRow label="用户" value={s.user} />
        <MetaRow label="物理内存 (窗口平滑)" value={formatBytes(s.memoryFootprintBytes)} />
        {s.instantMemoryFootprintBytes !== undefined && (system.windowSeconds ?? 0) > 0 && (
          <MetaRow label="物理内存 (当前瞬时)" value={formatBytes(s.instantMemoryFootprintBytes)} />
        )}
        <MetaRow label="CPU (窗口平滑)" value={formatCPU(s.cpuPercent)} />
        {s.instantCpuPercent !== undefined && (system.windowSeconds ?? 0) > 0 && (
          <MetaRow label="CPU (当前瞬时)" value={formatCPU(s.instantCpuPercent)} />
        )}
        <MetaRow label="常驻内存 (RSS)" value={formatBytes(s.residentMemoryBytes)} />
        <MetaRow
          label="磁盘读 / 写"
          value={`${formatBytesPerSec(s.diskReadBytesPerSec)} / ${formatBytesPerSec(s.diskWriteBytesPerSec)}`}
        />
        <MetaRow label="页换入 / 缺页" value={`${s.pageInsPerSec.toFixed(1)} /s`} />
        <MetaRow label="线程数" value={`${s.threadCount}`} />
        {s.sampleCountInWindow !== undefined && (system.windowSeconds ?? 0) > 0 && (
          <MetaRow label="窗口内历史采样" value={`${s.sampleCountInWindow} 次`} />
        )}
        {s.command && (
          <div className="pt-1.5">
            <div className="text-[10px] text-slate-500 mb-0.5">完整命令行</div>
            <div className="p-2 rounded bg-slate-900 text-[10px] font-mono text-slate-300 break-all select-text max-h-24 overflow-y-auto">
              {s.command}
            </div>
          </div>
        )}
      </section>
    </aside>
  );
};

const ScoreTile: React.FC<{
  title: string;
  impact: ImpactBreakdown;
  cpu: number;
  mem: number;
  highlighted?: boolean;
}> = ({ title, impact, cpu, mem, highlighted }) => {
  const color = scoreColorHex(impact.totalScore);
  return (
    <div
      className="p-2.5 rounded-xl border space-y-1"
      style={{
        backgroundColor: highlighted ? `${color}12` : 'rgba(2,6,23,0.75)',
        borderColor: highlighted ? `${color}45` : 'rgba(30,41,59,0.8)'
      }}
    >
      <div className="text-[10px] text-slate-400 truncate">{title}</div>
      <div className="flex items-baseline gap-1.5">
        <span className="text-xl font-bold tabular-nums" style={{ color }}>
          {impact.totalScore.toFixed(1)}
        </span>
        <span
          className="text-[10px] font-semibold px-1.5 py-0.5 rounded-full"
          style={{ backgroundColor: `${color}22`, color }}
        >
          {severityLabel(impact.severity)}
        </span>
      </div>
      <div className="text-[10px] text-slate-400 tabular-nums truncate">
        CPU {formatCPU(cpu)} · {formatBytes(mem)}
      </div>
    </div>
  );
};

const MetaRow: React.FC<{ label: string; value: string }> = ({ label, value }) => (
  <div className="flex items-center justify-between gap-2">
    <span className="text-slate-500">{label}</span>
    <span className="text-slate-200 tabular-nums truncate">{value}</span>
  </div>
);
