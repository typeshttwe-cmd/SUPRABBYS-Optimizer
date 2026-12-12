import { defineTweaks, dword, appx, POLICIES, CV } from './define';
import type { TweakDefinition, Risk, Compatibility, TweakTag } from '../engine/types';

const CDM = `${CV}\\ContentDeliveryManager`;
const STORE_WARNING = 'Removal is per-user and cannot be rolled back automatically — reinstall from the Microsoft Store.';

/**
 * AppX removal tweaks share the same shape; only the package, wording and risk vary.
 * Removal uses Remove-AppxPackage for the current user only (the provisioned copy stays,
 * so new user profiles still get the app and feature updates may re-add it).
 */
const appxTweak = (o: {
  id: string;
  name: string;
  description: string;
  technical: string;
  packages: string[];
  storeName: string;
  risk?: Risk;
  compatibility?: Compatibility;
  tags?: TweakTag[];
  extraWarning?: string;
}): TweakDefinition => ({
  id: `debloat.${o.id}`,
  name: o.name,
  description: o.description,
  technical:
    o.technical +
    ' Removal is for the current user only; the provisioned package remains, so new user accounts and some feature updates may re-install it.',
  category: 'debloat',
  subcategory: 'Preinstalled apps',
  impact: 'Low',
  risk: o.risk ?? 'Low',
  restart: 'None',
  compatibility: o.compatibility ?? {},
  tags: ['Irreversible', ...(o.tags ?? [])],
  actions: o.packages.map((p) => appx(p, o.storeName)),
  warning: o.extraWarning ? `${o.extraWarning} ${STORE_WARNING}` : STORE_WARNING,
});

export default defineTweaks([
  // ───────────────────────────── Policies ─────────────────────────────
  {
    id: 'debloat.disable-consumer-features',
    name: 'Disable Windows consumer features',
    description: 'Stops Windows from automatically installing promoted third-party apps and games for new users.',
    technical:
      'DisableWindowsConsumerFeatures=1 under Policies\\CloudContent turns off the "Microsoft consumer experiences" that pin and ' +
      'auto-install sponsored apps (Candy Crush, Spotify, TikTok, etc.) into Start and push suggestions from the cloud. Since Windows ' +
      '10 1803 this policy is honored only on Enterprise and Education; Home and Pro ignore it (use the silent app installs tweak ' +
      'instead). It does not remove apps that are already installed.',
    category: 'debloat',
    subcategory: 'Policies',
    impact: 'Low',
    risk: 'Low',
    restart: 'Recommended',
    compatibility: { note: 'Honored only on Enterprise / Education editions; Home and Pro ignore this policy.' },
    tags: ['Privacy'],
    actions: [dword(`${POLICIES}\\CloudContent`, 'DisableWindowsConsumerFeatures', 1, null)],
    references: ['https://learn.microsoft.com/en-us/windows/client-management/mdm/policy-csp-experience#allowwindowsconsumerfeatures'],
  },
  {
    id: 'debloat.disable-silent-app-installs',
    name: 'Disable automatic installation of suggested apps',
    description: 'Prevents the Content Delivery Manager from silently installing promoted apps into Start.',
    technical:
      'ContentDeliveryManager SilentInstalledAppsEnabled, PreInstalledAppsEnabled, PreInstalledAppsEverEnabled and ' +
      'OemPreInstalledAppsEnabled control whether Windows/OEM "suggested" apps are automatically downloaded for this user. These ' +
      'per-user switches work on Home and Pro where the consumer-features policy is ignored. Already installed apps are not removed; ' +
      'this only stops new ones from appearing (e.g. after feature updates).',
    category: 'debloat',
    subcategory: 'Policies',
    impact: 'Low',
    risk: 'Low',
    restart: 'None',
    compatibility: {},
    tags: ['Recommended', 'Privacy'],
    actions: [
      dword(CDM, 'SilentInstalledAppsEnabled', 0, 1),
      dword(CDM, 'PreInstalledAppsEnabled', 0, 1),
      dword(CDM, 'PreInstalledAppsEverEnabled', 0, 1),
      dword(CDM, 'OemPreInstalledAppsEnabled', 0, 1),
    ],
  },
  {
    id: 'debloat.disable-onedrive',
    name: 'Disable OneDrive sync (policy)',
    description: 'Prevents the OneDrive client from running and syncing, without uninstalling it.',
    technical:
      'The DisableFileSyncNGSC=1 policy (Policies\\Microsoft\\Windows\\OneDrive) stops OneDrive.exe from starting and removes its ' +
      'Explorer integration; it no longer uploads/downloads in the background, which can consume disk I/O and bandwidth during ' +
      'gaming. This is preferred over uninstalling because it is fully reversible. Files already in the OneDrive folder stay on ' +
      'disk, but cloud-only (Files On-Demand) placeholders become inaccessible, and if Desktop/Documents/Pictures were redirected ' +
      'to OneDrive (folder backup), they stop syncing. Office apps can still open OneDrive files via the web.',
    category: 'debloat',
    subcategory: 'OneDrive',
    impact: 'Low',
    risk: 'Moderate',
    restart: 'Recommended',
    compatibility: {},
    tags: [],
    actions: [dword(`${POLICIES}\\OneDrive`, 'DisableFileSyncNGSC', 1, null)],
    warning:
      'Make sure no files exist only in the cloud (online-only) and that Desktop/Documents backup is turned off first, or those files will stop syncing.',
    references: ['https://learn.microsoft.com/en-us/sharepoint/use-group-policy#prevent-users-from-using-onedrive-for-file-storage'],
  },

  // ───────────────────────────── Preinstalled apps ─────────────────────────────
  appxTweak({
    id: 'remove-bing-news',
    name: 'Remove Microsoft News',
    description: 'Uninstalls the Microsoft News (BingNews) app.',
    technical: 'Microsoft.BingNews is the MSN news reader; it registers background tasks for live tile / notification updates.',
    packages: ['Microsoft.BingNews'],
    storeName: 'Microsoft News',
    tags: ['Recommended'],
  }),
  appxTweak({
    id: 'remove-bing-weather',
    name: 'Remove MSN Weather',
    description: 'Uninstalls the MSN Weather app.',
    technical:
      'Microsoft.BingWeather periodically refreshes forecasts in the background. The Widgets board and the taskbar weather display ' +
      'are separate components and are not affected.',
    packages: ['Microsoft.BingWeather'],
    storeName: 'MSN Weather',
    tags: ['Recommended'],
  }),
  appxTweak({
    id: 'remove-get-help',
    name: 'Remove Get Help',
    description: 'Uninstalls the Get Help support app.',
    technical:
      'Microsoft.GetHelp is the support/virtual-agent app. Some built-in troubleshooters on Windows 11 23H2+ redirect into Get Help, ' +
      'so those "Get help" links stop working.',
    packages: ['Microsoft.GetHelp'],
    storeName: 'Get Help',
  }),
  appxTweak({
    id: 'remove-tips',
    name: 'Remove Tips',
    description: 'Uninstalls the Tips (Getstarted) app.',
    technical: 'Microsoft.Getstarted shows Windows feature tips and is the target of several "learn more" notifications.',
    packages: ['Microsoft.Getstarted'],
    storeName: 'Microsoft Tips',
    tags: ['Recommended'],
  }),
  appxTweak({
    id: 'remove-solitaire',
    name: 'Remove Microsoft Solitaire Collection',
    description: 'Uninstalls the ad-supported Solitaire Collection.',
    technical: 'Microsoft.MicrosoftSolitaireCollection is an ad-supported game with Xbox Live integration.',
    packages: ['Microsoft.MicrosoftSolitaireCollection'],
    storeName: 'Microsoft Solitaire Collection',
    tags: ['Recommended'],
  }),
  appxTweak({
    id: 'remove-people',
    name: 'Remove People',
    description: 'Uninstalls the legacy People (contacts) app.',
    technical:
      'Microsoft.People is the Windows 10 contacts app (deprecated). The Mail and Calendar app uses it for contact pickers on Windows 10.',
    packages: ['Microsoft.People'],
    storeName: 'Microsoft People',
    compatibility: { os: ['win10'] },
  }),
  appxTweak({
    id: 'remove-feedback-hub',
    name: 'Remove Feedback Hub',
    description: 'Uninstalls the Feedback Hub app.',
    technical:
      'Microsoft.WindowsFeedbackHub submits feedback and diagnostic captures to Microsoft. Required for Windows Insider participants ' +
      'to report issues.',
    packages: ['Microsoft.WindowsFeedbackHub'],
    storeName: 'Feedback Hub',
    tags: ['Privacy'],
  }),
  appxTweak({
    id: 'remove-media-player',
    name: 'Remove Media Player / Groove Music',
    description: 'Uninstalls the modern Media Player (Windows 11) or Groove Music (Windows 10).',
    technical:
      'Microsoft.ZuneMusic is Groove Music on Windows 10 and the default "Media Player" for audio and video on Windows 11. Removing ' +
      'it leaves audio/video files without a modern default player (Legacy Windows Media Player or a third-party player such as VLC/mpv ' +
      'must be used).',
    packages: ['Microsoft.ZuneMusic'],
    storeName: 'Media Player',
    risk: 'Moderate',
    extraWarning: 'On Windows 11 this is the default audio/video player — install an alternative first.',
  }),
  appxTweak({
    id: 'remove-movies-tv',
    name: 'Remove Movies & TV',
    description: 'Uninstalls the Movies & TV (Films & TV) app.',
    technical:
      'Microsoft.ZuneVideo is the Movies & TV store/player app. Purchased Microsoft movies can no longer be played locally after removal.',
    packages: ['Microsoft.ZuneVideo'],
    storeName: 'Movies & TV',
  }),
  appxTweak({
    id: 'remove-clipchamp',
    name: 'Remove Clipchamp',
    description: 'Uninstalls the Clipchamp video editor.',
    technical: 'Clipchamp.Clipchamp is a web-based video editor preinstalled on Windows 11 22H2+.',
    packages: ['Clipchamp.Clipchamp'],
    storeName: 'Microsoft Clipchamp',
    compatibility: { os: ['win11'] },
    tags: ['Recommended'],
  }),
  appxTweak({
    id: 'remove-teams-consumer',
    name: 'Remove Microsoft Teams (consumer / chat)',
    description: 'Uninstalls the preinstalled Teams app and Windows 11 Chat integration.',
    technical:
      'MicrosoftTeams is the Windows 11 22H2 "Chat" consumer Teams; MSTeams is the newer unified Teams client that autostarts at ' +
      'sign-in and keeps WebView2 processes running. Note that MSTeams is also the work/school Teams client.',
    packages: ['MicrosoftTeams', 'MSTeams'],
    storeName: 'Microsoft Teams',
    risk: 'Moderate',
    compatibility: { os: ['win11'] },
    extraWarning: 'MSTeams is also the work/school Teams client — do not remove if you use Teams for work.',
  }),
  appxTweak({
    id: 'remove-todo',
    name: 'Remove Microsoft To Do',
    description: 'Uninstalls the Microsoft To Do app.',
    technical: 'Microsoft.Todos is the task-list app that syncs with Outlook tasks; tasks remain in your Microsoft account.',
    packages: ['Microsoft.Todos'],
    storeName: 'Microsoft To Do',
  }),
  appxTweak({
    id: 'remove-power-automate',
    name: 'Remove Power Automate',
    description: 'Uninstalls Power Automate for desktop.',
    technical: 'Microsoft.PowerAutomateDesktop is a desktop RPA/automation tool preinstalled on Windows 11.',
    packages: ['Microsoft.PowerAutomateDesktop'],
    storeName: 'Power Automate',
    compatibility: { os: ['win11'] },
  }),
  appxTweak({
    id: 'remove-phone-link',
    name: 'Remove Phone Link',
    description: 'Uninstalls Phone Link (Your Phone).',
    technical:
      'Microsoft.YourPhone connects Android/iPhone devices for notifications, messages, calls and photos and runs background ' +
      'processes once set up. Removal breaks those features and the Start menu mobile companion panel.',
    packages: ['Microsoft.YourPhone'],
    storeName: 'Phone Link',
    risk: 'Moderate',
    extraWarning: 'Phone notifications, texts and calls on the PC stop working.',
  }),
  appxTweak({
    id: 'remove-outlook-new',
    name: 'Remove new Outlook',
    description: 'Uninstalls the new Outlook for Windows app.',
    technical:
      'Microsoft.OutlookForWindows is the WebView-based Outlook that replaced Mail and Calendar in 2024. Classic Outlook (Microsoft 365) ' +
      'is a separate Win32 app and is not affected.',
    packages: ['Microsoft.OutlookForWindows'],
    storeName: 'Outlook for Windows',
    risk: 'Moderate',
    extraWarning: 'You will need another mail client if this is the one you use.',
  }),
  appxTweak({
    id: 'remove-mail-calendar',
    name: 'Remove Mail and Calendar (legacy)',
    description: 'Uninstalls the retired Mail and Calendar app.',
    technical:
      'microsoft.windowscommunicationsapps is the legacy Mail and Calendar app, retired at the end of 2024 and replaced by new Outlook. ' +
      'It keeps background sync tasks registered while installed.',
    packages: ['microsoft.windowscommunicationsapps'],
    storeName: 'Mail and Calendar (retired — use Outlook for Windows)',
  }),
  appxTweak({
    id: 'remove-maps',
    name: 'Remove Windows Maps',
    description: 'Uninstalls the Maps app.',
    technical: 'Microsoft.WindowsMaps is the Bing Maps client; offline maps downloaded through it are no longer usable after removal.',
    packages: ['Microsoft.WindowsMaps'],
    storeName: 'Windows Maps',
  }),
  appxTweak({
    id: 'remove-clock',
    name: 'Remove Clock (Alarms & Clock)',
    description: 'Uninstalls the Clock app.',
    technical:
      'Microsoft.WindowsAlarms provides alarms, timers, stopwatch, world clock and Focus sessions. On Windows 11 the Focus feature in ' +
      'the notification center uses this app for its timer.',
    packages: ['Microsoft.WindowsAlarms'],
    storeName: 'Windows Clock',
    extraWarning: 'Alarms, timers and Focus sessions stop working.',
  }),
  appxTweak({
    id: 'remove-3d-viewer',
    name: 'Remove 3D Viewer',
    description: 'Uninstalls 3D Viewer.',
    technical: 'Microsoft.Microsoft3DViewer views 3D models (.glb/.3mf/.fbx). Preinstalled on Windows 10 only.',
    packages: ['Microsoft.Microsoft3DViewer'],
    storeName: '3D Viewer',
    compatibility: { os: ['win10'] },
  }),
  appxTweak({
    id: 'remove-mixed-reality-portal',
    name: 'Remove Mixed Reality Portal',
    description: 'Uninstalls the Windows Mixed Reality Portal.',
    technical:
      'Microsoft.MixedReality.Portal is the setup/home app for Windows Mixed Reality headsets (WMR was deprecated in 2023). Removing it ' +
      'breaks WMR headsets, including SteamVR with WMR.',
    packages: ['Microsoft.MixedReality.Portal'],
    storeName: 'Mixed Reality Portal',
    compatibility: { os: ['win10'] },
    extraWarning: 'Windows Mixed Reality headsets will stop working.',
  }),
  appxTweak({
    id: 'remove-skype',
    name: 'Remove Skype',
    description: 'Uninstalls the preinstalled Skype app.',
    technical: 'Microsoft.SkypeApp is the UWP Skype client; Skype itself was retired by Microsoft in May 2025.',
    packages: ['Microsoft.SkypeApp'],
    storeName: 'Skype (retired)',
    tags: ['Recommended'],
  }),
  appxTweak({
    id: 'remove-office-hub',
    name: 'Remove Microsoft 365 (Office) hub',
    description: 'Uninstalls the Microsoft 365 / Office launcher app.',
    technical:
      'Microsoft.MicrosoftOfficeHub is a launcher/web-wrapper that promotes Microsoft 365 subscriptions. Installed Office desktop ' +
      'apps (Word, Excel) are unaffected.',
    packages: ['Microsoft.MicrosoftOfficeHub'],
    storeName: 'Microsoft 365 Copilot',
    tags: ['Recommended'],
  }),
  appxTweak({
    id: 'remove-cortana-app',
    name: 'Remove Cortana app',
    description: 'Uninstalls the standalone Cortana app.',
    technical: 'Microsoft.549981C3F5F10 is the standalone Cortana app (Windows 10 2004+ / early Windows 11), deprecated in 2023.',
    packages: ['Microsoft.549981C3F5F10'],
    storeName: 'Cortana',
    tags: ['Recommended', 'Privacy'],
  }),
  appxTweak({
    id: 'remove-copilot-app',
    name: 'Remove Copilot app',
    description: 'Uninstalls the Microsoft Copilot app.',
    technical:
      'Microsoft.Copilot is the Store-delivered Copilot app that replaced the sidebar on Windows 11 24H2+ (the TurnOffWindowsCopilot ' +
      'policy no longer applies to it). It can autostart and keep a WebView2 process alive. The Copilot key on new keyboards will ' +
      'open nothing (or Search) afterwards.',
    packages: ['Microsoft.Copilot'],
    storeName: 'Microsoft Copilot',
    compatibility: { os: ['win11'] },
    tags: ['Privacy'],
  }),
  appxTweak({
    id: 'remove-photos',
    name: 'Remove Photos',
    description: 'Uninstalls the Microsoft Photos app.',
    technical:
      'Microsoft.Windows.Photos is the default image viewer and basic editor. Removing it leaves images without a modern default viewer ' +
      '(install an alternative such as ImageGlass/IrfanView first). Clipchamp video editing integration from Photos is lost.',
    packages: ['Microsoft.Windows.Photos'],
    storeName: 'Microsoft Photos',
    risk: 'Moderate',
    extraWarning: 'Photos is the default image viewer — install an alternative first.',
  }),
  appxTweak({
    id: 'remove-calculator',
    name: 'Remove Calculator',
    description: 'Uninstalls the Windows Calculator app.',
    technical: 'Microsoft.WindowsCalculator has no background activity; removing it only saves disk space. The calculator key opens nothing.',
    packages: ['Microsoft.WindowsCalculator'],
    storeName: 'Windows Calculator',
  }),
  appxTweak({
    id: 'remove-xbox-app',
    name: 'Remove Xbox app',
    description: 'Uninstalls the Xbox app (PC Game Pass client).',
    technical:
      'Microsoft.GamingApp is the Xbox PC app used to browse, install and launch PC Game Pass / Microsoft Store games and manage ' +
      'Xbox social features. Xbox Identity Provider and Game Bar are deliberately kept so Xbox sign-in in games still works.',
    packages: ['Microsoft.GamingApp'],
    storeName: 'Xbox',
    risk: 'Moderate',
    tags: ['Gaming'],
    extraWarning: 'PC Game Pass games cannot be installed, updated or launched without the Xbox app.',
  }),
]);
