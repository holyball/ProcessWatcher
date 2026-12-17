export function formatBytes(bytes: number): string {
  const b = Math.max(0, bytes);
  if (b >= 1_073_741_824) return `${(b / 1_073_741_824).toFixed(2)} GB`;
  if (b >= 1_048_576) return `${(b / 1_048_576).toFixed(1)} MB`;
  if (b >= 1024) return `${Math.round(b / 1024)} KB`;
  return `${Math.round(b)} B`;
}

export function formatBytesPerSec(rate: number): string {
  const r = Math.max(0, rate);
  if (r >= 1_073_741_824) return `${(r / 1_073_741_824).toFixed(1)} GB/s`;
  if (r >= 1_048_576) return `${(r / 1_048_576).toFixed(1)} MB/s`;
  if (r >= 1024) return `${Math.round(r / 1024)} KB/s`;
  if (r >= 1) return `${Math.round(r)} B/s`;
  return '0 B/s';
}

export function formatCPU(percent: number): string {
  const p = Math.max(0, percent);
  return p >= 100 ? `${Math.round(p)}%` : `${p.toFixed(1)}%`;
}

export function formatPlatformName(platform: string): string {
  switch (platform) {
    case 'darwin':
      return 'macOS';
    case 'win32':
      return 'Windows';
    case 'linux':
      return 'Linux';
    default:
      return platform;
  }
}
