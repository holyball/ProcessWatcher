import { describe, expect, it } from 'vitest';
import type { ProcessSample, SystemSnapshot } from '../src/shared/types';
import {
  computeImpactBreakdown,
  normalizeWeights,
  PRESET_WEIGHTS
} from '../src/shared/scoring';
import {
  buildProcessTree,
  filterProcessTree,
  flattenVisibleTree,
  getAncestryChain
} from '../src/shared/processTree';
import {
  collectActiveAppBundles,
  detectOrphanProcess,
  extractTopLevelAppBundlePath,
  isLikelyIntentionalDaemon,
  isMacOSSystemCorePath
} from '../src/shared/orphan';
import { SlidingWindowAggregator } from '../src/shared/historyAggregator';
import {
  parseDarwinPSOutput,
  parseLaunchctlList,
  parseLaunchctlPrintSystemServices,
  resolveDarwinDisplayName
} from '../src/main/collectors/darwin';
import { isSystemdServiceCgroup } from '../src/main/collectors/linux';
import {
  extractTrailingArgs,
  filterSafeTerminatePids,
  resolveRestartTarget
} from '../src/main/processControl';
import { buildPermissionReport, resolveMacSettingsURL } from '../src/main/permissions';

function makeSystem(overrides: Partial<SystemSnapshot> = {}): SystemSnapshot {
  return {
    timestamp: Date.now(),
    platform: 'darwin',
    hostname: 'test-mac',
    osRelease: '25.0.0',
    logicalCoreCount: 8,
    physicalCoreCount: 8,
    cpuUserPercent: 20,
    cpuSystemPercent: 5,
    cpuIdlePercent: 75,
    cpuTotalPercent: 25,
    totalMemoryBytes: 16 * 1024 * 1024 * 1024,
    usedMemoryBytes: 8 * 1024 * 1024 * 1024,
    activeMemoryBytes: 6 * 1024 * 1024 * 1024,
    wiredMemoryBytes: 1 * 1024 * 1024 * 1024,
    compressedMemoryBytes: 1 * 1024 * 1024 * 1024,
    freeMemoryBytes: 8 * 1024 * 1024 * 1024,
    swapUsedBytes: 0,
    swapTotalBytes: 2 * 1024 * 1024 * 1024,
    memoryUsedRatio: 0.5,
    memoryPressure: 'normal',
    loadAverage1m: 1.5,
    loadAverage5m: 1.4,
    loadAverage15m: 1.2,
    totalDiskReadBytesPerSec: 0,
    totalDiskWriteBytesPerSec: 0,
    processCount: 100,
    systemLagScore: 15,
    severity: 'low',
    ...overrides
  };
}

function makeSample(overrides: Partial<ProcessSample> & { pid: number; ppid: number; name: string }): ProcessSample {
  return {
    user: 'alice',
    command: `/usr/bin/${overrides.name}`,
    executablePath: `/usr/bin/${overrides.name}`,
    state: 'sleeping',
    isSystemProcess: false,
    cpuPercent: 0,
    memoryFootprintBytes: 50 * 1024 * 1024,
    residentMemoryBytes: 50 * 1024 * 1024,
    diskReadBytesPerSec: 0,
    diskWriteBytesPerSec: 0,
    idleWakeupsPerSec: 0,
    pageInsPerSec: 0,
    threadCount: 4,
    ...overrides
  };
}

describe('Impact Scoring Engine', () => {
  it('flags a runaway CPU process even when memory usage is small', () => {
    const sys = makeSystem({ cpuTotalPercent: 60 });
    const score = computeImpactBreakdown(
      {
        cpuPercent: 400,
        memoryBytes: 60 * 1024 * 1024,
        diskReadBytesPerSec: 0,
        diskWriteBytesPerSec: 0,
        idleWakeupsPerSec: 30,
        pageInsPerSec: 0,
        threadCount: 10,
        state: 'running'
      },
      sys,
      'balanced',
      PRESET_WEIGHTS.balanced
    );

    expect(score.dominantDimension).toBe('cpu');
    expect(score.cpuScore).toBeGreaterThan(80);
    expect(score.totalScore).toBeGreaterThan(55);
  });

  it('amplifies memory weight and score under critical memory pressure', () => {
    const normalSys = makeSystem({ memoryPressure: 'normal', memoryUsedRatio: 0.45, swapUsedBytes: 0 });
    const criticalSys = makeSystem({
      memoryPressure: 'critical',
      memoryUsedRatio: 0.92,
      swapUsedBytes: 5 * 1024 * 1024 * 1024
    });

    const input = {
      cpuPercent: 4,
      memoryBytes: 3 * 1024 * 1024 * 1024,
      diskReadBytesPerSec: 0,
      diskWriteBytesPerSec: 0,
      idleWakeupsPerSec: 15,
      pageInsPerSec: 30,
      threadCount: 12,
      state: 'sleeping' as const
    };

    const normal = computeImpactBreakdown(input, normalSys, 'adaptive', PRESET_WEIGHTS.balanced);
    const critical = computeImpactBreakdown(input, criticalSys, 'adaptive', PRESET_WEIGHTS.balanced);

    expect(critical.effectiveWeights.memory).toBeGreaterThan(normal.effectiveWeights.memory);
    expect(critical.memoryScore).toBeGreaterThan(normal.memoryScore + 25);
    expect(critical.totalScore).toBeGreaterThan(normal.totalScore + 20);
    expect(critical.dominantDimension).toBe('memory');
  });

  it('penalizes heavy disk write and uninterruptible I/O wait', () => {
    const sys = makeSystem();
    const score = computeImpactBreakdown(
      {
        cpuPercent: 12,
        memoryBytes: 200 * 1024 * 1024,
        diskReadBytesPerSec: 0,
        diskWriteBytesPerSec: 120 * 1_048_576,
        idleWakeupsPerSec: 10,
        pageInsPerSec: 0,
        threadCount: 6,
        state: 'uninterruptible'
      },
      sys,
      'ioFocus',
      PRESET_WEIGHTS.ioFocus
    );

    expect(score.dominantDimension).toBe('diskIO');
    expect(score.diskIOScore).toBeGreaterThan(90);
    expect(score.totalScore).toBeGreaterThan(60);
  });

  it('normalizes arbitrary custom weights', () => {
    const w = normalizeWeights({ cpu: 3, memory: 1, diskIO: 0, responsiveness: 0 });
    expect(w.cpu).toBeCloseTo(0.75);
    expect(w.memory).toBeCloseTo(0.25);
    expect(w.diskIO).toBe(0);
    expect(w.responsiveness).toBe(0);
  });
});

describe('Process Tree Builder & Aggregator', () => {
  it('aggregates multi-level descendant resources onto parent process', () => {
    const sys = makeSystem();
    const samples: ProcessSample[] = [
      makeSample({ pid: 0, ppid: 0, name: 'kernel_task', isSystemProcess: true, cpuPercent: 4 }),
      makeSample({ pid: 1, ppid: 0, name: 'launchd', isSystemProcess: true, cpuPercent: 1 }),
      makeSample({
        pid: 100,
        ppid: 1,
        name: 'Google Chrome',
        cpuPercent: 8,
        memoryFootprintBytes: 300_000_000
      }),
      makeSample({
        pid: 101,
        ppid: 100,
        name: 'Google Chrome Helper (Renderer)',
        cpuPercent: 150,
        memoryFootprintBytes: 2_400_000_000
      }),
      makeSample({
        pid: 102,
        ppid: 100,
        name: 'Google Chrome Helper (GPU)',
        cpuPercent: 40,
        memoryFootprintBytes: 700_000_000
      }),
      makeSample({
        pid: 103,
        ppid: 101,
        name: 'Wasm Worker',
        cpuPercent: 60,
        memoryFootprintBytes: 500_000_000
      }),
      makeSample({
        pid: 200,
        ppid: 1,
        name: 'Notes',
        cpuPercent: 0.5,
        memoryFootprintBytes: 60_000_000
      })
    ];

    const built = buildProcessTree({
      samples,
      system: sys,
      preset: 'balanced',
      customWeights: PRESET_WEIGHTS.balanced,
      flattenInitRoot: true
    });

    expect(built.roots[0].sample.pid).toBe(100);
    const chrome = built.roots[0];
    expect(chrome.descendantCount).toBe(3);
    expect(chrome.treeCPUPercent).toBeCloseTo(258);
    expect(chrome.treeMemoryBytes).toBe(3_900_000_000);
    expect(chrome.treeImpact.totalScore).toBeGreaterThan(chrome.selfImpact.totalScore + 25);

    const ancestry = getAncestryChain(103, built.nodesByPid, built.parentByPid);
    expect(ancestry.map((n) => n.sample.pid)).toEqual([0, 1, 100, 101, 103]);
  });

  it('retains ancestor branches and auto-expands on search', () => {
    const sys = makeSystem();
    const samples: ProcessSample[] = [
      makeSample({ pid: 1, ppid: 0, name: 'launchd', isSystemProcess: true }),
      makeSample({ pid: 500, ppid: 1, name: 'Cursor' }),
      makeSample({ pid: 501, ppid: 500, name: 'Cursor Helper' }),
      makeSample({ pid: 502, ppid: 501, name: 'tsserver' }),
      makeSample({ pid: 600, ppid: 1, name: 'Finder' })
    ];

    const built = buildProcessTree({
      samples,
      system: sys,
      preset: 'balanced',
      customWeights: PRESET_WEIGHTS.balanced,
      flattenInitRoot: true
    });

    const filtered = filterProcessTree({
      roots: built.roots,
      searchQuery: 'tsserver',
      hideSystemProcesses: false,
      onlyHighImpact: false,
      scope: 'subtree'
    });

    expect(filtered.roots.map((n) => n.sample.pid)).toEqual([500]);
    expect(filtered.autoExpandedPids.has(500)).toBe(true);
    expect(filtered.autoExpandedPids.has(501)).toBe(true);

    const rows = flattenVisibleTree(filtered.roots, filtered.autoExpandedPids);
    expect(rows.map((r) => [r.node.sample.pid, r.depth])).toEqual([
      [500, 0],
      [501, 1],
      [502, 2]
    ]);
  });
});

describe('Darwin PS Parser', () => {
  it('parses macOS app bundle paths containing spaces cleanly', () => {
    const sampleOutput = [
      '  120     1   501 alice   42.5  512000 R    /Applications/Google Chrome.app/Contents/MacOS/Google Chrome --type=renderer',
      '  121   120   501 alice  118.2 1024000 U    /Applications/Google Chrome.app/Contents/Frameworks/Google Chrome Framework.framework/Helpers/Google Chrome Helper --flag'
    ].join('\n');

    const rows = parseDarwinPSOutput(sampleOutput);
    expect(rows).toHaveLength(2);
    expect(rows[0].name).toBe('Google Chrome');
    expect(rows[0].executablePath).toBe('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome');
    expect(rows[0].cpuPercent).toBeCloseTo(42.5);
    expect(rows[1].ppid).toBe(120);
    expect(rows[1].state).toBe('uninterruptible');
  });

  it('parses macOS ps output with tty column', () => {
    const sampleOutput =
      '  901     1   501 alice  ??   65.0  409600 S    /Library/Java/JavaVirtualMachines/jdk-21.jdk/Contents/Home/bin/java -Xmx4g -jar service.jar';
    const rows = parseDarwinPSOutput(sampleOutput);
    expect(rows).toHaveLength(1);
    expect(rows[0].tty).toBe('??');
    expect(rows[0].name).toBe('java');
    expect(rows[0].cpuPercent).toBeCloseTo(65.0);
  });

  it('resolves macOS .app display names via Info.plist metadata without hardcoded runtime lists', () => {
    const sampleOutput = [
      '  301     1   501 alice  ??   12.0  320000 S    /Applications/MyIDE.app/Contents/MacOS/Electron',
      '  302   301   501 alice  ??   45.0  512000 R    /Applications/MyIDE.app/Contents/Frameworks/MyIDE Helper (Renderer).app/Contents/MacOS/MyIDE Helper (Renderer) --type=renderer',
      '  401     1   501 alice  ??    9.0  280000 S    /Applications/Visual Studio Code.app/Contents/MacOS/Electron /Users/alice/workspace',
      '  501   499   501 alice  s001  3.0  120000 S    /Users/alice/project/processWatcher/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron .'
    ].join('\n');

    const rows = parseDarwinPSOutput(sampleOutput);
    expect(rows).toHaveLength(4);
    expect(rows[0].name).toBe('MyIDE');
    expect(rows[0].executablePath).toBe('/Applications/MyIDE.app/Contents/MacOS/Electron');
    expect(rows[1].name).toBe('MyIDE Helper (Renderer)');
    expect(rows[2].name).toBe('Visual Studio Code');
    expect(rows[3].name).toBe('Electron (processWatcher)');

    // When Info.plist provides CFBundleDisplayName / CFBundleName, prefer it directly
    const plistMap = new Map<string, string>([
      ['/Applications/WeChat.app', '微信'],
      ['/Applications/Sample Studio.app', 'Sample Studio']
    ]);
    expect(
      resolveDarwinDisplayName(
        '/Applications/WeChat.app/Contents/MacOS/WeChat',
        '/Applications/WeChat.app/Contents/MacOS/WeChat',
        601,
        (p) => plistMap.get(p)
      )
    ).toBe('微信');
    expect(
      resolveDarwinDisplayName(
        '/Applications/Sample Studio.app/Contents/MacOS/sample-studio-desktop',
        '/Applications/Sample Studio.app/Contents/MacOS/sample-studio-desktop',
        602,
        (p) => plistMap.get(p)
      )
    ).toBe('Sample Studio');
  });

  it('parses launchctl list output into active managed PIDs', () => {
    const out = [
      'PID\tStatus\tLabel',
      '1029\t0\tcom.apple.Finder',
      '-\t0\tcom.apple.unloaded.agent',
      '2793\t0\tapplication.com.example.MyIDE.12345'
    ].join('\n');
    const pids = parseLaunchctlList(out);
    expect(pids.has(1029)).toBe(true);
    expect(pids.has(2793)).toBe(true);
    expect(pids.size).toBe(2);
  });

  it('parses active system-domain service PIDs from launchctl print system', () => {
    const out = [
      'system = {',
      '\ttype = system',
      '\tsubdomains = {',
      '\t\tpid/12345',
      '\t}',
      '\tservices = {',
      '\t\t       0      - \tcom.apple.rpmuxd',
      '\t\t     404      - \tcom.apple.loginwindow.6986BF12',
      '\t\t     407      - \tcom.apple.runningboardd',
      '\t}',
      '\tdisabled services = {',
      '\t\t"com.apple.ftpd" => disabled',
      '\t}',
      '}'
    ].join('\n');
    const pids = parseLaunchctlPrintSystemServices(out);
    expect(pids.has(404)).toBe(true);
    expect(pids.has(407)).toBe(true);
    expect(pids.has(0)).toBe(false);
    expect(pids.has(12345)).toBe(false);
    expect(pids.size).toBe(2);
  });

  it('identifies SIP system core paths without misclassifying /System/Applications user apps', () => {
    expect(
      isMacOSSystemCorePath('/System/Library/CoreServices/loginwindow.app/Contents/MacOS/loginwindow')
    ).toBe(true);
    expect(isMacOSSystemCorePath('/usr/libexec/trustd')).toBe(true);
    expect(isMacOSSystemCorePath('/System/Applications/Safari.app/Contents/MacOS/Safari')).toBe(false);
    expect(isMacOSSystemCorePath('/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge')).toBe(
      false
    );
  });
});

describe('Orphan Process Detection (OS-Native)', () => {
  it('detects any unmanaged PID 1 user process on macOS via launchctl ownership (no name list)', () => {
    const livePids = new Set([0, 1, 100, 200, 300, 400, 401]);

    // Unmanaged Java process reparented to PID 1
    const orphanJava = makeSample({
      pid: 200,
      ppid: 1,
      name: 'java',
      managedByInit: false
    });

    // Arbitrary custom binary reparented to PID 1 (proves zero hardcoded name dependency)
    const orphanCustom = makeSample({
      pid: 300,
      ppid: 1,
      name: 'my-custom-worker',
      managedByInit: false
    });

    // Legitimate GUI app / LaunchAgent registered in launchctl list
    const managedApp = makeSample({
      pid: 100,
      ppid: 1,
      name: 'MyIDE',
      managedByInit: true
    });

    // Normal child process whose parent shell is still alive
    const normalChild = makeSample({
      pid: 401,
      ppid: 400,
      name: 'java',
      managedByInit: false
    });

    expect(detectOrphanProcess(orphanJava, livePids, 'darwin').isOrphan).toBe(true);
    expect(detectOrphanProcess(orphanCustom, livePids, 'darwin').isOrphan).toBe(true);
    expect(detectOrphanProcess(managedApp, livePids, 'darwin').isOrphan).toBe(false);
    expect(detectOrphanProcess(normalChild, livePids, 'darwin').isOrphan).toBe(false);
  });

  it('uses Linux systemd cgroup unit membership to distinguish services from orphans', () => {
    expect(isSystemdServiceCgroup('0::/user.slice/user-1000.slice/user@1000.service/app.slice/foo.service')).toBe(true);
    expect(isSystemdServiceCgroup('0::/user.slice/user-1000.slice/session-2.scope')).toBe(false);
  });

  it('flags Windows processes whose parent PID is no longer alive', () => {
    const livePids = new Set([0, 4, 8888]);
    const deadParentJava = makeSample({
      pid: 8888,
      ppid: 7777,
      name: 'java.exe',
      executablePath: 'C:\\Program Files\\Java\\jdk\\bin\\java.exe',
      command: 'java.exe -jar worker.jar'
    });

    const res = detectOrphanProcess(deadParentJava, livePids, 'win32');
    expect(res.isOrphan).toBe(true);
    expect(res.reason).toContain('7777');
  });

  it('counts and filters orphan processes in tree builder', () => {
    const sys = makeSystem();
    const samples: ProcessSample[] = [
      makeSample({ pid: 1, ppid: 0, name: 'launchd', isSystemProcess: true }),
      makeSample({
        pid: 100,
        ppid: 1,
        name: 'Google Chrome',
        managedByInit: true
      }),
      makeSample({
        pid: 200,
        ppid: 1,
        name: 'java',
        managedByInit: false
      })
    ];

    const built = buildProcessTree({
      samples,
      system: sys,
      preset: 'balanced',
      customWeights: PRESET_WEIGHTS.balanced,
      flattenInitRoot: true
    });

    expect(built.totalOrphanCount).toBe(1);
    const filtered = filterProcessTree({
      roots: built.roots,
      searchQuery: '',
      hideSystemProcesses: false,
      onlyHighImpact: false,
      onlyOrphans: true,
      scope: 'subtree'
    });
    expect(filtered.roots.map((n) => n.sample.pid)).toEqual([200]);
  });

  it('never flags macOS loginwindow or active .app crashpad companions as orphans', () => {
    const sys = makeSystem({ platform: 'darwin' });
    const samples: ProcessSample[] = [
      makeSample({ pid: 1, ppid: 0, name: 'launchd', isSystemProcess: true }),
      // loginwindow running under user UID without launchctl list membership
      makeSample({
        pid: 404,
        ppid: 1,
        name: 'loginwindow',
        executablePath: '/System/Library/CoreServices/loginwindow.app/Contents/MacOS/loginwindow',
        command: '/System/Library/CoreServices/loginwindow.app/Contents/MacOS/loginwindow console',
        isSystemProcess: false,
        managedByInit: false
      }),
      // Running Microsoft Edge + its detached crashpad handler
      makeSample({
        pid: 94644,
        ppid: 1,
        name: 'Microsoft Edge',
        executablePath: '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
        command: '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
        managedByInit: true
      }),
      makeSample({
        pid: 94653,
        ppid: 1,
        name: 'msedge_crashpad_handler',
        executablePath:
          '/Applications/Microsoft Edge.app/Contents/Frameworks/Microsoft Edge Framework.framework/Versions/159/Helpers/msedge_crashpad_handler',
        command:
          '/Applications/Microsoft Edge.app/Contents/Frameworks/Microsoft Edge Framework.framework/Versions/159/Helpers/msedge_crashpad_handler --handshake-fd=5',
        managedByInit: false
      }),
      // Running DoubaoIme + its detached parfait_crash_handler
      makeSample({
        pid: 1240,
        ppid: 1,
        name: 'DoubaoIme',
        executablePath: '/Library/Input Methods/DoubaoIme.app/Contents/MacOS/DoubaoIme',
        command: '/Library/Input Methods/DoubaoIme.app/Contents/MacOS/DoubaoIme',
        managedByInit: true
      }),
      makeSample({
        pid: 1486,
        ppid: 1,
        name: 'parfait_crash_handler',
        executablePath:
          '/Library/Input Methods/DoubaoIme.app/Contents/Frameworks/Parfait.framework/Versions/A/Resources/parfait_crash_handler',
        command:
          '/Library/Input Methods/DoubaoIme.app/Contents/Frameworks/Parfait.framework/Versions/A/Resources/parfait_crash_handler --handshake-fd=37',
        managedByInit: false
      }),
      // Stale crashpad handler whose owning app (ClosedApp.app) has already exited
      makeSample({
        pid: 99999,
        ppid: 1,
        name: 'browser_crashpad_handler',
        executablePath:
          '/Applications/ClosedApp.app/Contents/Frameworks/Core.framework/Helpers/browser_crashpad_handler',
        command:
          '/Applications/ClosedApp.app/Contents/Frameworks/Core.framework/Helpers/browser_crashpad_handler',
        managedByInit: false
      })
    ];

    const built = buildProcessTree({
      samples,
      system: sys,
      preset: 'balanced',
      customWeights: PRESET_WEIGHTS.balanced,
      flattenInitRoot: true
    });

    expect(built.nodesByPid.get(404)?.isOrphan).toBe(false);
    expect(built.nodesByPid.get(94653)?.isOrphan).toBe(false);
    expect(built.nodesByPid.get(1486)?.isOrphan).toBe(false);

    const stale = built.nodesByPid.get(99999);
    expect(stale?.isOrphan).toBe(true);
    expect(stale?.orphanConfidence).toBe('high');
    expect(built.totalOrphanCount).toBe(1);
  });

  it('classifies intentional background daemons (adb / hdc) as uncertain confidence', () => {
    const livePids = new Set([0, 1, 5217, 73484]);

    const hdc = makeSample({
      pid: 5217,
      ppid: 1,
      name: 'hdc',
      executablePath: '',
      command: 'hdc -m -s ::ffff:127.0.0.1:8710',
      managedByInit: false
    });
    const adb = makeSample({
      pid: 73484,
      ppid: 1,
      name: 'adb',
      executablePath: '',
      command: 'adb -L tcp:5037 fork-server server --reply-fd 4',
      managedByInit: false
    });
    const gradleDaemon = makeSample({
      pid: 25494,
      ppid: 1,
      name: 'java',
      executablePath: '/Library/Java/JavaVirtualMachines/zulu-17.jdk/Contents/Home/bin/java',
      command:
        '/Library/Java/JavaVirtualMachines/zulu-17.jdk/Contents/Home/bin/java -Xmx6g org.gradle.launcher.daemon.bootstrap.GradleDaemon 7.5',
      managedByInit: false
    });

    expect(isLikelyIntentionalDaemon(hdc)).toBe(true);
    expect(isLikelyIntentionalDaemon(adb)).toBe(true);
    expect(isLikelyIntentionalDaemon(gradleDaemon)).toBe(true);

    const hdcRes = detectOrphanProcess(hdc, livePids, 'darwin');
    const adbRes = detectOrphanProcess(adb, livePids, 'darwin');
    const gradleRes = detectOrphanProcess(gradleDaemon, new Set([0, 1, 25494]), 'darwin');
    expect(hdcRes.isOrphan).toBe(true);
    expect(hdcRes.confidence).toBe('uncertain');
    expect(adbRes.isOrphan).toBe(true);
    expect(adbRes.confidence).toBe('uncertain');
    expect(gradleRes.isOrphan).toBe(true);
    expect(gradleRes.confidence).toBe('uncertain');

    expect(
      extractTopLevelAppBundlePath(
        '/Applications/ChatGPT.app/Contents/Frameworks/Codex Framework.framework/Helpers/browser_crashpad_handler'
      )
    ).toBe('/Applications/ChatGPT.app');
    expect(
      extractTopLevelAppBundlePath('/usr/bin/python --target=/Applications/Edge.app/Contents/MacOS/Edge')
    ).toBeNull();
    expect(collectActiveAppBundles([hdc, adb], livePids, 'darwin').size).toBe(0);
  });
});

describe('Process Restart Target Resolution', () => {
  it('resolves macOS .app Electron bundles to outer .app bundle for LaunchServices open', () => {
    const res = resolveRestartTarget(
      {
        pid: 301,
        name: 'MyIDE',
        executablePath: '/Applications/MyIDE.app/Contents/MacOS/Electron',
        command: '/Applications/MyIDE.app/Contents/MacOS/Electron',
        isSystemProcess: false,
        force: false
      },
      'darwin',
      9999
    );

    expect(res.error).toBeUndefined();
    expect(res.target?.kind).toBe('macAppBundle');
    expect(res.target?.launchPath).toBe('/Applications/MyIDE.app');
    expect(res.target?.displayTarget).toBe('MyIDE.app');
  });

  it('preserves executable and args for standalone CLI processes and dev-mode Electron', () => {
    const res = resolveRestartTarget(
      {
        pid: 450,
        name: 'node',
        executablePath: '/usr/local/bin/node',
        command: '/usr/local/bin/node server.js --port "8080"',
        isSystemProcess: false,
        force: false
      },
      'linux',
      9999
    );

    expect(res.target?.kind).toBe('executable');
    expect(res.target?.launchPath).toBe('/usr/local/bin/node');
    expect(res.target?.args).toEqual(['server.js', '--port', '8080']);
    expect(extractTrailingArgs('/bin/foo --bar "hello world"', '/bin/foo')).toEqual([
      '--bar',
      'hello world'
    ]);
  });

  it('blocks restarting protected system processes or self PID', () => {
    const selfRes = resolveRestartTarget(
      {
        pid: 9999,
        name: 'ProcessWatcher',
        executablePath: '/Applications/ProcessWatcher.app/Contents/MacOS/ProcessWatcher',
        command: '',
        isSystemProcess: false,
        force: false
      },
      'darwin',
      9999
    );
    expect(selfRes.target).toBeUndefined();
    expect(selfRes.error).toBeTruthy();

    const sysRes = resolveRestartTarget(
      {
        pid: 120,
        name: 'WindowServer',
        executablePath: '/System/Library/PrivateFrameworks/SkyLight.framework/Resources/WindowServer',
        command: '',
        isSystemProcess: true,
        force: false
      },
      'darwin',
      9999
    );
    expect(sysRes.target).toBeUndefined();
    expect(sysRes.error).toBeTruthy();
  });

  it('filters protected PIDs and deduplicates targets in batch orphan cleanup', () => {
    const mac = filterSafeTerminatePids([0, 1, 9999, 200, 200, 305], 'darwin', 9999);
    expect(mac.allowed).toEqual([200, 305]);
    expect(mac.rejected.map((r) => r.pid)).toEqual([0, 1, 9999]);

    const win = filterSafeTerminatePids([0, 4, 8888, 9999], 'win32', 9999);
    expect(win.allowed).toEqual([8888]);
    expect(win.rejected.map((r) => r.pid)).toEqual([0, 4, 9999]);
  });
});

describe('SlidingWindowAggregator (Historical Smoothing)', () => {
  it('dampens a single transient CPU spike while preserving sustained high load and instant values', () => {
    const agg = new SlidingWindowAggregator();
    const baseTime = 1_700_000_000_000;

    // 10 samples at 2s intervals (20s span):
    // PID 100 ("Sustained"): consistently 160% CPU
    // PID 200 ("Spiky"): 4% CPU for 9 ticks, then a single 280% burst on tick 10
    for (let i = 0; i < 10; i++) {
      const ts = baseTime + i * 2000;
      const spikyCPU = i === 9 ? 280 : 4;
      const sysCPU = i === 9 ? 75 : 22;

      agg.push({
        system: makeSystem({
          timestamp: ts,
          cpuTotalPercent: sysCPU,
          cpuUserPercent: sysCPU - 4,
          cpuSystemPercent: 4,
          cpuIdlePercent: 100 - sysCPU,
          systemLagScore: i === 9 ? 68 : 18
        }),
        processes: [
          makeSample({ pid: 100, ppid: 1, name: 'Sustained', cpuPercent: 160, memoryFootprintBytes: 2_000_000_000 }),
          makeSample({ pid: 200, ppid: 1, name: 'Spiky', cpuPercent: spikyCPU, memoryFootprintBytes: 300_000_000 })
        ]
      });
    }

    // In 30s historical window, Sustained (160%) must clearly outrank Spiky (single 280% blip)
    const windowed = agg.aggregate(30)!;
    const sustained = windowed.processes.find((p) => p.pid === 100)!;
    const spiky = windowed.processes.find((p) => p.pid === 200)!;

    expect(windowed.system.windowSeconds).toBe(30);
    expect(windowed.system.windowSampleCount).toBe(10);
    expect(sustained.cpuPercent).toBeGreaterThan(150);
    expect(spiky.cpuPercent).toBeLessThan(85);
    expect(sustained.cpuPercent).toBeGreaterThan(spiky.cpuPercent);
    // Raw instantaneous value is preserved for Inspector display
    expect(spiky.instantCpuPercent).toBe(280);
    expect(windowed.system.instantSystemLagScore).toBe(68);
    expect(windowed.system.systemLagScore).toBeLessThan(windowed.system.instantSystemLagScore!);

    // Switching immediately to realtime (0s) returns the raw latest tick without waiting
    const realtime = agg.aggregate(0)!;
    const rtSpiky = realtime.processes.find((p) => p.pid === 200)!;
    expect(rtSpiky.cpuPercent).toBe(280);
    expect(realtime.system.systemLagScore).toBe(68);
  });

  it('applies mild persistence damping to brand-new 1-tick processes', () => {
    const agg = new SlidingWindowAggregator();
    const baseTime = 1_700_000_000_000;

    for (let i = 0; i < 6; i++) {
      const procs = [
        makeSample({ pid: 100, ppid: 1, name: 'Steady', cpuPercent: 100 })
      ];
      if (i === 5) {
        procs.push(makeSample({ pid: 999, ppid: 1, name: 'BrandNewBlip', cpuPercent: 100 }));
      }
      agg.push({
        system: makeSystem({ timestamp: baseTime + i * 2000 }),
        processes: procs
      });
    }

    const res = agg.aggregate(30)!;
    const steady = res.processes.find((p) => p.pid === 100)!;
    const blip = res.processes.find((p) => p.pid === 999)!;
    expect(steady.cpuPercent).toBeCloseTo(100);
    expect(blip.cpuPercent).toBeLessThan(steady.cpuPercent);
    expect(blip.sampleCountInWindow).toBe(1);
  });
});

describe('Permission Diagnostics & Guidance', () => {
  it('marks standard macOS user as healthy for core monitoring while surfacing optional FDA/admin guidance', () => {
    const report = buildPermissionReport({
      platform: 'darwin',
      processCollectionOk: true,
      detailedMetricsOk: true,
      fullDiskAccessOk: false,
      isElevated: false
    });

    expect(report.hasCriticalIssue).toBe(false);
    expect(report.hasOptionalLimit).toBe(true);
    expect(report.items.find((i) => i.id === 'processCollection')?.status).toBe('granted');
    expect(report.items.find((i) => i.id === 'fullDiskAccess')?.settingsTarget).toBe('macFullDiskAccess');
    expect(resolveMacSettingsURL('macFullDiskAccess')).toContain('Privacy_AllFiles');
  });

  it('flags critical issue when core process enumeration is denied', () => {
    const report = buildPermissionReport({
      platform: 'linux',
      processCollectionOk: false,
      detailedMetricsOk: false,
      isElevated: false
    });

    expect(report.hasCriticalIssue).toBe(true);
    expect(report.items.find((i) => i.id === 'processCollection')?.status).toBe('denied');
    expect(report.items.some((i) => i.id === 'fullDiskAccess')).toBe(false);
  });
});
