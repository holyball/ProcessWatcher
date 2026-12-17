import React, { useEffect, useMemo, useState } from 'react';
import { CheckSquare, Ghost, OctagonX, Power, Square, Trash2, X } from 'lucide-react';
import type { ProcessNode } from '../../shared/types';
import { formatBytes, formatCPU } from '../../shared/format';
import { scoreTextClass } from './SystemHealthHeader';

interface OrphanCleanupModalProps {
  open: boolean;
  orphans: ProcessNode[];
  onClose: () => void;
  onConfirmCleanup: (pids: number[], force: boolean) => Promise<void>;
}

export const OrphanCleanupModal: React.FC<OrphanCleanupModalProps> = ({
  open,
  orphans,
  onClose,
  onConfirmCleanup
}) => {
  const [selectedPids, setSelectedPids] = useState<Set<number>>(new Set());
  const [isCleaning, setIsCleaning] = useState<boolean>(false);

  // Order high-confidence orphans first, then uncertain background daemons, each by impact score desc
  const sortedOrphans = useMemo(() => {
    return [...orphans].sort((a, b) => {
      const aUncertain = a.orphanConfidence === 'uncertain' ? 1 : 0;
      const bUncertain = b.orphanConfidence === 'uncertain' ? 1 : 0;
      if (aUncertain !== bUncertain) return aUncertain - bUncertain;
      return b.treeImpact.totalScore - a.treeImpact.totalScore;
    });
  }, [orphans]);

  const uncertainCount = useMemo(
    () => sortedOrphans.filter((n) => n.orphanConfidence === 'uncertain').length,
    [sortedOrphans]
  );

  // Initialize selection with ONLY high-confidence orphans whenever the modal opens;
  // uncertain background daemons (e.g. adb / hdc) stay unchecked by default for safety.
  useEffect(() => {
    if (open) {
      setSelectedPids(
        new Set(
          orphans
            .filter((n) => n.orphanConfidence !== 'uncertain')
            .map((n) => n.sample.pid)
        )
      );
    }
  }, [open]);

  // Keep selected set pruned to currently existing orphans
  const validSelected = useMemo(() => {
    const live = new Set(orphans.map((n) => n.sample.pid));
    const next = new Set<number>();
    for (const pid of selectedPids) {
      if (live.has(pid)) next.add(pid);
    }
    return next;
  }, [orphans, selectedPids]);

  const summary = useMemo(() => {
    let totalMem = 0;
    let totalCPU = 0;
    for (const node of orphans) {
      if (validSelected.has(node.sample.pid)) {
        totalMem += node.sample.memoryFootprintBytes;
        totalCPU += node.sample.cpuPercent;
      }
    }
    return { totalMem, totalCPU };
  }, [orphans, validSelected]);

  if (!open) return null;

  const allSelected = orphans.length > 0 && validSelected.size === orphans.length;

  const toggleAll = () => {
    if (allSelected) {
      setSelectedPids(new Set());
    } else {
      setSelectedPids(new Set(orphans.map((n) => n.sample.pid)));
    }
  };

  const toggleOne = (pid: number) => {
    setSelectedPids((prev) => {
      const next = new Set(prev);
      if (next.has(pid)) next.delete(pid);
      else next.add(pid);
      return next;
    });
  };

  const runCleanup = async (force: boolean) => {
    const pids = Array.from(validSelected);
    if (pids.length === 0) return;
    setIsCleaning(true);
    try {
      await onConfirmCleanup(pids, force);
      onClose();
    } finally {
      setIsCleaning(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 backdrop-blur-sm p-4"
      onClick={() => !isCleaning && onClose()}
    >
      <div
        className="w-full max-w-2xl max-h-[82vh] flex flex-col rounded-2xl bg-slate-900 border border-fuchsia-500/35 shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-slate-800 bg-fuchsia-950/20">
          <div className="flex items-center gap-2.5">
            <div className="p-2 rounded-xl bg-fuchsia-500/15 border border-fuchsia-500/30">
              <Ghost className="w-4 h-4 text-fuchsia-300" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-slate-100">
                一键清理孤儿进程（共检测到 {orphans.length} 个）
              </h2>
              <p className="text-[11px] text-slate-400 mt-0.5">
                已勾选 {validSelected.size} 个 · 预计可释放{' '}
                <span className="text-fuchsia-300 font-medium tabular-nums">
                  {formatBytes(summary.totalMem)}
                </span>{' '}
                内存、{' '}
                <span className="text-fuchsia-300 font-medium tabular-nums">
                  {formatCPU(summary.totalCPU)}
                </span>{' '}
                CPU
                {uncertainCount > 0
                  ? `（其中 ${uncertainCount} 个疑似常驻后台服务已默认取消勾选）`
                  : '（可取消勾选需要保留的进程）'}
              </p>
            </div>
          </div>
          <button
            disabled={isCleaning}
            onClick={onClose}
            className="p-1.5 rounded-lg hover:bg-slate-800 text-slate-400 hover:text-slate-100 transition cursor-pointer disabled:opacity-40"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Select-all bar */}
        <div className="flex items-center justify-between px-5 py-2 border-b border-slate-800/80 bg-slate-950/50 text-xs shrink-0">
          <button
            onClick={toggleAll}
            className="flex items-center gap-1.5 text-slate-300 hover:text-slate-100 cursor-pointer"
          >
            {allSelected ? (
              <CheckSquare className="w-3.5 h-3.5 text-fuchsia-400" />
            ) : (
              <Square className="w-3.5 h-3.5 text-slate-500" />
            )}
            <span>{allSelected ? '取消全选' : '全选全部孤儿进程'}</span>
          </button>
          <span className="text-[11px] text-slate-500">按卡顿影响分从高到低排序</span>
        </div>

        {/* Scrollable Orphan List */}
        <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain divide-y divide-slate-800/60">
          {sortedOrphans.length === 0 ? (
            <div className="py-14 text-center text-xs text-slate-500">
              当前没有可清理的孤儿进程
            </div>
          ) : (
            sortedOrphans.map((node) => {
              const s = node.sample;
              const checked = validSelected.has(s.pid);
              const score = node.treeImpact.totalScore;
              const isUncertain = node.orphanConfidence === 'uncertain';
              return (
                <label
                  key={s.pid}
                  className={`flex items-start gap-3 px-5 py-2.5 cursor-pointer transition ${
                    checked
                      ? 'bg-fuchsia-500/[0.05] hover:bg-fuchsia-500/[0.09]'
                      : 'hover:bg-slate-800/40 opacity-75'
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => toggleOne(s.pid)}
                    className="mt-1 rounded border-slate-700 bg-slate-950 accent-fuchsia-500 cursor-pointer"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="text-xs font-semibold text-slate-100 truncate">
                          {s.name}
                        </span>
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-800 text-slate-300 tabular-nums shrink-0">
                          PID {s.pid}
                        </span>
                        {isUncertain && (
                          <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/35 shrink-0">
                            常驻服务 · 需确认
                          </span>
                        )}
                        {node.descendantCount > 0 && (
                          <span className="text-[10px] text-sky-400 shrink-0 tabular-nums">
                            +{node.descendantCount} 子进程
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-3 text-[11px] tabular-nums shrink-0">
                        <span className="text-slate-300">{formatCPU(s.cpuPercent)}</span>
                        <span className="text-slate-300 w-16 text-right">
                          {formatBytes(s.memoryFootprintBytes)}
                        </span>
                        <span className={`font-semibold w-10 text-right ${scoreTextClass(score)}`}>
                          {score.toFixed(1)}
                        </span>
                      </div>
                    </div>
                    {s.command && (
                      <div className="text-[10px] font-mono text-slate-400 truncate mt-1" title={s.command}>
                        {s.command}
                      </div>
                    )}
                    {node.orphanReason && (
                      <div
                        className={`text-[10px] mt-0.5 ${
                          isUncertain ? 'text-amber-300/85' : 'text-fuchsia-300/80'
                        }`}
                      >
                        {node.orphanReason}
                      </div>
                    )}
                  </div>
                </label>
              );
            })
          )}
        </div>

        {/* Footer Actions */}
        <div className="flex items-center justify-between gap-2 px-5 py-3 border-t border-slate-800 bg-slate-950/80 shrink-0">
          <span className="text-[11px] text-slate-400">
            建议优先使用「正常清理」，若进程卡死无响应再用「强制清理」
          </span>
          <div className="flex items-center gap-2 shrink-0">
            <button
              disabled={isCleaning}
              onClick={onClose}
              className="px-3 py-1.5 rounded-lg text-xs bg-slate-800 hover:bg-slate-700 text-slate-200 transition cursor-pointer disabled:opacity-40"
            >
              取消
            </button>
            <button
              disabled={isCleaning || validSelected.size === 0}
              onClick={() => void runCleanup(false)}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-fuchsia-600 hover:bg-fuchsia-500 text-white transition cursor-pointer disabled:opacity-40"
            >
              <Power className="w-3.5 h-3.5" />
              {isCleaning ? '清理中…' : `正常清理 (${validSelected.size})`}
            </button>
            <button
              disabled={isCleaning || validSelected.size === 0}
              onClick={() => void runCleanup(true)}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-rose-600 hover:bg-rose-500 text-white transition cursor-pointer disabled:opacity-40"
            >
              <OctagonX className="w-3.5 h-3.5" />
              强制清理
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

export { Trash2 };
