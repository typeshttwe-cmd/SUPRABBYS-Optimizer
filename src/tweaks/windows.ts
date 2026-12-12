import { defineTweaks, dword, sz, task, ps, POLICIES, CV, SESSION_MGR } from './define';

const HKCU_POLICIES = 'HKCU\\Software\\Policies\\Microsoft\\Windows';
const EXPLORER = `${CV}\\Explorer`;
const EXPLORER_ADV = `${CV}\\Explorer\\Advanced`;
const CDM = `${CV}\\ContentDeliveryManager`;
const DATA_COLLECTION = `${POLICIES}\\DataCollection`;
const WINDOWS_SEARCH = `${POLICIES}\\Windows Search`;
const WU_POLICY = `${POLICIES}\\WindowsUpdate`;
const EDGE_POLICY = 'HKLM\\SOFTWARE\\Policies\\Microsoft\\Edge';
const CONTROL_DESKTOP = 'HKCU\\Control Panel\\Desktop';
const INPUT_PERSONALIZATION = 'HKCU\\Software\\Microsoft\\InputPersonalization';

const APPRAISER_PATH = '\\Microsoft\\Windows\\Application Experience\\';

export default defineTweaks([
  // ───────────────────────────── Privacy / telemetry ─────────────────────────────
  {
    id: 'windows.telemetry-policy-minimum',
    name: 'Diagnostic data: minimum allowed level (AllowTelemetry policy)',
    description: 'Sets the Group Policy diagnostic data level to the lowest value your Windows edition honors.',
    technical:
      'AllowTelemetry under Policies\\DataCollection controls how much diagnostic data the Connected User Experiences and Telemetry ' +
      'service (DiagTrack) collects and uploads. 0 = Security/Diagnostic data off, which only Enterprise, Education and IoT honor; ' +
      'Home and Pro clamp 0 to 1 (Required diagnostic data), still removing Optional data (browsing/app-usage/inking telemetry). ' +
      'Setting the policy greys out the Settings > Privacy > Diagnostics toggle ("managed by your organization"). Windows Insider ' +
      'enrollment requires Optional data and stops offering builds.',
    category: 'windows',
    subcategory: 'Privacy',
    impact: 'Low',
    risk: 'Low',
    restart: 'Recommended',
    compatibility: { note: 'Value 0 only honored on Enterprise/Education/IoT; Home and Pro treat it as 1 (Required).' },
    tags: ['Recommended', 'Privacy'],
    actions: [dword(DATA_COLLECTION, 'AllowTelemetry', 0, null)],
    references: ['https://learn.microsoft.com/en-us/windows/privacy/configure-windows-diagnostic-data-in-your-organization'],
  },
  {
    id: 'windows.disable-feedback-prompts',
    name: 'Disable feedback requests',
    description: 'Stops Windows from popping up "How likely are you to recommend Windows?" style feedback notifications.',
    technical:
      'DoNotShowFeedbackNotifications=1 under Policies\\DataCollection prevents the Feedback Hub (SIUF — System Initiated User Feedback) ' +
      'from showing survey toasts. Absent by default, in which case Windows decides the frequency automatically. You can still open ' +
      'Feedback Hub manually. Purely a nag/privacy setting with no measurable performance effect.',
    category: 'windows',
    subcategory: 'Privacy',
    impact: 'Low',
    risk: 'Low',
    restart: 'None',
    compatibility: {},
    tags: ['Recommended', 'Privacy'],
    actions: [dword(DATA_COLLECTION, 'DoNotShowFeedbackNotifications', 1, null)],
    references: ['https://learn.microsoft.com/en-us/windows/client-management/mdm/policy-csp-experience#donotshowfeedbacknotifications'],
  },
  {
    id: 'windows.disable-advertising-id',
    name: 'Disable advertising ID',
    description: 'Turns off the per-user advertising identifier that apps can use for cross-app ad personalization.',
    technical:
      'Windows assigns each user a unique advertising ID exposed through the Windows.System.UserProfile.AdvertisingManager API. ' +
      'AdvertisingInfo\\Enabled=0 turns it off for the current user (the API then returns an empty string), and the ' +
      'DisabledByGroupPolicy=1 policy prevents it from being re-enabled in Settings. Apps keep working but show non-personalized ads. ' +
      'No performance effect.',
    category: 'windows',
    subcategory: 'Privacy',
    impact: 'Low',
    risk: 'Low',
    restart: 'None',
    compatibility: {},
    tags: ['Recommended', 'Privacy'],
    actions: [dword(`${CV}\\AdvertisingInfo`, 'Enabled', 0, 1), dword(`${POLICIES}\\AdvertisingInfo`, 'DisabledByGroupPolicy', 1, null)],
    references: ['https://learn.microsoft.com/en-us/windows/privacy/manage-connections-from-windows-operating-system-components-to-microsoft-services#181-general'],
  },
  {
    id: 'windows.disable-activity-history',
    name: 'Disable activity history',
    description: 'Stops Windows from recording and uploading the apps, files and sites you use (Timeline / activity feed).',
    technical:
      'EnableActivityFeed=0, PublishUserActivities=0 and UploadUserActivities=0 under Policies\\System stop the Connected Devices ' +
      'Platform from writing user activities to ActivitiesCache.db and from syncing them to the Microsoft account. On Windows 10 this ' +
      'empties Timeline (Win+Tab); on Windows 11 it disables "Store my activity history on this device". "Continue on PC"-style ' +
      'cross-device resume features stop working. Minor reduction in background disk writes.',
    category: 'windows',
    subcategory: 'Privacy',
    impact: 'Low',
    risk: 'Low',
    restart: 'Recommended',
    compatibility: {},
    tags: ['Recommended', 'Privacy'],
    actions: [
      dword(`${POLICIES}\\System`, 'EnableActivityFeed', 0, null),
      dword(`${POLICIES}\\System`, 'PublishUserActivities', 0, null),
      dword(`${POLICIES}\\System`, 'UploadUserActivities', 0, null),
    ],
    references: ['https://learn.microsoft.com/en-us/windows/privacy/manage-connections-from-windows-operating-system-components-to-microsoft-services#1822-activity-history'],
  },
  {
    id: 'windows.disable-tailored-experiences',
    name: 'Disable tailored experiences',
    description: 'Stops Microsoft from using your diagnostic data to show personalized tips, ads and recommendations.',
    technical:
      'TailoredExperiencesWithDiagnosticDataEnabled (Privacy key) is the Settings toggle chosen during OOBE; the CloudContent policy ' +
      'DisableTailoredExperiencesWithDiagnosticData=1 enforces it per user. With it off, diagnostic data is not used to personalize ' +
      'tips, offers and recommendations in Windows. Does not change what diagnostic data is collected — only how it is used. ' +
      'No performance effect.',
    category: 'windows',
    subcategory: 'Privacy',
    impact: 'Low',
    risk: 'Low',
    restart: 'None',
    compatibility: {},
    tags: ['Recommended', 'Privacy'],
    actions: [
      dword(`${CV}\\Privacy`, 'TailoredExperiencesWithDiagnosticDataEnabled', 0, 1),
      dword(`${HKCU_POLICIES}\\CloudContent`, 'DisableTailoredExperiencesWithDiagnosticData', 1, null),
    ],
    references: ['https://learn.microsoft.com/en-us/windows/client-management/mdm/policy-csp-experience#allowtailoredexperienceswithdiagnosticdata'],
  },
  {
    id: 'windows.disable-inking-typing-personalization',
    name: 'Disable inking & typing personalization',
    description: 'Stops Windows from collecting typed text and handwriting samples to build a personal dictionary.',
    technical:
      'RestrictImplicitTextCollection=1 and RestrictImplicitInkCollection=1 stop the input personalization engine from harvesting ' +
      'typed words and ink strokes; HarvestContacts=0 stops it from importing contact names into the user dictionary. The ' +
      'Settings toggle "Custom inking and typing dictionary" turns off. Handwriting and text prediction become slightly less ' +
      'personalized. No performance effect.',
    category: 'windows',
    subcategory: 'Privacy',
    impact: 'Low',
    risk: 'Low',
    restart: 'None',
    compatibility: {},
    tags: ['Privacy'],
    actions: [
      dword(INPUT_PERSONALIZATION, 'RestrictImplicitTextCollection', 1, 0),
      dword(INPUT_PERSONALIZATION, 'RestrictImplicitInkCollection', 1, 0),
      dword(`${INPUT_PERSONALIZATION}\\TrainedDataStore`, 'HarvestContacts', 0, 1),
    ],
    references: ['https://learn.microsoft.com/en-us/windows/privacy/manage-connections-from-windows-operating-system-components-to-microsoft-services#1816-inking--typing'],
  },
  {
    id: 'windows.disable-error-reporting',
    name: 'Disable Windows Error Reporting',
    description: 'Stops Windows from collecting crash dumps and sending error reports to Microsoft.',
    technical:
      'The Windows Error Reporting policy Disabled=1 stops WER from creating report queues and uploading crash/hang data. When an ' +
      'app crashes, the WerFault.exe dump collection and the "Checking for a solution" phase are skipped, so crashes close slightly ' +
      'faster and no report archives accumulate in ProgramData\\Microsoft\\Windows\\WER. Downside: you lose local crash reports that ' +
      'help diagnose problems (Reliability Monitor still logs the event) and Microsoft never sees your driver crashes.',
    category: 'windows',
    subcategory: 'Privacy',
    impact: 'Low',
    risk: 'Low',
    restart: 'None',
    compatibility: {},
    tags: ['Privacy'],
    actions: [dword(`${POLICIES}\\Windows Error Reporting`, 'Disabled', 1, null)],
    references: ['https://learn.microsoft.com/en-us/windows/win32/wer/wer-settings'],
  },

  // ───────────────────────────── Telemetry scheduled tasks ─────────────────────────────
  {
    id: 'windows.disable-compatibility-appraiser-task',
    name: 'Disable Microsoft Compatibility Appraiser task',
    description: 'Stops the periodic compatibility scan that inventories installed programs and uploads results as telemetry.',
    technical:
      'The Compatibility Appraiser (CompatTelRunner.exe) scans installed programs, drivers and files to assess upgrade compatibility ' +
      'and sends the results through DiagTrack. It runs daily and is a known source of short CPU/disk spikes. Recent Windows 11 builds ' +
      'renamed the task "Microsoft Compatibility Appraiser Exp", so this action disables whichever variant exists. Feature-update ' +
      'compatibility checks still run during Windows Update itself.',
    category: 'windows',
    subcategory: 'Telemetry tasks',
    impact: 'Low',
    risk: 'Low',
    restart: 'None',
    compatibility: {},
    tags: ['Recommended', 'Privacy'],
    actions: [
      ps({
        label: 'Disable Microsoft Compatibility Appraiser task(s)',
        detect:
          `$t = Get-ScheduledTask -TaskPath '${APPRAISER_PATH}' -ErrorAction SilentlyContinue | Where-Object { $_.TaskName -like 'Microsoft Compatibility Appraiser*' }; ` +
          `if (-not $t) { 'Missing' } elseif ($t | Where-Object { $_.State -ne 'Disabled' }) { 'Enabled' } else { 'Disabled' }`,
        apply:
          `Get-ScheduledTask -TaskPath '${APPRAISER_PATH}' -ErrorAction SilentlyContinue | Where-Object { $_.TaskName -like 'Microsoft Compatibility Appraiser*' } | Disable-ScheduledTask | Out-Null`,
        revert:
          `if ($Previous -ne 'Disabled') { Get-ScheduledTask -TaskPath '${APPRAISER_PATH}' -ErrorAction SilentlyContinue | Where-Object { $_.TaskName -like 'Microsoft Compatibility Appraiser*' } | Enable-ScheduledTask | Out-Null }`,
        expected: 'Disabled',
        unsupportedWhen: 'Missing',
      }),
    ],
  },
  {
    id: 'windows.disable-programdataupdater-task',
    name: 'Disable ProgramDataUpdater task',
    description: 'Stops the Application Experience task that collects program telemetry when CEIP is enabled.',
    technical:
      'ProgramDataUpdater collects inventory data about installed programs for the Customer Experience Improvement Program and runs ' +
      'during idle maintenance. It exists on Windows 10 and was removed in Windows 11. Disabling it has no functional side effects.',
    category: 'windows',
    subcategory: 'Telemetry tasks',
    impact: 'Low',
    risk: 'Low',
    restart: 'None',
    compatibility: { os: ['win10'] },
    tags: ['Privacy'],
    actions: [task('\\Microsoft\\Windows\\Application Experience\\ProgramDataUpdater')],
  },
  {
    id: 'windows.disable-ceip-tasks',
    name: 'Disable CEIP / SQM data collection tasks',
    description: 'Disables the Customer Experience Improvement Program uploader and related SQM data collectors.',
    technical:
      'Consolidator uploads CEIP (SQM) usage data collected by Windows components; UsbCeip collects USB bus statistics; Autochk\\Proxy ' +
      'forwards autochk SQM data; DiskDiagnosticDataCollector sends general disk/system information to Microsoft. All run during ' +
      'idle maintenance windows and produce small CPU/disk bursts. None affects functionality — the DiskDiagnostic Resolver task ' +
      '(failing-disk warnings) is deliberately left enabled.',
    category: 'windows',
    subcategory: 'Telemetry tasks',
    impact: 'Low',
    risk: 'Low',
    restart: 'None',
    compatibility: {},
    tags: ['Recommended', 'Privacy'],
    actions: [
      task('\\Microsoft\\Windows\\Customer Experience Improvement Program\\Consolidator'),
      task('\\Microsoft\\Windows\\Customer Experience Improvement Program\\UsbCeip'),
      task('\\Microsoft\\Windows\\Autochk\\Proxy'),
      task('\\Microsoft\\Windows\\DiskDiagnostic\\Microsoft-Windows-DiskDiagnosticDataCollector'),
    ],
  },
  {
    id: 'windows.disable-feedback-tasks',
    name: 'Disable Feedback (SIUF) scheduled tasks',
    description: 'Disables the tasks that download feedback scenarios and survey configuration.',
    technical:
      'DmClient and DmClientOnScenarioDownload under Feedback\\Siuf download and process System Initiated User Feedback scenarios ' +
      '(which surveys/diagnostic scenarios to run). Disabling them stops those periodic downloads. Feedback Hub still works when ' +
      'opened manually.',
    category: 'windows',
    subcategory: 'Telemetry tasks',
    impact: 'Low',
    risk: 'Low',
    restart: 'None',
    compatibility: {},
    tags: ['Privacy'],
    actions: [
      task('\\Microsoft\\Windows\\Feedback\\Siuf\\DmClient'),
      task('\\Microsoft\\Windows\\Feedback\\Siuf\\DmClientOnScenarioDownload'),
    ],
  },
  {
    id: 'windows.disable-wer-queue-task',
    name: 'Disable Windows Error Reporting queue task',
    description: 'Stops the task that periodically uploads queued error reports.',
    technical:
      'QueueReporting runs at logon and periodically to upload crash/hang reports queued by WER. Disabling it keeps reports local. ' +
      'Pairs with the error-reporting policy; on its own it only defers uploads.',
    category: 'windows',
    subcategory: 'Telemetry tasks',
    impact: 'Low',
    risk: 'Low',
    restart: 'None',
    compatibility: {},
    tags: ['Privacy'],
    actions: [task('\\Microsoft\\Windows\\Windows Error Reporting\\QueueReporting')],
  },

  // ───────────────────────────── Start / search / suggestions ─────────────────────────────
  {
    id: 'windows.disable-start-suggestions',
    name: 'Disable Start menu suggestions and promoted content',
    description: 'Removes app suggestions, "recommended" tips and promoted apps from the Start menu.',
    technical:
      'ContentDeliveryManager values SystemPaneSuggestionsEnabled and SubscribedContent-338388Enabled control "Show suggestions ' +
      'occasionally in Start" (Windows 10 Start tiles / Windows 11 promoted pins). On Windows 11, Start_IrisRecommendations=0 removes ' +
      'tips/promoted items from the Recommended section and Start_AccountNotifications=0 removes Microsoft account nags in Start. ' +
      'Explorer picks these up after restart or sign-out. Cosmetic/privacy only.',
    category: 'windows',
    subcategory: 'Start & Search',
    impact: 'Low',
    risk: 'Low',
    restart: 'Recommended',
    compatibility: {},
    tags: ['Recommended', 'Privacy'],
    actions: [
      dword(CDM, 'SystemPaneSuggestionsEnabled', 0, 1),
      dword(CDM, 'SubscribedContent-338388Enabled', 0, 1),
      dword(EXPLORER_ADV, 'Start_IrisRecommendations', 0, null),
      dword(EXPLORER_ADV, 'Start_AccountNotifications', 0, null),
    ],
  },
  {
    id: 'windows.disable-tips-suggestions',
    name: 'Disable Windows tips, welcome experience and Settings suggestions',
    description: 'Stops "Get tips and suggestions", the post-update welcome screen and suggested content in Settings.',
    technical:
      'SubscribedContent-338389Enabled = tips and tricks notifications; 310093 = Windows welcome experience after updates; ' +
      '338393/353694/353696 = suggested content in the Settings app; SoftLandingEnabled = tip toasts about features. ' +
      'UserProfileEngagement\\ScoobeSystemSettingEnabled=0 disables the "Let\'s finish setting up your device" full-screen nag. ' +
      'All are served by ContentDeliveryManager in the background; disabling them reduces its occasional network/CPU activity slightly.',
    category: 'windows',
    subcategory: 'Start & Search',
    impact: 'Low',
    risk: 'Low',
    restart: 'None',
    compatibility: {},
    tags: ['Recommended', 'Privacy'],
    actions: [
      dword(CDM, 'SubscribedContent-338389Enabled', 0, 1),
      dword(CDM, 'SubscribedContent-310093Enabled', 0, 1),
      dword(CDM, 'SubscribedContent-338393Enabled', 0, 1),
      dword(CDM, 'SubscribedContent-353694Enabled', 0, 1),
      dword(CDM, 'SubscribedContent-353696Enabled', 0, 1),
      dword(CDM, 'SoftLandingEnabled', 0, 1),
      dword(`${CV}\\UserProfileEngagement`, 'ScoobeSystemSettingEnabled', 0, null),
    ],
  },
  {
    id: 'windows.disable-lockscreen-tips',
    name: 'Disable lock screen fun facts and tips',
    description: 'Removes the "fun facts, tips, tricks and more" overlay from the lock screen.',
    technical:
      'RotatingLockScreenOverlayEnabled=0 and SubscribedContent-338387Enabled=0 turn off the Spotlight text overlay and tips on the ' +
      'lock screen. The lock screen background (Spotlight or picture) is unchanged. Cosmetic/privacy only.',
    category: 'windows',
    subcategory: 'Start & Search',
    impact: 'Low',
    risk: 'Low',
    restart: 'None',
    compatibility: {},
    tags: ['Privacy'],
    actions: [dword(CDM, 'RotatingLockScreenOverlayEnabled', 0, 1), dword(CDM, 'SubscribedContent-338387Enabled', 0, 1)],
  },
  {
    id: 'windows.disable-bing-search',
    name: 'Disable Bing web results in Start / taskbar search',
    description: 'Makes Windows Search return only local results instead of sending queries to Bing.',
    technical:
      'The per-user policy DisableSearchBoxSuggestions=1 (Policies\\Microsoft\\Windows\\Explorer, Windows 10 2004+ and Windows 11) ' +
      'removes web results and search suggestions from Start/taskbar search; BingSearchEnabled=0 is the older per-user switch still ' +
      'read on Windows 10. Every keystroke in Start no longer triggers a Bing request, which also makes local results appear a bit ' +
      'faster. Side effect: recent-search suggestions in the File Explorer search box are also hidden.',
    category: 'windows',
    subcategory: 'Start & Search',
    impact: 'Low',
    risk: 'Low',
    restart: 'Recommended',
    compatibility: { minBuild: 19041 },
    tags: ['Recommended', 'Privacy'],
    actions: [
      dword(`${HKCU_POLICIES}\\Explorer`, 'DisableSearchBoxSuggestions', 1, null),
      dword(`${CV}\\Search`, 'BingSearchEnabled', 0, null),
    ],
    references: ['https://learn.microsoft.com/en-us/windows/client-management/mdm/policy-csp-search'],
  },
  {
    id: 'windows.disable-search-highlights',
    name: 'Disable search highlights',
    description: 'Removes the trending/daily illustration content from the search box and search home.',
    technical:
      'The EnableDynamicContentInWSB=0 policy (Windows Search) turns off "search highlights", the online content (trending searches, ' +
      'daily doodles) that the search UI downloads and renders. Saves a small amount of background network and WebView rendering. ' +
      'Local search is unaffected.',
    category: 'windows',
    subcategory: 'Start & Search',
    impact: 'Low',
    risk: 'Low',
    restart: 'Recommended',
    compatibility: { minBuild: 19041 },
    tags: ['Privacy'],
    actions: [dword(WINDOWS_SEARCH, 'EnableDynamicContentInWSB', 0, null)],
    references: ['https://learn.microsoft.com/en-us/windows/client-management/mdm/policy-csp-search#enabledynamiccontentinwsb'],
  },
  {
    id: 'windows.disable-cortana',
    name: 'Disable Cortana',
    description: 'Prevents Cortana from running and integrating with Windows 10 search.',
    technical:
      'AllowCortana=0 under Policies\\Windows Search disables Cortana; the search box stays for local search. On Windows 10 Cortana ' +
      'otherwise keeps a background process (Cortana.exe / SearchApp integration) using some RAM. On Windows 11 the Cortana app was ' +
      'deprecated in 2023 and is not integrated with search, so this policy is only relevant on Windows 10.',
    category: 'windows',
    subcategory: 'Start & Search',
    impact: 'Low',
    risk: 'Low',
    restart: 'Recommended',
    compatibility: { os: ['win10'] },
    tags: ['Recommended', 'Privacy'],
    actions: [dword(WINDOWS_SEARCH, 'AllowCortana', 0, null)],
    references: ['https://learn.microsoft.com/en-us/windows/client-management/mdm/policy-csp-experience#allowcortana'],
  },

  // ───────────────────────────── Background apps / shell features ─────────────────────────────
  {
    id: 'windows.disable-background-apps',
    name: 'Deny background execution for Store apps',
    description: 'Prevents UWP/Store apps from running background tasks when they are not open.',
    technical:
      'LetAppsRunInBackground=2 (Force Deny) under Policies\\AppPrivacy stops packaged apps from registering and running background ' +
      'tasks (push-notification handlers, periodic sync, timers). This trims a few idle processes (e.g. Phone Link, Weather, News ' +
      'helpers). Win32 desktop apps (Steam, Discord, launchers) are NOT affected. Packaged apps will no longer receive notifications ' +
      'or sync while closed — Mail/Calendar, Phone Link, Clock alarms and some new-Teams features are affected.',
    category: 'windows',
    subcategory: 'Background activity',
    impact: 'Low',
    risk: 'Moderate',
    restart: 'Recommended',
    compatibility: {},
    tags: ['Privacy'],
    actions: [dword(`${POLICIES}\\AppPrivacy`, 'LetAppsRunInBackground', 2, null)],
    warning: 'Store apps (Phone Link, Mail, Clock alarms, Teams) will not notify or sync while closed.',
    references: ['https://learn.microsoft.com/en-us/windows/client-management/mdm/policy-csp-privacy#letappsruninbackground'],
  },
  {
    id: 'windows.disable-widgets',
    name: 'Disable Widgets (Windows 11)',
    description: 'Removes the Widgets board and its taskbar button, stopping the Widgets/WebView2 background processes.',
    technical:
      'The AllowNewsAndInterests=0 policy (Policies\\Microsoft\\Dsh) disables the Widgets board system-wide. When enabled, Widgets ' +
      'keeps Widgets.exe plus WebView2 renderer processes alive (typically 100-300 MB RAM) and periodically fetches MSN content. ' +
      'The user-level TaskbarDa value only hides the button and is write-protected by the UCPD driver on current builds, so the ' +
      'policy is used instead.',
    category: 'windows',
    subcategory: 'Background activity',
    impact: 'Low',
    risk: 'Low',
    restart: 'Recommended',
    compatibility: { os: ['win11'], minBuild: 22000 },
    tags: ['Recommended', 'Privacy'],
    actions: [dword('HKLM\\SOFTWARE\\Policies\\Microsoft\\Dsh', 'AllowNewsAndInterests', 0, null)],
    references: ['https://learn.microsoft.com/en-us/windows/client-management/mdm/policy-csp-newsandinterests'],
  },
  {
    id: 'windows.disable-news-and-interests',
    name: 'Disable News and Interests (Windows 10)',
    description: 'Removes the weather/news flyout from the Windows 10 taskbar.',
    technical:
      'EnableFeeds=0 under Policies\\Windows Feeds disables News and Interests, which was added to Windows 10 2004+ via update. The ' +
      'feed is rendered by an Edge WebView2 host that periodically refreshes MSN content in the background. Disabling it removes ' +
      'the taskbar weather button and that background refresh.',
    category: 'windows',
    subcategory: 'Background activity',
    impact: 'Low',
    risk: 'Low',
    restart: 'Recommended',
    compatibility: { os: ['win10'], minBuild: 19041 },
    tags: ['Recommended', 'Privacy'],
    actions: [dword(`${POLICIES}\\Windows Feeds`, 'EnableFeeds', 0, null)],
    references: ['https://learn.microsoft.com/en-us/windows/client-management/mdm/policy-csp-feeds'],
  },
  {
    id: 'windows.disable-copilot-policy',
    name: 'Turn off Windows Copilot (sidebar)',
    description: 'Disables the Windows Copilot sidebar integration via policy.',
    technical:
      'TurnOffWindowsCopilot=1 (per-user and machine Policies\\WindowsCopilot) removes the Copilot taskbar button and sidebar that ' +
      'shipped in Windows 11 23H2. On 24H2+ Copilot became a regular Store app that ignores this policy — remove the app with the ' +
      'debloat tweak instead. No performance effect unless the sidebar was being used.',
    category: 'windows',
    subcategory: 'AI features',
    impact: 'Low',
    risk: 'Low',
    restart: 'Recommended',
    compatibility: { os: ['win11'], minBuild: 22621, note: 'Effective for the 23H2 sidebar Copilot; the 24H2+ Copilot app ignores it.' },
    tags: ['Privacy'],
    actions: [
      dword(`${HKCU_POLICIES}\\WindowsCopilot`, 'TurnOffWindowsCopilot', 1, null),
      dword(`${POLICIES}\\WindowsCopilot`, 'TurnOffWindowsCopilot', 1, null),
    ],
    references: ['https://learn.microsoft.com/en-us/windows/client-management/mdm/policy-csp-windowsai#turnoffwindowscopilot'],
  },
  {
    id: 'windows.disable-recall-snapshots',
    name: 'Disable Recall snapshots',
    description: 'Prevents Windows Recall from saving periodic screenshots of your activity.',
    technical:
      'DisableAIDataAnalysis=1 (machine and per-user Policies\\WindowsAI) turns off snapshot saving for Recall and deletes no ' +
      'existing data by itself. Recall only exists on Copilot+ PCs (NPU 40+ TOPS) running 24H2+; on other hardware this policy is ' +
      'inert. Where Recall is active, snapshot capture and indexing consume NPU/CPU and disk space continuously.',
    category: 'windows',
    subcategory: 'AI features',
    impact: 'Low',
    risk: 'Low',
    restart: 'Recommended',
    compatibility: { os: ['win11'], minBuild: 26100, note: 'Only meaningful on Copilot+ PCs.' },
    tags: ['Privacy'],
    actions: [
      dword(`${POLICIES}\\WindowsAI`, 'DisableAIDataAnalysis', 1, null),
      dword(`${HKCU_POLICIES}\\WindowsAI`, 'DisableAIDataAnalysis', 1, null),
    ],
    references: ['https://learn.microsoft.com/en-us/windows/client-management/mdm/policy-csp-windowsai#disableaidataanalysis'],
  },
  {
    id: 'windows.disable-edge-background',
    name: 'Disable Edge Startup Boost and background mode',
    description: 'Stops Microsoft Edge from preloading at sign-in and staying resident after its windows are closed.',
    technical:
      'StartupBoostEnabled=0 stops Edge from launching low-priority processes at logon to open faster; BackgroundModeEnabled=0 makes ' +
      'Edge fully exit when the last window closes instead of keeping extensions/background apps running. Together they free the ' +
      'several msedge.exe processes (often 100-300 MB RAM) that otherwise sit idle. Edge cold starts are slower and edge://settings ' +
      'shows "managed by your organization". WebView2 apps (Widgets, Teams, etc.) are separate and unaffected.',
    category: 'windows',
    subcategory: 'Background activity',
    impact: 'Low',
    risk: 'Low',
    restart: 'None',
    compatibility: {},
    tags: ['Recommended'],
    actions: [dword(EDGE_POLICY, 'StartupBoostEnabled', 0, null), dword(EDGE_POLICY, 'BackgroundModeEnabled', 0, null)],
    references: [
      'https://learn.microsoft.com/en-us/deployedge/microsoft-edge-policies#startupboostenabled',
      'https://learn.microsoft.com/en-us/deployedge/microsoft-edge-policies#backgroundmodeenabled',
    ],
  },
  {
    id: 'windows.disable-toast-notifications',
    name: 'Disable all toast notifications',
    description: 'Turns off pop-up notifications from all apps for the current user.',
    technical:
      'PushNotifications\\ToastEnabled=0 is the master "Notifications" switch in Settings > System > Notifications. No toast pop-ups ' +
      'will appear (including Discord, Steam, Windows Update and Defender toasts); Windows Security still records alerts in its own ' +
      'app. Windows 11 already suppresses toasts during full-screen games via automatic Do Not Disturb, so the gaming benefit is ' +
      'small; this mainly removes distractions on the desktop.',
    category: 'windows',
    subcategory: 'Notifications',
    impact: 'Low',
    risk: 'Moderate',
    restart: 'None',
    compatibility: {},
    tags: [],
    actions: [dword(`${CV}\\PushNotifications`, 'ToastEnabled', 0, 1)],
    warning: 'You will not see any notifications, including security and update prompts.',
  },

  // ───────────────────────────── Visual effects ─────────────────────────────
  {
    id: 'windows.disable-window-animations',
    name: 'Disable minimize/maximize window animations',
    description: 'Removes the animation when windows are minimized, maximized or restored.',
    technical:
      'WindowMetrics\\MinAnimate ("Animate windows when minimizing and maximizing" in Performance Options) controls the DWM ' +
      'min/max transition. Default "1". Setting "0" makes these transitions instant, which feels snappier when alt-tabbing out of and ' +
      'back into games. GPU/CPU savings are negligible on modern hardware. Takes effect after sign-out.',
    category: 'windows',
    subcategory: 'Visual effects',
    impact: 'Low',
    risk: 'Low',
    restart: 'Recommended',
    compatibility: {},
    tags: [],
    actions: [sz(`${CONTROL_DESKTOP}\\WindowMetrics`, 'MinAnimate', '0', '1')],
  },
  {
    id: 'windows.disable-taskbar-animations',
    name: 'Disable taskbar animations',
    description: 'Turns off taskbar button and thumbnail animations.',
    technical:
      'Explorer\\Advanced\\TaskbarAnimations=0 corresponds to "Animations in the taskbar" in Performance Options. Absent by default ' +
      '(animations on). Purely a responsiveness/UX preference; effective after Explorer restart or sign-out.',
    category: 'windows',
    subcategory: 'Visual effects',
    impact: 'Low',
    risk: 'Low',
    restart: 'Recommended',
    compatibility: {},
    tags: [],
    actions: [dword(EXPLORER_ADV, 'TaskbarAnimations', 0, null)],
  },
  {
    id: 'windows.disable-transparency',
    name: 'Disable transparency effects',
    description: 'Turns off acrylic/mica blur on the taskbar, Start menu and app surfaces.',
    technical:
      'Themes\\Personalize\\EnableTransparency=0 (Settings > Personalization > Colors > Transparency effects). The acrylic blur ' +
      'requires DWM to sample and blur the content behind surfaces, which costs some GPU time on the desktop and a bit of battery on ' +
      'laptops/iGPUs. It does not affect full-screen exclusive or independent-flip games. Applies immediately.',
    category: 'windows',
    subcategory: 'Visual effects',
    impact: 'Low',
    risk: 'Low',
    restart: 'None',
    compatibility: {},
    tags: [],
    actions: [dword(`${CV}\\Themes\\Personalize`, 'EnableTransparency', 0, 1)],
  },
  {
    id: 'windows.menu-show-delay',
    name: 'Reduce menu show delay (400 ms → 100 ms)',
    description: 'Makes cascading menus open faster when hovering.',
    technical:
      'Control Panel\\Desktop\\MenuShowDelay is the hover delay in milliseconds before a submenu opens (default "400"). 100 ms feels ' +
      'instant without menus popping open accidentally as the cursor passes over them (which happens at 0). UX only; no effect on ' +
      'system performance. Takes effect after sign-out.',
    category: 'windows',
    subcategory: 'Visual effects',
    impact: 'Low',
    risk: 'Low',
    restart: 'Recommended',
    compatibility: {},
    tags: [],
    actions: [sz(CONTROL_DESKTOP, 'MenuShowDelay', '100', '400')],
    conflicts: ['latency.menu-show-delay'],
  },

  // ───────────────────────────── Windows Update ─────────────────────────────
  {
    id: 'windows.defer-feature-updates',
    name: 'Defer feature updates by 180 days',
    description: 'Delays major Windows version upgrades so you avoid early-release bugs, while still getting security updates.',
    technical:
      'Windows Update for Business policies DeferFeatureUpdates=1 and DeferFeatureUpdatesPeriodInDays=180 hold annual feature updates ' +
      '(e.g. 23H2 → 24H2) for 180 days after release. Monthly quality/security updates are not deferred. Major upgrades historically ' +
      'shipped with GPU-driver, anti-cheat and DPC-latency regressions that were fixed within months, so this keeps a gaming system ' +
      'stable. Honored by Pro/Enterprise/Education only; Home ignores it. Settings shows "managed by your organization".',
    category: 'windows',
    subcategory: 'Windows Update',
    impact: 'Low',
    risk: 'Low',
    restart: 'None',
    compatibility: { note: 'Pro / Enterprise / Education only — ignored on Home.' },
    tags: ['Recommended'],
    actions: [dword(WU_POLICY, 'DeferFeatureUpdates', 1, null), dword(WU_POLICY, 'DeferFeatureUpdatesPeriodInDays', 180, null)],
    references: ['https://learn.microsoft.com/en-us/windows/deployment/update/waas-configure-wufb'],
  },
  {
    id: 'windows.exclude-wu-drivers',
    name: 'Exclude drivers from Windows Update',
    description: 'Stops Windows Update from replacing your GPU and other drivers with its own versions.',
    technical:
      'ExcludeWUDriversInQualityUpdate=1 removes driver packages from Windows Update scans. Windows Update otherwise sometimes ' +
      'installs an older or OEM-branded NVIDIA/AMD/Intel driver over the one you installed, or a different chipset/audio driver. ' +
      'Downside: you are fully responsible for drivers — new devices may need manual driver installs and firmware/BIOS capsule ' +
      'updates delivered via WU stop.',
    category: 'windows',
    subcategory: 'Windows Update',
    impact: 'Low',
    risk: 'Moderate',
    restart: 'None',
    compatibility: { note: 'Honored on Pro / Enterprise / Education; Home may ignore it.' },
    tags: ['Gaming'],
    actions: [dword(WU_POLICY, 'ExcludeWUDriversInQualityUpdate', 1, null)],
    warning: 'You must install and update all drivers (GPU, chipset, network, firmware) yourself.',
    references: ['https://learn.microsoft.com/en-us/windows/client-management/mdm/policy-csp-update#excludewudriversinqualityupdate'],
  },
  {
    id: 'windows.no-auto-reboot-logged-on',
    name: 'No automatic restart while a user is signed in',
    description: 'Prevents Windows Update from rebooting the PC on its own while you are signed in.',
    technical:
      'NoAutoRebootWithLoggedOnUsers=1 under WindowsUpdate\\AU tells the update agent not to force a restart to finish installing ' +
      'updates while a user session exists; it notifies instead. This avoids losing an overnight download or game session. Microsoft ' +
      'documents it as a legacy policy (active hours are the modern mechanism) but the Update Orchestrator still respects it on ' +
      'current builds. Updates stay pending until you restart, so reboot regularly to stay patched.',
    category: 'windows',
    subcategory: 'Windows Update',
    impact: 'Low',
    risk: 'Low',
    restart: 'None',
    compatibility: { note: 'Pro / Enterprise / Education.' },
    tags: [],
    actions: [dword(`${WU_POLICY}\\AU`, 'NoAutoRebootWithLoggedOnUsers', 1, null)],
    references: ['https://learn.microsoft.com/en-us/windows/deployment/update/waas-restart'],
  },

  // ───────────────────────────── Boot ─────────────────────────────
  {
    id: 'windows.disable-fast-startup',
    name: 'Disable Fast Startup',
    description: 'Makes "Shut down" perform a real full shutdown instead of a hybrid hibernate of the kernel session.',
    technical:
      'With HiberbootEnabled=1 (default), shutdown logs off users and hibernates the kernel session to hiberfil.sys, so drivers are ' +
      'not reinitialized on the next boot. Stale driver/device state can persist for weeks (GPU, network or USB issues that only a ' +
      '"Restart" fixes), uptime never resets, and dual-boot setups risk NTFS corruption. Disabling gives every cold boot a clean ' +
      'driver initialization at the cost of a few seconds slower boot. Restart (not shutdown) is unaffected either way.',
    category: 'windows',
    subcategory: 'Boot',
    impact: 'Low',
    risk: 'Low',
    restart: 'None',
    compatibility: {},
    tags: ['Recommended'],
    actions: [dword(`${SESSION_MGR}\\Power`, 'HiberbootEnabled', 0, 1)],
    references: ['https://learn.microsoft.com/en-us/troubleshoot/windows-client/setup-upgrade-and-drivers/fast-startup-causes-hibernation-failures'],
  },

  // ───────────────────────────── Explorer (UX) ─────────────────────────────
  {
    id: 'windows.explorer-show-file-extensions',
    name: 'Show file name extensions',
    description: 'Always displays file extensions in File Explorer.',
    technical:
      'Explorer\\Advanced\\HideFileExt=0 shows extensions for known file types (default 1 = hidden). This is a usability and security ' +
      'improvement (e.g. spotting "invoice.pdf.exe"), not a performance change.',
    category: 'windows',
    subcategory: 'Explorer',
    impact: 'Low',
    risk: 'Low',
    restart: 'None',
    compatibility: {},
    tags: ['Recommended'],
    actions: [dword(EXPLORER_ADV, 'HideFileExt', 0, 1)],
  },
  {
    id: 'windows.explorer-open-this-pc',
    name: 'Open File Explorer to "This PC"',
    description: 'Starts File Explorer on This PC instead of Home/Quick access.',
    technical:
      'Explorer\\Advanced\\LaunchTo=1 opens This PC; absent/2 opens Home (Quick access). Home enumerates recent files and, on ' +
      'Windows 11, cloud recommendations from OneDrive/Microsoft 365, which can make Explorer open noticeably slower. UX only.',
    category: 'windows',
    subcategory: 'Explorer',
    impact: 'Low',
    risk: 'Low',
    restart: 'None',
    compatibility: {},
    tags: [],
    actions: [dword(EXPLORER_ADV, 'LaunchTo', 1, null)],
  },
  {
    id: 'windows.explorer-hide-recent',
    name: 'Hide recent and frequent items in Quick access',
    description: 'Stops File Explorer Home from listing recently used files and frequent folders.',
    technical:
      'Explorer\\ShowRecent=0 and ShowFrequent=0 hide recent files and frequent folders in Quick access/Home (absent by default = ' +
      'shown). Useful for privacy on shared screens/streams. Jump lists are controlled separately and keep working.',
    category: 'windows',
    subcategory: 'Explorer',
    impact: 'Low',
    risk: 'Low',
    restart: 'None',
    compatibility: {},
    tags: ['Privacy'],
    actions: [dword(EXPLORER, 'ShowRecent', 0, null), dword(EXPLORER, 'ShowFrequent', 0, null)],
  },
]);
