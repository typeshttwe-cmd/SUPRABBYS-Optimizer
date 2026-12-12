import { defineTweaks, service } from './define';

const SVC_GUIDE =
  'https://learn.microsoft.com/en-us/windows-server/security/windows-services/security-guidelines-for-disabling-system-services-in-windows-server';

export default defineTweaks([
  // ───────────────────────────── Telemetry ─────────────────────────────
  {
    id: 'services.disable-diagtrack',
    name: 'Disable Connected User Experiences and Telemetry (DiagTrack)',
    description: 'Stops the service that collects and uploads Windows diagnostic data.',
    technical:
      'DiagTrack (Automatic) is the telemetry pipeline: it buffers ETW diagnostic events and uploads them to Microsoft, and is the ' +
      'process behind periodic CPU/disk/network bursts from "Connected User Experiences". Disabling it stops all diagnostic data ' +
      'upload regardless of edition. Side effects: Windows Insider builds are no longer offered, Diagnostic Data Viewer shows nothing, ' +
      'and some "Settings > Privacy > Diagnostics" options grey out. Windows Update and the Store keep working.',
    category: 'services',
    subcategory: 'Telemetry',
    impact: 'Low',
    risk: 'Low',
    restart: 'None',
    compatibility: {},
    tags: ['Recommended', 'Privacy'],
    actions: [service('DiagTrack', 'Disabled', 'Automatic')],
    references: [SVC_GUIDE],
  },
  {
    id: 'services.disable-dmwappushservice',
    name: 'Disable Device Management WAP Push service',
    description: 'Stops the WAP push message router used by MDM enrollment and telemetry routing.',
    technical:
      'dmwappushservice (Manual, trigger-start) routes Wireless Application Protocol push messages received by the device; it is ' +
      'used by MDM (Intune/Workplace) device management and historically to route telemetry. On an unmanaged home PC it has no ' +
      'visible function. Disabling it breaks MDM/Intune enrollment and policy push on work-managed devices.',
    category: 'services',
    subcategory: 'Telemetry',
    impact: 'Low',
    risk: 'Low',
    restart: 'None',
    compatibility: {},
    tags: ['Privacy'],
    actions: [service('dmwappushservice', 'Disabled', 'Manual')],
    warning: 'Do not apply on PCs managed by work/school (Intune, MDM).',
    references: [SVC_GUIDE],
  },
  {
    id: 'services.disable-wersvc',
    name: 'Disable Windows Error Reporting Service',
    description: 'Stops the service that collects crash data and submits error reports.',
    technical:
      'WerSvc (Manual, trigger-start) starts when an application crashes or hangs to collect dumps and queue reports for upload. ' +
      'Disabling it means crashes close without WER processing and no report is generated or sent. You lose local crash reports ' +
      'useful for diagnosing game/driver crashes (Event Viewer still logs Application Error events).',
    category: 'services',
    subcategory: 'Telemetry',
    impact: 'Low',
    risk: 'Low',
    restart: 'None',
    compatibility: {},
    tags: ['Privacy'],
    actions: [service('WerSvc', 'Disabled', 'Manual')],
    references: [SVC_GUIDE],
  },
  {
    id: 'services.disable-wisvc',
    name: 'Disable Windows Insider Service',
    description: 'Stops the service that manages Windows Insider Program builds.',
    technical:
      'wisvc (Manual, trigger-start) provides infrastructure for the Insider Program (flight enrollment, build delivery settings). ' +
      'It normally only runs when the Insider page in Settings is opened. Disabling it makes the Windows Insider Program page ' +
      'non-functional; no effect for non-Insiders.',
    category: 'services',
    subcategory: 'Telemetry',
    impact: 'Low',
    risk: 'Low',
    restart: 'None',
    compatibility: {},
    tags: ['Privacy'],
    actions: [service('wisvc', 'Disabled', 'Manual')],
    warning: 'Breaks the Windows Insider Program. Do not apply if you run Insider builds.',
  },

  // ───────────────────────────── Performance-related ─────────────────────────────
  {
    id: 'services.disable-sysmain',
    name: 'Disable SysMain (Superfetch)',
    description: 'Stops the memory-prefetching service that preloads frequently used apps into RAM.',
    technical:
      'SysMain (Automatic) tracks application usage and prefetches their pages into the standby list, and manages memory ' +
      'compression / ReadyBoot. On HDDs it materially speeds up app launches and boot; on SSD/NVMe the benefit is small, while its ' +
      'background I/O and occasional CPU use during gameplay can be undesirable. Disabling it also stops memory-compression ' +
      'management tasks, so systems with little RAM (≤8 GB) may page more. Keep it on HDD-based systems.',
    category: 'services',
    subcategory: 'Performance',
    impact: 'Low',
    risk: 'Low',
    restart: 'Recommended',
    compatibility: { requiresSsd: true, note: 'Keep enabled if Windows runs from an HDD or you have 8 GB RAM or less.' },
    tags: ['Gaming'],
    actions: [service('SysMain', 'Disabled', 'Automatic')],
    references: [SVC_GUIDE],
  },
  {
    id: 'services.disable-wsearch',
    name: 'Disable Windows Search indexing (WSearch)',
    description: 'Stops the background content indexer used by Start, Explorer and Outlook search.',
    technical:
      'WSearch (Automatic Delayed) runs SearchIndexer.exe, which crawls files and email and keeps an index database updated; it ' +
      'backs off when the user is active but can still cause disk/CPU activity after large file changes (game installs/updates). ' +
      'Disabled: Start still finds apps and settings, but file search in Start and Explorer becomes a slow non-indexed scan, Outlook ' +
      '(classic) and some Store apps lose fast search, and Explorer "Search" may be noticeably slower.',
    category: 'services',
    subcategory: 'Performance',
    impact: 'Low',
    risk: 'Moderate',
    restart: 'None',
    compatibility: {},
    tags: [],
    actions: [service('WSearch', 'Disabled', 'AutomaticDelayed')],
    warning: 'File search in Start/Explorer becomes slow and Outlook search degrades.',
    references: [SVC_GUIDE],
  },
  {
    id: 'services.disable-pcasvc',
    name: 'Disable Program Compatibility Assistant',
    description: 'Stops the service that monitors programs for known compatibility problems.',
    technical:
      'PcaSvc monitors launched programs and, when it detects known issues (e.g. legacy installers), offers to rerun them with ' +
      'compatibility settings; it also feeds the PcaPatchDbTask. Disabling it removes those prompts and a small amount of process-' +
      'launch monitoring. Old installers that relied on automatic shims may fail more obviously — apply compatibility mode manually.',
    category: 'services',
    subcategory: 'Performance',
    impact: 'Low',
    risk: 'Low',
    restart: 'None',
    compatibility: {},
    tags: [],
    actions: [service('PcaSvc', 'Disabled', 'Automatic')],
    references: [SVC_GUIDE],
  },
  {
    id: 'services.disable-diagnostic-policy',
    name: 'Disable Diagnostic Policy Service and diagnostic hosts',
    description: 'Stops the problem-detection framework that runs Windows troubleshooters and resource-usage tracking.',
    technical:
      'DPS (Automatic) runs the Windows Diagnostic Infrastructure scenarios and hosts the System Resource Usage Monitor (SRUM); ' +
      'WdiServiceHost and WdiSystemHost (Manual) host the actual diagnostic modules. Disabling them stops background problem detection ' +
      'and SRUM database writes. Breaks: built-in troubleshooters, network diagnostics ("Diagnose" on adapters), Task Manager ' +
      '"App history", and Settings battery/network data-usage statistics. Performance benefit is minor.',
    category: 'services',
    subcategory: 'Diagnostics',
    impact: 'Low',
    risk: 'Moderate',
    restart: 'Recommended',
    compatibility: {},
    tags: ['Advanced'],
    actions: [
      service('DPS', 'Disabled', 'Automatic'),
      service('WdiServiceHost', 'Disabled', 'Manual'),
      service('WdiSystemHost', 'Disabled', 'Manual'),
    ],
    warning: 'Troubleshooters, network diagnostics, App history and data-usage statistics stop working.',
    references: [SVC_GUIDE],
  },
  {
    id: 'services.manual-trkwks',
    name: 'Distributed Link Tracking Client: Manual',
    description: 'Stops the always-running service that tracks moved NTFS files across network computers.',
    technical:
      'TrkWks (Automatic) maintains links to NTFS files that move between volumes or computers in a domain so shortcuts/OLE links ' +
      'resolve. On a standalone home PC it has almost no use. Setting it to Manual stops it from starting at boot; shortcuts to ' +
      'moved files fall back to Explorer\'s normal search-based resolution.',
    category: 'services',
    subcategory: 'Performance',
    impact: 'Low',
    risk: 'Low',
    restart: 'None',
    compatibility: {},
    tags: [],
    actions: [service('TrkWks', 'Manual', 'Automatic')],
    references: [SVC_GUIDE],
  },

  // ───────────────────────────── Optional features ─────────────────────────────
  {
    id: 'services.disable-spooler',
    name: 'Disable Print Spooler',
    description: 'Stops the print spooler — only for PCs that never print.',
    technical:
      'Spooler (Automatic) queues print jobs and loads printer drivers into spoolsv.exe; it has been the source of serious ' +
      'vulnerabilities (PrintNightmare). Disabling it frees a resident process and reduces attack surface. All printing breaks, ' +
      'including "Microsoft Print to PDF", XPS writer and print preview in some apps; printers disappear from Settings.',
    category: 'services',
    subcategory: 'Optional features',
    impact: 'Low',
    risk: 'Moderate',
    restart: 'None',
    compatibility: {},
    tags: [],
    actions: [service('Spooler', 'Disabled', 'Automatic')],
    warning: 'All printing stops working, including Microsoft Print to PDF.',
    references: [SVC_GUIDE],
  },
  {
    id: 'services.disable-fax',
    name: 'Disable Fax service',
    description: 'Disables the legacy fax service.',
    technical:
      'Fax (Manual) sends and receives faxes via Windows Fax and Scan. It is only present when the Fax optional feature is installed ' +
      '(removed by default on newer Windows 11 builds). Disabling it breaks faxing only.',
    category: 'services',
    subcategory: 'Optional features',
    impact: 'Low',
    risk: 'Low',
    restart: 'None',
    compatibility: { note: 'Service only exists when the Windows Fax and Scan feature is installed.' },
    tags: [],
    actions: [service('Fax', 'Disabled', 'Manual')],
  },
  {
    id: 'services.disable-remote-registry',
    name: 'Keep Remote Registry disabled',
    description: 'Ensures remote registry access by other computers stays off.',
    technical:
      'RemoteRegistry lets remote users modify the registry when they have credentials. It is already Disabled by default on Windows ' +
      '10/11 client editions; this tweak enforces that in case software or an admin enabled it. Remote management tools that need ' +
      'it (some inventory/IT tools) will fail.',
    category: 'services',
    subcategory: 'Optional features',
    impact: 'Low',
    risk: 'Low',
    restart: 'None',
    compatibility: {},
    tags: ['Recommended'],
    actions: [service('RemoteRegistry', 'Disabled', 'Disabled')],
    references: [SVC_GUIDE],
  },
  {
    id: 'services.disable-mapsbroker',
    name: 'Downloaded Maps Manager: Manual',
    description: 'Stops the offline-maps manager from starting at boot.',
    technical:
      'MapsBroker (Automatic Delayed) lets apps access offline maps and checks for map updates. Setting it to Manual stops it from ' +
      'starting at every boot; the Maps app can still start it when needed. Automatic offline map updates no longer run in the background.',
    category: 'services',
    subcategory: 'Optional features',
    impact: 'Low',
    risk: 'Low',
    restart: 'None',
    compatibility: {},
    tags: ['Recommended'],
    actions: [service('MapsBroker', 'Manual', 'AutomaticDelayed')],
    references: [SVC_GUIDE],
  },
  {
    id: 'services.disable-lfsvc',
    name: 'Disable Geolocation service',
    description: 'Turns off system location services for all apps.',
    technical:
      'lfsvc (Manual, trigger-start) determines the device location (Wi-Fi/IP/GNSS) and provides geofencing. Disabling it denies ' +
      'location to every app. Breaks: automatic time zone, Weather/Maps current location, Find my device, location-based Night light ' +
      'schedule (sunset to sunrise) and geofenced reminders.',
    category: 'services',
    subcategory: 'Optional features',
    impact: 'Low',
    risk: 'Moderate',
    restart: 'None',
    compatibility: {},
    tags: ['Privacy'],
    actions: [service('lfsvc', 'Disabled', 'Manual')],
    warning: 'Breaks automatic time zone, Find my device and all location features.',
    references: [SVC_GUIDE],
  },
  {
    id: 'services.disable-retaildemo',
    name: 'Disable Retail Demo service',
    description: 'Disables the store-display demo mode service.',
    technical:
      'RetailDemo (Manual) controls the retail demo experience used on PCs on display in stores. It has no function on a personal ' +
      'PC; disabling it only removes the possibility of entering retail demo mode.',
    category: 'services',
    subcategory: 'Optional features',
    impact: 'Low',
    risk: 'Low',
    restart: 'None',
    compatibility: {},
    tags: ['Recommended'],
    actions: [service('RetailDemo', 'Disabled', 'Manual')],
  },
  {
    id: 'services.disable-phonesvc',
    name: 'Disable Phone Service',
    description: 'Disables the telephony state manager used for calls from the PC.',
    technical:
      'PhoneSvc (Manual, trigger-start) manages telephony state on the device, used by Phone Link calling and cellular-modem PCs. ' +
      'Disabling it breaks making/receiving calls through Phone Link and dialer features on LTE-equipped laptops.',
    category: 'services',
    subcategory: 'Optional features',
    impact: 'Low',
    risk: 'Low',
    restart: 'None',
    compatibility: {},
    tags: [],
    actions: [service('PhoneSvc', 'Disabled', 'Manual')],
    warning: 'Phone Link calling and cellular dialer features stop working.',
  },
  {
    id: 'services.disable-wpcmonsvc',
    name: 'Disable Parental Controls service',
    description: 'Disables the Microsoft Family Safety enforcement service.',
    technical:
      'WpcMonSvc (Manual) enforces Microsoft Family Safety parental controls (screen time, app/game limits). On a PC without child ' +
      'accounts it is unused. Disabling it stops Family Safety restrictions from being enforced on this PC.',
    category: 'services',
    subcategory: 'Optional features',
    impact: 'Low',
    risk: 'Low',
    restart: 'None',
    compatibility: {},
    tags: [],
    actions: [service('WpcMonSvc', 'Disabled', 'Manual')],
    warning: 'Do not apply on PCs used by child accounts with Family Safety.',
  },
  {
    id: 'services.disable-remote-desktop',
    name: 'Disable Remote Desktop services',
    description: 'Disables incoming Remote Desktop connections and its helper services.',
    technical:
      'TermService (Remote Desktop Services), UmRdpService (device redirection) and SessionEnv (RDP configuration) are Manual by ' +
      'default and only run when RDP is used. Disabling them blocks incoming RDP, Hyper-V Enhanced Session and RemoteApp. Outgoing ' +
      'connections with mstsc, Quick Assist and third-party tools (Parsec, Steam Link, AnyDesk) are unaffected. Mostly a ' +
      'security-hardening change; idle resource savings are negligible.',
    category: 'services',
    subcategory: 'Optional features',
    impact: 'Low',
    risk: 'Low',
    restart: 'None',
    compatibility: {},
    tags: [],
    actions: [
      service('TermService', 'Disabled', 'Manual'),
      service('UmRdpService', 'Disabled', 'Manual'),
      service('SessionEnv', 'Disabled', 'Manual'),
    ],
    warning: 'This PC can no longer be controlled via Remote Desktop or Hyper-V Enhanced Session.',
    references: [SVC_GUIDE],
  },
  {
    id: 'services.disable-sensors',
    name: 'Disable sensor services',
    description: 'Disables the services that expose accelerometer, gyroscope and light sensors (desktops only).',
    technical:
      'SensorService, SensrSvc (Sensor Monitoring) and SensorDataService (all Manual, trigger-start) manage hardware sensors. ' +
      'Desktops usually have none, so the services never start. On laptops/tablets disabling them breaks auto-rotation, adaptive ' +
      'brightness and presence detection (wake on approach, lock on leave).',
    category: 'services',
    subcategory: 'Optional features',
    impact: 'Low',
    risk: 'Low',
    restart: 'None',
    compatibility: { desktopOnly: true },
    tags: ['Laptop caution'],
    actions: [
      service('SensorService', 'Disabled', 'Manual'),
      service('SensrSvc', 'Disabled', 'Manual'),
      service('SensorDataService', 'Disabled', 'Manual'),
    ],
    warning: 'Breaks auto-rotate, adaptive brightness and presence sensing on laptops/tablets.',
  },
  {
    id: 'services.disable-bluetooth',
    name: 'Disable Bluetooth services (PCs without Bluetooth)',
    description: 'Disables Bluetooth support, audio gateway and AVCTP services.',
    technical:
      'bthserv (Bluetooth Support Service), BTAGService (hands-free audio gateway) and BthAvctpSvc (AVRCP media controls) are Manual, ' +
      'trigger-started when a Bluetooth radio is present. Disabling them on a PC without Bluetooth has no downside. With Bluetooth ' +
      'hardware it breaks discovery/pairing of new devices, Bluetooth headset microphones and media buttons, and Xbox Wireless ' +
      'controllers connected over Bluetooth.',
    category: 'services',
    subcategory: 'Optional features',
    impact: 'Low',
    risk: 'Moderate',
    restart: 'Recommended',
    compatibility: { note: 'Only for PCs that do not use Bluetooth.' },
    tags: ['Hardware-specific'],
    actions: [
      service('bthserv', 'Disabled', 'Manual'),
      service('BTAGService', 'Disabled', 'Manual'),
      service('BthAvctpSvc', 'Disabled', 'Manual'),
    ],
    warning: 'Bluetooth devices (headsets, controllers, mice) will stop working.',
  },
  {
    id: 'services.disable-biometrics',
    name: 'Disable Windows Biometric Service',
    description: 'Disables fingerprint and face recognition sign-in.',
    technical:
      'WbioSrvc (Manual, trigger-start) captures, compares and stores biometric data for Windows Hello. On PCs without a ' +
      'fingerprint reader or IR camera it never starts. Disabling it breaks Windows Hello fingerprint and face sign-in (PIN still ' +
      'works) and passkey/biometric prompts in browsers fall back to PIN.',
    category: 'services',
    subcategory: 'Optional features',
    impact: 'Low',
    risk: 'Moderate',
    restart: 'None',
    compatibility: {},
    tags: ['Hardware-specific'],
    actions: [service('WbioSrvc', 'Disabled', 'Manual')],
    warning: 'Windows Hello fingerprint and face recognition stop working.',
  },
  {
    id: 'services.disable-tabletinputservice',
    name: 'Disable Touch Keyboard and Handwriting Panel (Windows 10)',
    description: 'Disables the touch keyboard / handwriting service on Windows 10 non-touch PCs.',
    technical:
      'TabletInputService (Manual, trigger-start) on Windows 10 provides the touch keyboard, handwriting panel and parts of the ' +
      'emoji panel and IME candidate UI. Disabling it on a desktop without touch/pen saves a small resident process. It breaks the ' +
      'touch keyboard, pen input and can break the emoji panel (Win+.) and East-Asian IME. On Windows 11 the service was replaced by ' +
      'TextInputManagementService, which must not be disabled.',
    category: 'services',
    subcategory: 'Optional features',
    impact: 'Low',
    risk: 'Moderate',
    restart: 'Recommended',
    compatibility: { os: ['win10'], desktopOnly: true },
    tags: ['Advanced'],
    actions: [service('TabletInputService', 'Disabled', 'Manual')],
    warning: 'Breaks touch keyboard, pen input, emoji panel and possibly IME (Chinese/Japanese/Korean input).',
  },

  // ───────────────────────────── Xbox ─────────────────────────────
  {
    id: 'services.disable-xbox-services',
    name: 'Disable Xbox services',
    description: 'Disables Xbox Live authentication, cloud saves, networking and accessory services.',
    technical:
      'XblAuthManager (Xbox Live auth), XblGameSave (cloud saves), XboxNetApiSvc (Xbox networking/NAT checks) and XboxGipSvc (Xbox ' +
      'accessory management) are all Manual/trigger-start by default, so they do not run unless an Xbox-integrated app starts them — ' +
      'the idle performance gain is essentially zero. Disabling them breaks the Xbox app, PC Game Pass, Microsoft Store games that ' +
      'sign in to Xbox Live (Forza, Halo, Minecraft Launcher, Sea of Thieves), cloud saves, and the Xbox Accessories app. Only for ' +
      'users who never use Xbox/Game Pass.',
    category: 'services',
    subcategory: 'Xbox',
    impact: 'Low',
    risk: 'High',
    restart: 'None',
    compatibility: {},
    tags: ['Advanced'],
    actions: [
      service('XblAuthManager', 'Disabled', 'Manual'),
      service('XblGameSave', 'Disabled', 'Manual'),
      service('XboxNetApiSvc', 'Disabled', 'Manual'),
      service('XboxGipSvc', 'Disabled', 'Manual'),
    ],
    warning: 'Breaks the Xbox app, PC Game Pass, Xbox Live sign-in in games and cloud saves.',
    references: [SVC_GUIDE],
  },
]);
