import os from 'node:os';

export interface CPUTickSnapshot {
  user: number;
  sys: number;
  idle: number;
  total: number;
}

export function readNodeCPUDeltas(prev: CPUTickSnapshot | null): {
  userPercent: number;
  systemPercent: number;
  idlePercent: number;
  totalPercent: number;
  nextSnapshot: CPUTickSnapshot;
} {
  const cpus = os.cpus();
  let user = 0;
  let sys = 0;
  let idle = 0;
  let total = 0;

  for (const cpu of cpus) {
    user += cpu.times.user + cpu.times.nice;
    sys += cpu.times.sys + cpu.times.irq;
    idle += cpu.times.idle;
    total += cpu.times.user + cpu.times.nice + cpu.times.sys + cpu.times.irq + cpu.times.idle;
  }

  const nextSnapshot: CPUTickSnapshot = { user, sys, idle, total };

  if (!prev || total <= prev.total) {
    const denom = Math.max(1, total);
    const u = (user / denom) * 100;
    const s = (sys / denom) * 100;
    const i = (idle / denom) * 100;
    return {
      userPercent: u,
      systemPercent: s,
      idlePercent: i,
      totalPercent: Math.min(100, u + s),
      nextSnapshot
    };
  }

  const dUser = Math.max(0, user - prev.user);
  const dSys = Math.max(0, sys - prev.sys);
  const dIdle = Math.max(0, idle - prev.idle);
  const dTotal = Math.max(1, dUser + dSys + dIdle);

  const userPercent = (dUser / dTotal) * 100;
  const systemPercent = (dSys / dTotal) * 100;
  const idlePercent = (dIdle / dTotal) * 100;

  return {
    userPercent,
    systemPercent,
    idlePercent,
    totalPercent: Math.min(100, userPercent + systemPercent),
    nextSnapshot
  };
}
