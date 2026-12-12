import { defineTweaks, dword, CV, HKCU, POLICIES } from './define';

const GAMEBAR = `${HKCU}\\Software\\Microsoft\\GameBar`;
const GAME_CONFIG_STORE = `${HKCU}\\System\\GameConfigStore`;
const GAMEDVR_USER = `${CV}\\GameDVR`;
const GAMEDVR_POLICY = `${POLICIES}\\GameDVR`;
const AUDIO = `${HKCU}\\Software\\Microsoft\\Multimedia\\Audio`;

export default defineTweaks([
  // ───────────────────────── Game Mode ─────────────────────────
  {
    id: 'gaming.enable-game-mode',
    name: 'Enable Game Mode',
    description: 'Ensures Windows Game Mode is on so games get scheduling priority and Windows Update stays out of the way while playing.',
    technical:
      'When Game Mode detects a game in the foreground it prioritizes the game\'s threads over background work, prevents Windows Update ' +
      'from installing drivers or showing restart notifications. It is on by default since ' +
      'Windows 10 1903 (values absent = enabled); this tweak pins AutoGameModeEnabled/AllowAutoGameMode to 1 in case it was disabled by ' +
      'another tool. Early (2017-2018) builds had stutter reports with Game Mode; current builds do not, and OBS recommends leaving it on.',
    category: 'gaming',
    subcategory: 'Game Mode',
    impact: 'Low',
    risk: 'Low',
    restart: 'None',
    compatibility: { minBuild: 15063 },
    tags: ['Recommended', 'Gaming'],
    actions: [dword(GAMEBAR, 'AutoGameModeEnabled', 1, null), dword(GAMEBAR, 'AllowAutoGameMode', 1, null)],
  },

  // ───────────────────────── Capture ─────────────────────────
  {
    id: 'gaming.disable-game-dvr',
    name: 'Disable Game DVR / Xbox Game Bar capture',
    description: 'Turns off Game Bar screen capture and background recording for the current user.',
    technical:
      'GameDVR_Enabled (GameConfigStore) and AppCaptureEnabled (CurrentVersion\\GameDVR) are the "Record game clips/screenshots" switches; ' +
      'HistoricalCaptureEnabled is "Record what happened" (background recording). Background recording keeps a hardware encoder session and ' +
      'a rolling buffer active during gameplay, which costs GPU encoder time, VRAM and disk writes. With capture fully off the Game Bar ' +
      'capture pipeline is not initialized when a game starts. Use another tool (NVIDIA/AMD/OBS) for clips if needed.',
    category: 'gaming',
    subcategory: 'Capture',
    impact: 'Medium',
    risk: 'Low',
    restart: 'None',
    compatibility: {},
    tags: ['Recommended', 'Gaming'],
    actions: [
      dword(GAME_CONFIG_STORE, 'GameDVR_Enabled', 0, 1),
      dword(GAMEDVR_USER, 'AppCaptureEnabled', 0, null),
      dword(GAMEDVR_USER, 'HistoricalCaptureEnabled', 0, null),
    ],
  },
  {
    id: 'gaming.policy-disable-game-dvr',
    name: 'Disable Game DVR by policy (all users)',
    description: 'Applies the "Enables or disables Windows Game Recording and Broadcasting" Group Policy set to Disabled.',
    technical:
      'AllowGameDVR=0 under Policies\\Microsoft\\Windows\\GameDVR is the documented ApplicationManagement/AllowGameDVR policy. It disables ' +
      'Game Bar recording and broadcasting machine-wide and greys out the per-user toggles, so Xbox app updates or new user profiles cannot ' +
      're-enable it. Game Bar widgets (performance overlay, audio, Xbox social) keep working. Removing the value restores the default.',
    category: 'gaming',
    subcategory: 'Capture',
    impact: 'Medium',
    risk: 'Low',
    restart: 'Recommended',
    compatibility: {},
    tags: ['Gaming'],
    actions: [dword(GAMEDVR_POLICY, 'AllowGameDVR', 0, null)],
    references: ['https://learn.microsoft.com/en-us/windows/client-management/mdm/policy-csp-applicationmanagement#allowgamedvr'],
  },

  // ───────────────────────── Fullscreen ─────────────────────────
  {
    id: 'gaming.disable-fullscreen-optimizations',
    name: 'Disable fullscreen optimizations globally',
    description: 'Asks DXGI to honor true exclusive fullscreen instead of converting it to an optimized borderless flip-model window.',
    technical:
      'Fullscreen optimizations (FSO) silently run exclusive-fullscreen games as a DWM-managed flip-model surface with independent flip, ' +
      'which is what lets overlays and fast Alt-Tab work. On current Windows builds latency is effectively the same as exclusive fullscreen, ' +
      'so for most games this has no benefit and can make Alt-Tab slower. The GameConfigStore values used here (HonorUserFSEBehaviorMode, ' +
      'DXGIHonorFSEWindowsCompatible, FSEBehavior) are undocumented; the supported equivalent is the per-exe "Disable fullscreen ' +
      'optimizations" compatibility checkbox. Keep only if a specific game measurably behaves better.',
    category: 'gaming',
    subcategory: 'Fullscreen',
    impact: 'Experimental',
    risk: 'Low',
    restart: 'Recommended',
    compatibility: {},
    tags: ['Experimental', 'Gaming'],
    actions: [
      dword(GAME_CONFIG_STORE, 'GameDVR_FSEBehaviorMode', 2, 2),
      dword(GAME_CONFIG_STORE, 'GameDVR_FSEBehavior', 2, null),
      dword(GAME_CONFIG_STORE, 'GameDVR_HonorUserFSEBehaviorMode', 1, 0),
      dword(GAME_CONFIG_STORE, 'GameDVR_DXGIHonorFSEWindowsCompatible', 1, 0),
    ],
    warning: 'Undocumented values. Fullscreen optimizations are beneficial for most modern games; measure before keeping.',
    references: ['https://devblogs.microsoft.com/directx/demystifying-full-screen-optimizations/'],
  },

  // ───────────────────────── Xbox Game Bar ─────────────────────────
  {
    id: 'gaming.disable-gamebar-controller-button',
    name: 'Don\'t open Game Bar with the controller Xbox button',
    description: 'Stops the Xbox/Guide button on a controller from popping up Xbox Game Bar mid-game.',
    technical:
      'UseNexusForGameBarEnabled is the "Allow your controller to open Game Bar" switch in Settings > Gaming > Xbox Game Bar. When on, ' +
      'pressing the Guide button invokes the Game Bar overlay, which steals focus from the game and conflicts with Steam Big Picture\'s ' +
      'own Guide-button handling. Win+G is unaffected. Pure behavior change; no performance effect.',
    category: 'gaming',
    subcategory: 'Xbox Game Bar',
    impact: 'Low',
    risk: 'Low',
    restart: 'None',
    compatibility: {},
    tags: ['Gaming'],
    actions: [dword(GAMEBAR, 'UseNexusForGameBarEnabled', 0, null)],
  },
  {
    id: 'gaming.hide-gamebar-startup-panel',
    name: 'Hide Game Bar startup tips',
    description: 'Suppresses the "Press Win+G to open Game Bar" panel that appears when a game launches.',
    technical:
      'ShowStartupPanel=0 under HKCU\\Software\\Microsoft\\GameBar disables the tip toast Game Bar shows at game start. The toast is a ' +
      'small overlay window that can briefly take focus or cause a frame hitch in fullscreen titles. No functional loss; Game Bar still ' +
      'opens with Win+G.',
    category: 'gaming',
    subcategory: 'Xbox Game Bar',
    impact: 'Low',
    risk: 'Low',
    restart: 'None',
    compatibility: {},
    tags: ['Gaming'],
    actions: [dword(GAMEBAR, 'ShowStartupPanel', 0, null)],
  },

  // ───────────────────────── Xbox services ─────────────────────────

  // ───────────────────────── Background ─────────────────────────
  {
    id: 'gaming.disable-audio-ducking',
    name: 'Disable automatic audio ducking',
    description: 'Stops Windows from lowering game audio by 80% when a voice/communications app opens an audio stream.',
    technical:
      'The Sound control panel\'s Communications tab ("When Windows detects communications activity") defaults to "Reduce the volume of ' +
      'other sounds by 80%". Voice chat apps that open a communications-category stream (Discord, Teams, some in-game VOIP) then duck all ' +
      'other audio, including the game. UserDuckingPreference=3 selects "Do nothing". Applies to new audio sessions.',
    category: 'gaming',
    subcategory: 'Audio',
    impact: 'Low',
    risk: 'Low',
    restart: 'None',
    compatibility: {},
    tags: ['Gaming'],
    actions: [dword(AUDIO, 'UserDuckingPreference', 3, null)],
    references: ['https://learn.microsoft.com/en-us/windows/win32/coreaudio/default-ducking-experience'],
  },
]);
