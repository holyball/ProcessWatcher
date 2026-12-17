import React from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  Info,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  X
} from 'lucide-react';
import type { PermissionCheckItem, PermissionReport } from '../../shared/types';
import { formatPlatformName } from '../../shared/format';

interface PermissionGuideModalProps {
  open: boolean;
  isFirstLaunch: boolean;
  report: PermissionReport | null;
  isChecking: boolean;
  onRecheck: () => void;
  onOpenSettings: (target: 'macFullDiskAccess' | 'macPrivacy' | 'macLoginItems') => void;
  onClose: () => void;
}

export const PermissionGuideModal: React.FC<PermissionGuideModalProps> = ({
  open,
  isFirstLaunch,
  report,
  isChecking,
  onRecheck,
  onOpenSettings,
  onClose
}) => {
  if (!open) return null;

  const isMac = report?.platform === 'darwin';

  const statusBadge = (item: PermissionCheckItem) => {
    if (item.status === 'granted') {
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] font-semibold bg-emerald-500/15 text-emerald-300 border border-emerald-500/35">
          <CheckCircle2 className="w-3 h-3" />
          已就绪
        </span>
      );
    }
    if (item.status === 'denied') {
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] font-semibold bg-rose-500/15 text-rose-300 border border-rose-500/40">
          <AlertTriangle className="w-3 h-3" />
          需要授权
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] font-semibold bg-amber-500/15 text-amber-300 border border-amber-500/35">
        <Info className="w-3 h-3" />
        可选增强
      </span>
    );
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 backdrop-blur-sm p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-2xl max-h-[85vh] flex flex-col rounded-2xl bg-slate-900 border border-slate-700/80 shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-slate-800 bg-slate-950/60">
          <div className="flex items-center gap-2.5">
            <div
              className={`p-2 rounded-xl border ${
                report?.hasCriticalIssue
                  ? 'bg-rose-500/15 border-rose-500/35 text-rose-300'
                  : 'bg-emerald-500/15 border-emerald-500/35 text-emerald-300'
              }`}
            >
              {report?.hasCriticalIssue ? (
                <ShieldAlert className="w-4 h-4" />
              ) : (
                <ShieldCheck className="w-4 h-4" />
              )}
            </div>
            <div>
              <h2 className="text-sm font-semibold text-slate-100">
                {isFirstLaunch ? '欢迎使用 ProcessWatcher · 权限自检与授权引导' : '系统权限状态与授权引导'}
              </h2>
              <p className="text-[11px] text-slate-400 mt-0.5">
                {report
                  ? `当前平台：${formatPlatformName(report.platform)} · 无需盲目授权，下面列出各项能力的真实权限状态`
                  : '正在实时检测当前设备的系统权限…'}
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-lg hover:bg-slate-800 text-slate-400 hover:text-slate-100 transition cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain p-5 space-y-3.5">
          {report && (
            <div
              className={`p-3 rounded-xl border text-xs leading-relaxed ${
                report.hasCriticalIssue
                  ? 'bg-rose-500/10 border-rose-500/35 text-rose-200'
                  : 'bg-emerald-500/10 border-emerald-500/30 text-emerald-200'
              }`}
            >
              {report.hasCriticalIssue
                ? '检测到基础进程采集权限受限，请按下方红色标注项完成系统授权后点击「重新检测」。'
                : '核心卡顿监控、进程树聚合与本人应用/孤儿进程管理均已就绪，可直接开始使用；下方「可选增强」项按需授权即可。'}
            </div>
          )}

          {report?.items.map((item) => (
            <div
              key={item.id}
              className="p-3.5 rounded-xl bg-slate-950/75 border border-slate-800/90 space-y-2"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="text-xs font-semibold text-slate-100">{item.title}</span>
                  {item.required && (
                    <span className="text-[9.5px] px-1.5 py-0.2 rounded bg-slate-800 text-slate-300">
                      必需
                    </span>
                  )}
                </div>
                {statusBadge(item)}
              </div>

              <p className="text-[11.5px] text-slate-300">{item.summary}</p>

              {item.status !== 'granted' && (
                <div className="flex items-start justify-between gap-3 pt-1.5 border-t border-slate-800/70">
                  <p className="text-[11px] leading-relaxed text-slate-400 flex-1">
                    {item.guidance}
                  </p>
                  {item.settingsTarget && isMac && (
                    <button
                      onClick={() => onOpenSettings(item.settingsTarget!)}
                      className="shrink-0 flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11px] font-medium bg-sky-500/20 hover:bg-sky-500/30 text-sky-300 border border-sky-500/35 transition cursor-pointer"
                    >
                      <ExternalLink className="w-3 h-3" />
                      打开系统设置
                    </button>
                  )}
                </div>
              )}
            </div>
          ))}

          {isMac && (
            <div className="flex items-center justify-between gap-3 p-3.5 rounded-xl bg-slate-950/60 border border-slate-800/80">
              <div className="space-y-0.5">
                <div className="text-xs font-semibold text-slate-200">
                  开机自动启动与菜单栏常驻（可选）
                </div>
                <p className="text-[11px] text-slate-400">
                  如需开机自动在顶部状态栏监控卡顿，可将 ProcessWatcher 添加到 macOS「登录项」。
                </p>
              </div>
              <button
                onClick={() => onOpenSettings('macLoginItems')}
                className="shrink-0 flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11px] bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 transition cursor-pointer"
              >
                <ExternalLink className="w-3 h-3" />
                打开登录项
              </button>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between gap-2 px-5 py-3 border-t border-slate-800 bg-slate-950/80 shrink-0">
          <button
            disabled={isChecking}
            onClick={onRecheck}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 transition cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isChecking ? 'animate-spin text-sky-400' : ''}`} />
            {isChecking ? '检测中…' : '重新检测权限'}
          </button>

          <button
            onClick={onClose}
            className="px-4 py-1.5 rounded-lg text-xs font-medium bg-sky-500 hover:bg-sky-400 text-slate-950 transition cursor-pointer"
          >
            {isFirstLaunch ? '我知道了，开始监控' : '完成'}
          </button>
        </div>
      </div>
    </div>
  );
};
