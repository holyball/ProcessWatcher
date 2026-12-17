import React from 'react';
import { CheckCircle2, Sigma, X } from 'lucide-react';
import type { HistoryWindowSeconds, ImpactWeights, ScoringPreset } from '../../shared/types';
import { PRESET_WEIGHTS, SCORING_PRESETS } from '../../shared/scoring';
import { HISTORY_WINDOW_OPTIONS } from '../../shared/historyAggregator';

interface ScoringSettingsModalProps {
  open: boolean;
  preset: ScoringPreset;
  customWeights: ImpactWeights;
  effectiveWeights: ImpactWeights;
  refreshIntervalMs: number;
  historyWindowSeconds: HistoryWindowSeconds;
  onClose: () => void;
  onChangePreset: (preset: ScoringPreset) => void;
  onChangeCustomWeights: (weights: ImpactWeights) => void;
  onChangeRefreshInterval: (ms: number) => void;
  onChangeHistoryWindow: (seconds: HistoryWindowSeconds) => void;
}

export const ScoringSettingsModal: React.FC<ScoringSettingsModalProps> = ({
  open,
  preset,
  customWeights,
  effectiveWeights,
  refreshIntervalMs,
  historyWindowSeconds,
  onClose,
  onChangePreset,
  onChangeCustomWeights,
  onChangeRefreshInterval,
  onChangeHistoryWindow
}) => {
  if (!open) return null;

  const updateSlider = (key: keyof ImpactWeights, value: number) => {
    const base = preset === 'custom' ? customWeights : effectiveWeights;
    onChangePreset('custom');
    onChangeCustomWeights({ ...base, [key]: value });
  };

  const sliders: Array<{
    key: keyof ImpactWeights;
    title: string;
    subtitle: string;
    color: string;
  }> = [
    {
      key: 'cpu',
      title: 'CPU 争用',
      subtitle: '整机多核占比 + 单核饱和度，同时识别多核吃满与单核主线程阻塞',
      color: '#38bdf8'
    },
    {
      key: 'memory',
      title: '内存与压力',
      subtitle: '物理内存占用 + 缺页换入，结合系统内存压力 (macOS Pressure / Linux PSI / Swap) 动态缩放',
      color: '#a78bfa'
    },
    {
      key: 'diskIO',
      title: '磁盘 I/O 阻塞',
      subtitle: '磁盘读写吞吐（写入 1.25× 加权）+ 不可中断磁盘等待 (U/D 状态)',
      color: '#2dd4bf'
    },
    {
      key: 'responsiveness',
      title: '唤醒与线程开销',
      subtitle: 'CPU 空闲唤醒 / 上下文切换频率 + 线程数膨胀（参考 Apple Energy Impact）',
      color: '#fbbf24'
    }
  ];

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 backdrop-blur-sm p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-2xl max-h-[86vh] flex flex-col rounded-2xl bg-slate-900 border border-slate-700/80 shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-slate-800">
          <div>
            <h2 className="text-sm font-semibold text-slate-100">
              卡顿影响分数 · 多维权重与算法说明
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              实时调节四个维度的权重分配，适配不同使用场景（macOS / Windows / Linux 统一引擎）
            </p>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-lg hover:bg-slate-800 text-slate-400 hover:text-slate-100 transition cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-5">
          {/* Presets */}
          <div className="space-y-2">
            <h3 className="text-xs font-semibold text-slate-300">评分策略预设</h3>
            <div className="grid grid-cols-3 gap-2">
              {SCORING_PRESETS.map((p) => {
                const selected = preset === p.id;
                return (
                  <button
                    key={p.id}
                    onClick={() => onChangePreset(p.id)}
                    className={`p-2.5 rounded-xl text-left border transition cursor-pointer ${
                      selected
                        ? 'bg-sky-500/15 border-sky-500/60'
                        : 'bg-slate-950/60 border-slate-800 hover:border-slate-700'
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold text-slate-100">{p.label}</span>
                      {selected && <CheckCircle2 className="w-3.5 h-3.5 text-sky-400" />}
                    </div>
                    <p className="text-[10px] text-slate-400 mt-1 line-clamp-2 leading-relaxed">
                      {p.description}
                    </p>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Sliders */}
          <div className="p-3.5 rounded-xl bg-slate-950/60 border border-slate-800 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-semibold text-slate-300">维度权重分配</h3>
              {preset === 'adaptive' ? (
                <span className="text-[11px] text-sky-400">
                  智能自适应：下方为当前系统负载下的实时生效权重
                </span>
              ) : (
                <button
                  onClick={() => {
                    onChangePreset('balanced');
                    onChangeCustomWeights({ ...PRESET_WEIGHTS.balanced });
                  }}
                  className="text-[11px] text-sky-400 hover:underline cursor-pointer"
                >
                  恢复均衡默认
                </button>
              )}
            </div>

            {sliders.map((item) => {
              const sliderVal =
                preset === 'custom' ? customWeights[item.key] : effectiveWeights[item.key];
              return (
                <div key={item.key} className="space-y-1">
                  <div className="flex items-center justify-between text-xs">
                    <span className="flex items-center gap-2 font-medium text-slate-200">
                      <span
                        className="w-2 h-2 rounded-full"
                        style={{ backgroundColor: item.color }}
                      />
                      {item.title}
                    </span>
                    <span className="tabular-nums font-semibold" style={{ color: item.color }}>
                      生效占比 {Math.round(effectiveWeights[item.key] * 100)}%
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.05}
                    value={sliderVal}
                    onChange={(e) => updateSlider(item.key, Number.parseFloat(e.target.value))}
                    className="w-full accent-sky-500 cursor-pointer"
                  />
                  <p className="text-[10px] text-slate-500">{item.subtitle}</p>
                </div>
              );
            })}
          </div>

          {/* Historical Window */}
          <div className="flex items-center justify-between p-3.5 rounded-xl bg-slate-950/60 border border-slate-800">
            <div>
              <div className="text-xs font-semibold text-slate-200">历史滑动计算窗口</div>
              <div className="text-[10px] text-slate-500">
                基于时间衰减均值 + P90 融合历史数据评分，避免瞬时快照抖动误报
              </div>
            </div>
            <div className="flex items-center gap-1 bg-slate-900 p-1 rounded-lg border border-slate-800">
              {HISTORY_WINDOW_OPTIONS.map((opt) => (
                <button
                  key={opt.seconds}
                  onClick={() => onChangeHistoryWindow(opt.seconds)}
                  className={`px-2 py-1 rounded-md text-xs transition cursor-pointer ${
                    historyWindowSeconds === opt.seconds
                      ? 'bg-sky-500/20 text-sky-300 font-medium'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          {/* Sampling Interval */}
          <div className="flex items-center justify-between p-3.5 rounded-xl bg-slate-950/60 border border-slate-800">
            <div>
              <div className="text-xs font-semibold text-slate-200">采样刷新频率</div>
              <div className="text-[10px] text-slate-500">
                更短的间隔响应更快，但后台采样开销略高
              </div>
            </div>
            <div className="flex items-center gap-1 bg-slate-900 p-1 rounded-lg border border-slate-800">
              {[1000, 2000, 3000, 5000].map((ms) => (
                <button
                  key={ms}
                  onClick={() => onChangeRefreshInterval(ms)}
                  className={`px-2.5 py-1 rounded-md text-xs transition cursor-pointer ${
                    refreshIntervalMs === ms
                      ? 'bg-sky-500/20 text-sky-300 font-medium'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {ms / 1000} 秒
                </button>
              ))}
            </div>
          </div>

          {/* Formula Card */}
          <div className="p-3.5 rounded-xl bg-sky-500/[0.06] border border-sky-500/25 space-y-1.5 text-xs text-slate-300">
            <div className="flex items-center gap-1.5 font-semibold text-sky-300">
              <Sigma className="w-4 h-4" />
              评分算法与跨平台采集说明
            </div>
            <p className="text-[11px] leading-relaxed text-slate-400">
              1. <strong>指数饱和归一化</strong>：各维度通过 100 × (1 − e^(−x/k)) 映射到 0–100
              分，避免极端离群值压扁量程。
              <br />
              2. <strong>系统压力感知</strong>：macOS 读取内核
              kern.memorystatus_vm_pressure_level 与 vm.swapusage；Linux 读取 /proc/pressure/memory
              (PSI)；Windows 结合内存占比与 PageFile。内存充裕时降低误报（×0.70），压力偏高时动态放大（×1.35~×1.70）。
              <br />
              3. <strong>加权均值 + 短板放大</strong>：总分 = 0.65 × 加权均值 + 0.35 ×
              最高单项瓶颈分，保证单一维度严重卡死（如 400% CPU）不会被稀释。
              <br />
              4. <strong>进程树聚合</strong>：父节点汇总「自身 +
              全部子孙进程」的资源后重新评分，精准定位多进程应用家族。
              <br />
              5. <strong>历史滑动窗口平滑</strong>：默认基于最近 30 秒历史采样（可切换 15s / 30s /
              1m / 3m / 实时），CPU 与 I/O 采用「75% 指数时间衰减均值 + 25% P90
              高分位」，内存采用时间衰减均值，既过滤单次瞬时毛刺，又能敏感捕捉持续高负载与周期性卡顿。
            </p>
          </div>
        </div>

        {/* Footer */}
        <div className="flex justify-end px-5 py-3 border-t border-slate-800 bg-slate-900/80">
          <button
            onClick={onClose}
            className="px-4 py-1.5 rounded-lg text-xs font-medium bg-sky-500 hover:bg-sky-400 text-slate-950 transition cursor-pointer"
          >
            完成
          </button>
        </div>
      </div>
    </div>
  );
};
