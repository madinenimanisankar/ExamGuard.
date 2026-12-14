// Configurable, versioned Windows/cross-platform Remote Assistance Application Registry.
// Covers Remote Desktop, Remote Gaming/Control, VNC, Windows Remote Access, Browser-Based, and Enterprise Support.
const REGISTRY_VERSION = '2026.12.14';

const APPLICATION_REGISTRY = [
  // ---- REMOTE DESKTOP ----
  {
    id: 'anydesk',
    name: 'AnyDesk',
    category: 'remote_desktop',
    executables: ['anydesk.exe', 'anydesk'],
    aliases: ['anydesk', 'philandro'],
    publishers: ['AnyDesk Software GmbH', 'philandro Software GmbH'],
    expectedSigners: ['AnyDesk Software GmbH', 'philandro Software GmbH'],
    productHints: ['anydesk'],
    services: ['AnyDesk', 'AnyDesk Service'],
    ports: [6568, 7070],
    windowTitles: ['anydesk'],
    detectionMethods: ['process_name', 'pe_metadata', 'authenticode', 'service', 'network_port', 'window_title'],
    confidence: 0.95,
    severity: 'high',
    limitations: 'Portable AnyDesk may run without installing a Windows service; detected via process/PE metadata/network 7070.',
  },
  {
    id: 'teamviewer',
    name: 'TeamViewer',
    category: 'remote_desktop',
    executables: ['teamviewer.exe', 'teamviewer_service.exe', 'teamviewer_desktop.exe', 'tv_w32.exe', 'tv_x64.exe', 'teamviewer'],
    aliases: ['teamviewer'],
    publishers: ['TeamViewer Germany GmbH', 'TeamViewer GmbH'],
    expectedSigners: ['TeamViewer Germany GmbH', 'TeamViewer GmbH'],
    productHints: ['teamviewer'],
    services: ['TeamViewer'],
    ports: [5938],
    windowTitles: ['teamviewer'],
    detectionMethods: ['process_name', 'pe_metadata', 'authenticode', 'service', 'network_port', 'window_title'],
    confidence: 0.95,
    severity: 'high',
    limitations: 'TeamViewer QuickSupport runs without service installation; detected via PE metadata, TeamViewer_Desktop child process, and TCP 5938.',
  },
  {
    id: 'rustdesk',
    name: 'RustDesk',
    category: 'remote_desktop',
    executables: ['rustdesk.exe', 'rustdesk'],
    aliases: ['rustdesk'],
    publishers: ['RustDesk', 'Purslane Ltd'],
    expectedSigners: ['RustDesk', 'Purslane Ltd'],
    productHints: ['rustdesk'],
    services: ['RustDesk', 'rustdesk'],
    ports: [21115, 21116, 21117, 21118, 21119],
    windowTitles: ['rustdesk'],
    detectionMethods: ['process_name', 'pe_metadata', 'authenticode', 'service', 'network_port', 'window_title'],
    confidence: 0.94,
    severity: 'high',
    limitations: 'Self-hosted RustDesk relays on custom ports avoid fixed ports; still caught via process/PE metadata and parent-child tray.',
  },
  {
    id: 'splashtop',
    name: 'Splashtop',
    category: 'remote_desktop',
    executables: ['srserver.exe', 'srservice.exe', 'sragent.exe', 'splashtop.exe', 'strwinclt.exe'],
    aliases: ['splashtop', 'srserver', 'sragent'],
    publishers: ['Splashtop Inc.'],
    expectedSigners: ['Splashtop Inc.'],
    productHints: ['splashtop', 'streamer'],
    services: ['SplashtopRemoteService', 'Splashtop Streamer'],
    ports: [6783, 6784, 6785],
    windowTitles: ['splashtop'],
    detectionMethods: ['process_name', 'pe_metadata', 'authenticode', 'service', 'network_port', 'window_title'],
    confidence: 0.92,
    severity: 'high',
    limitations: 'Splashtop SOS portable binaries run without installing SplashtopRemoteService.',
  },

  // ---- REMOTE GAMING / CONTROL ----
  {
    id: 'parsec',
    name: 'Parsec',
    category: 'remote_gaming',
    executables: ['parsecd.exe', 'pservice.exe', 'parsec.exe', 'parsecd'],
    aliases: ['parsec', 'parsecd', 'pservice'],
    publishers: ['Parsec Cloud, Inc.', 'Unity Technologies'],
    expectedSigners: ['Parsec Cloud, Inc.', 'Unity'],
    productHints: ['parsec', 'parsec cloud'],
    services: ['Parsec'],
    ports: [8000, 8001, 8002],
    windowTitles: ['parsec'],
    virtualDrivers: ['parsec virtual', 'parsecvda'],
    detectionMethods: ['process_name', 'pe_metadata', 'authenticode', 'service', 'network_port', 'virtual_display', 'window_title'],
    confidence: 0.96,
    severity: 'high',
    limitations: 'Parsec uses dynamic UDP ports over P2P/TURN; Parsec Virtual Display Adapter + parsecd/pservice reliably indicate session activity.',
  },
  {
    id: 'moonlight',
    name: 'Moonlight / Sunshine',
    category: 'remote_gaming',
    executables: ['moonlight.exe', 'sunshine.exe', 'moonlight', 'sunshine'],
    aliases: ['moonlight', 'sunshine gamestream'],
    publishers: ['Moonlight Game Streaming Project', 'LizardByte'],
    expectedSigners: ['Moonlight', 'LizardByte'],
    productHints: ['moonlight', 'sunshine'],
    services: ['SunshineService', 'sunshinesvc'],
    ports: [47984, 47989, 47990, 47998, 47999, 48000, 48010],
    windowTitles: ['moonlight'],
    detectionMethods: ['process_name', 'pe_metadata', 'service', 'network_port', 'window_title'],
    confidence: 0.9,
    severity: 'high',
    limitations: 'Sunshine host service listens on 47984-48010; Moonlight client connects outward when viewing another machine.',
  },

  // ---- VNC ----
  {
    id: 'tightvnc',
    name: 'TightVNC',
    category: 'vnc',
    executables: ['tvnserver.exe', 'tvnviewer.exe', 'tightvnc.exe'],
    aliases: ['tightvnc', 'tvnserver', 'tvnviewer', 'glavsoft'],
    publishers: ['GlavSoft LLC'],
    expectedSigners: ['GlavSoft'],
    productHints: ['tightvnc'],
    services: ['tvnserver'],
    ports: [5800, 5900, 5901, 5902],
    windowTitles: ['tightvnc'],
    virtualDrivers: ['tightvnc', 'mirage driver'],
    detectionMethods: ['process_name', 'pe_metadata', 'service', 'network_port', 'virtual_display', 'window_title'],
    confidence: 0.96,
    severity: 'high',
    limitations: 'Custom RFB ports bypass port-only detection, but PE OriginalFilename (tvnserver.exe) and Mirror Driver still expose it.',
  },
  {
    id: 'ultravnc',
    name: 'UltraVNC',
    category: 'vnc',
    executables: ['winvnc.exe', 'vncviewer.exe', 'uvnc_settings.exe'],
    aliases: ['ultravnc', 'uvnc', 'winvnc'],
    publishers: ['UltraVNC', 'uvnc bvba'],
    expectedSigners: ['UltraVNC', 'uvnc'],
    productHints: ['ultravnc'],
    services: ['uvnc_service', 'winvnc'],
    ports: [5800, 5900],
    windowTitles: ['ultravnc'],
    virtualDrivers: ['mirage driver'],
    detectionMethods: ['process_name', 'pe_metadata', 'service', 'network_port', 'virtual_display', 'window_title'],
    confidence: 0.93,
    severity: 'high',
    limitations: 'winvnc.exe is shared across VNC forks; ProductName differentiates UltraVNC from TightVNC/RealVNC.',
  },
  {
    id: 'realvnc',
    name: 'RealVNC',
    category: 'vnc',
    executables: ['vncserver.exe', 'vncserverui.exe', 'vncviewer.exe', 'vncagent.exe'],
    aliases: ['realvnc', 'vnc connect', 'vncserver'],
    publishers: ['RealVNC Limited', 'RealVNC Ltd'],
    expectedSigners: ['RealVNC'],
    productHints: ['realvnc', 'vnc connect', 'vnc server', 'vnc viewer'],
    services: ['vncserver', 'RealVNC'],
    ports: [5900, 5999],
    windowTitles: ['realvnc', 'vnc viewer'],
    detectionMethods: ['process_name', 'pe_metadata', 'authenticode', 'service', 'network_port', 'window_title'],
    confidence: 0.94,
    severity: 'high',
    limitations: 'RealVNC Cloud connections relay via outbound TLS 443; service/process/PE metadata still exposes active runtime.',
  },

  // ---- WINDOWS REMOTE ACCESS ----
  {
    id: 'windows_rdp',
    name: 'Windows Remote Desktop (RDP)',
    category: 'windows_remote',
    executables: ['mstsc.exe', 'rdpclip.exe', 'tstheme.exe', 'msrdc.exe', 'msrdcw.exe'],
    aliases: ['mstsc', 'rdpclip', 'remote desktop connection'],
    publishers: ['Microsoft Corporation'],
    expectedSigners: ['Microsoft Windows', 'Microsoft Corporation'],
    productHints: ['remote desktop connection', 'microsoft remote desktop'],
    services: ['TermService'],
    ports: [3389],
    windowTitles: ['remote desktop connection', 'remote desktop'],
    detectionMethods: ['win32_session', 'qwinsta', 'process_name', 'network_port', 'window_title'],
    confidence: 0.98,
    severity: 'critical',
    limitations: 'TermService is normally present on Windows; only SM_REMOTESESSION=true, active ICA/RDP qwinsta sessions, rdpclip, or mstsc indicate an active session.',
  },
  {
    id: 'quick_assist',
    name: 'Microsoft Quick Assist',
    category: 'windows_remote',
    executables: ['quickassist.exe', 'msra.exe'],
    aliases: ['quickassist', 'msra', 'quick assist'],
    publishers: ['Microsoft Corporation'],
    expectedSigners: ['Microsoft Corporation', 'Microsoft Windows'],
    productHints: ['quick assist', 'windows remote assistance'],
    services: [],
    ports: [],
    windowTitles: ['quick assist', 'windows remote assistance'],
    detectionMethods: ['process_name', 'pe_metadata', 'window_title', 'command_line'],
    confidence: 0.95,
    severity: 'high',
    limitations: 'Quick Assist uses HTTPS 443 WebRTC/SignalR; process execution + window title is required because port 443 alone is normal traffic.',
  },

  // ---- BROWSER-BASED ----
  {
    id: 'chrome_remote_desktop',
    name: 'Google Chrome Remote Desktop',
    category: 'browser_remote',
    executables: [
      'remoting_host.exe',
      'remoting_native_messaging_host.exe',
      'remoting_desktop.exe',
      'remoting_start_host.exe',
      'remoting_user_session.exe',
      'remoting_assistance_host.exe',
      'remoting_host',
    ],
    aliases: [
      'remoting_host',
      'remoting_native_messaging_host',
      'remoting_desktop',
      'remoting_start_host',
      'remoting_user_session',
      'remoting_assistance_host',
      'chromoting',
      'chrome remote desktop',
      'chromeremotedesktop',
      'inomeogfingihgjfjlpeplalcfajhgai',
      'remotedesktop.google.com',
    ],
    publishers: ['Google LLC'],
    expectedSigners: ['Google LLC'],
    productHints: ['chrome remote desktop', 'chromoting'],
    services: ['chromoting'],
    ports: [],
    windowTitles: ['chrome remote desktop', 'remotedesktop.google.com'],
    virtualDrivers: ['chrome remote desktop'],
    detectionMethods: ['process_name', 'pe_metadata', 'service', 'window_title', 'command_line', 'parent_child'],
    confidence: 0.95,
    severity: 'high',
    limitations: 'Browser-only outgoing client tabs inside non-active Chrome tabs cannot be enumerated without inspecting browser history; active Chrome Remote Desktop Host, Support Host, or open CRD windows are detected.',
  },

  // ---- ENTERPRISE REMOTE SUPPORT ----
  {
    id: 'connectwise_control',
    name: 'ConnectWise Control (ScreenConnect)',
    category: 'enterprise_support',
    executables: ['screenconnect.clientservice.exe', 'screenconnect.windowsclient.exe', 'screenconnect.service.exe'],
    aliases: ['screenconnect', 'connectwise control'],
    publishers: ['ConnectWise, LLC', 'Elsinore Technologies'],
    expectedSigners: ['ConnectWise'],
    productHints: ['screenconnect', 'connectwise control'],
    services: ['ScreenConnect Client'],
    ports: [8040, 8041],
    windowTitles: ['screenconnect', 'connectwise control'],
    detectionMethods: ['process_name', 'pe_metadata', 'authenticode', 'service', 'network_port', 'window_title'],
    confidence: 0.93,
    severity: 'high',
    limitations: 'ScreenConnect service names include random instance IDs; matched by prefix/PE metadata.',
  },
  {
    id: 'dwservice',
    name: 'DWService',
    category: 'enterprise_support',
    executables: ['dwagent.exe', 'dwagsvc.exe', 'dwagent'],
    aliases: ['dwservice', 'dwagent', 'dwagsvc'],
    publishers: ['DWService'],
    expectedSigners: ['DWService'],
    productHints: ['dwservice', 'dwagent'],
    services: ['DWAgent'],
    ports: [],
    windowTitles: ['dwservice', 'dwagent'],
    detectionMethods: ['process_name', 'pe_metadata', 'service', 'window_title'],
    confidence: 0.92,
    severity: 'high',
    limitations: 'DWAgent communicates over outbound HTTPS 443; detected via agent process, service, and PE metadata.',
  },

  // ---- SCREEN CAPTURE / RECORDING (COMPANION) ----
  {
    id: 'obs_studio',
    name: 'OBS Studio',
    category: 'screen_share',
    executables: ['obs64.exe', 'obs32.exe', 'obs'],
    aliases: ['obs64', 'obs32'],
    publishers: ['OBS Project', 'Hugh Bailey'],
    expectedSigners: ['OBS Project'],
    productHints: ['obs studio'],
    services: [],
    ports: [4455],
    windowTitles: ['obs studio'],
    detectionMethods: ['process_name', 'pe_metadata', 'window_title'],
    confidence: 0.9,
    severity: 'medium',
    limitations: 'Virtual camera drivers may persist when OBS is closed; only active OBS runtime triggers signals.',
  },
];

// Known legitimate software & Windows accessibility tools that must NOT be falsely flagged.
const ACCESSIBILITY_AND_BENIGN_ALLOWLIST = [
  'narrator.exe',
  'magnify.exe',
  'osk.exe',
  'nvda.exe',
  'jaws',
  'sapisvr.exe',
  'ctfmon.exe',
  'textinputhost.exe',
  'examguard-agent.exe',
  'microsoftedgeupdate.exe',
];

function getRegistrySummary() {
  return {
    registryVersion: REGISTRY_VERSION,
    applications: APPLICATION_REGISTRY.map((a) => ({
      id: a.id,
      name: a.name,
      category: a.category,
      severity: a.severity,
      confidence: a.confidence,
      executables: a.executables,
      services: a.services,
      ports: a.ports,
      detectionMethods: a.detectionMethods,
      limitations: a.limitations,
    })),
  };
}

const GENERIC_PLATFORM_PUBLISHERS = new Set([
  'microsoft corporation',
  'microsoft windows',
  'google llc',
  'unity technologies',
]);

function findRegistryMatch(text, prohibitedList = []) {
  const lower = String(text || '').trim().toLowerCase();
  if (!lower) return null;

  for (const app of APPLICATION_REGISTRY) {
    const specificPublishers = (app.publishers || []).filter(
      (p) => !GENERIC_PLATFORM_PUBLISHERS.has(String(p || '').trim().toLowerCase())
    );
    const tokens = [
      ...(app.executables || []),
      ...(app.aliases || []),
      ...specificPublishers,
      ...(app.productHints || []),
    ];
    for (const tok of tokens) {
      if (tok && lower.includes(tok.toLowerCase())) {
        return {
          appId: app.id,
          name: app.name,
          category: app.category,
          type: app.category === 'screen_share' ? 'screen_share' : 'remote_desktop',
          severity: app.severity,
          confidence: app.confidence,
          check: 'os_process',
        };
      }
    }
  }

  for (const custom of prohibitedList) {
    const token = String(custom || '').trim().toLowerCase();
    if (token.length >= 3 && lower.includes(token)) {
      return {
        appId: `custom:${token}`,
        name: `Prohibited app (${custom})`,
        category: 'prohibited_app',
        type: 'prohibited_app',
        severity: 'high',
        confidence: 0.85,
        check: 'prohibited_list',
      };
    }
  }

  return null;
}

module.exports = {
  REGISTRY_VERSION,
  APPLICATION_REGISTRY,
  ACCESSIBILITY_AND_BENIGN_ALLOWLIST,
  getRegistrySummary,
  findRegistryMatch,
};
