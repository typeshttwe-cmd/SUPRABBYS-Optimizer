import { defineTweaks, dword, ps, sz, HKCU, MMCSS } from './define';
import type { PowerShellAction } from '../engine/types';

const MOUSE = `${HKCU}\\Control Panel\\Mouse`;
const KEYBOARD = `${HKCU}\\Control Panel\\Keyboard`;
const DESKTOP = `${HKCU}\\Control Panel\\Desktop`;
const ACCESSIBILITY = `${HKCU}\\Control Panel\\Accessibility`;

/**
 * MSISupported on every present PCI display device. `detect` prints the common value when all devices agree, otherwise a
 * per-device map ("PCI\VEN_...=1;PCI\VEN_...=absent"). Revert with no snapshot does nothing (the driver INF may set the value itself).
 */
const gpuMsi = (): PowerShellAction => {
  const en =
    String.raw`$a=@(Get-PnpDevice -Class Display -PresentOnly -EA SilentlyContinue | Where-Object { $_.InstanceId -like 'PCI\*' } | ForEach-Object { [pscustomobject]@{Id=$_.InstanceId;Path=('HKLM:\SYSTEM\CurrentControlSet\Enum\' + $_.InstanceId + '\Device Parameters\Interrupt Management\MessageSignaledInterruptProperties')} })`;
  return ps({
    label: 'PCI display devices: MessageSignaledInterruptProperties\\MSISupported=1',
    detect: String.raw`${en}
if($a.Count -eq 0){ 'unsupported' } else {
  $v=@(foreach($i in $a){ $x=(Get-ItemProperty -LiteralPath $i.Path -Name 'MSISupported' -EA SilentlyContinue).MSISupported; if($null -eq $x){ $i.Id + '=absent' } else { $i.Id + '=' + $x } })
  $u=@($v | ForEach-Object { $_.Split('=')[-1] } | Select-Object -Unique)
  if($u.Count -eq 1){ $u[0] } else { $v -join ';' }
}`,
    apply: String.raw`${en}
foreach($i in $a){ if(-not (Test-Path -LiteralPath $i.Path)){ New-Item -Path $i.Path -Force | Out-Null }; New-ItemProperty -LiteralPath $i.Path -Name 'MSISupported' -Value 1 -PropertyType DWord -Force | Out-Null }`,
    revert: String.raw`${en}
$prev=[string]$Previous
$m=@{}; $all=$null
if($prev -match '='){ foreach($e in $prev.Split(';')){ $kv=$e.Split('='); $m[$kv[0]]=$kv[1] } } else { $all=$prev }
foreach($i in $a){
  if($m.Count -gt 0){ $t=$m[$i.Id] } else { $t=$all }
  if(-not $t -or $t -eq 'unsupported'){ continue }
  if($t -eq 'absent'){ Remove-ItemProperty -LiteralPath $i.Path -Name 'MSISupported' -EA SilentlyContinue }
  else { New-ItemProperty -LiteralPath $i.Path -Name 'MSISupported' -Value ([int64]$t) -PropertyType DWord -Force | Out-Null }
}`,
    expected: '1',
    unsupportedWhen: 'unsupported',
  });
};

export default defineTweaks([
  // ───────────────────────── Mouse ─────────────────────────
  {
    id: 'latency.disable-mouse-acceleration',
    name: 'Disable mouse acceleration (Enhance pointer precision)',
    description: 'Makes cursor movement a fixed multiple of physical mouse movement, independent of speed.',
    technical:
      '"Enhance pointer precision" scales cursor movement by a curve based on mouse velocity (MouseSpeed=1 with thresholds 6/10 enable ' +
      'it). Setting MouseSpeed, MouseThreshold1 and MouseThreshold2 to 0 turns it off, so muscle memory is consistent across slow and fast ' +
      'flicks. Games using raw input already bypass it, but menus, launchers and games reading the cursor position do not. Registry ' +
      'changes are picked up at next sign-in (the Control Panel checkbox applies the same values live).',
    category: 'latency',
    subcategory: 'Mouse',
    impact: 'Medium',
    risk: 'Low',
    restart: 'Recommended',
    compatibility: {},
    tags: ['Recommended', 'Gaming'],
    actions: [sz(MOUSE, 'MouseSpeed', '0', '1'), sz(MOUSE, 'MouseThreshold1', '0', '6'), sz(MOUSE, 'MouseThreshold2', '0', '10')],
    references: ['https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-systemparametersinfoa'],
  },
  {
    id: 'latency.mouse-sensitivity-1to1',
    name: 'Pointer speed 10/20 (1:1 mapping)',
    description: 'Sets the Windows pointer speed slider to the middle notch, where one mouse count moves the cursor one pixel.',
    technical:
      'MouseSensitivity (1-20, default 10) multiplies cursor movement; only the middle value maps mouse counts 1:1 to pixels. Other values ' +
      'either skip pixels (above 10) or drop counts (below 10) for anything reading cursor position. Adjust sensitivity via the mouse DPI ' +
      'and in-game setting instead. This is the Windows default, so it only changes anything if the slider was moved. Applies at next sign-in.',
    category: 'latency',
    subcategory: 'Mouse',
    impact: 'Low',
    risk: 'Low',
    restart: 'Recommended',
    compatibility: {},
    tags: ['Gaming'],
    actions: [sz(MOUSE, 'MouseSensitivity', '10', '10')],
  },

  // ───────────────────────── Keyboard ─────────────────────────
  {
    id: 'latency.keyboard-repeat-fast',
    name: 'Shortest keyboard repeat delay, fastest repeat rate',
    description: 'Makes held keys start repeating sooner and repeat at the maximum rate.',
    technical:
      'KeyboardDelay (0-3, ~250 ms steps from 250 ms; default 1 = ~500 ms) is the wait before auto-repeat starts; KeyboardSpeed (0-31, ' +
      'default 31 ≈ 30 repeats/s) is the repeat rate. Setting delay to 0 shortens the wait to ~250 ms. This affects only typed/repeated ' +
      'characters (menus, chat, text navigation); games that poll key state are unaffected, so it is a responsiveness preference rather than ' +
      'an input-latency fix. Applies at next sign-in.',
    category: 'latency',
    subcategory: 'Keyboard',
    impact: 'Low',
    risk: 'Low',
    restart: 'Recommended',
    compatibility: {},
    tags: [],
    actions: [sz(KEYBOARD, 'KeyboardDelay', '0', '1'), sz(KEYBOARD, 'KeyboardSpeed', '31', '31')],
    references: ['https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-systemparametersinfoa'],
  },
  {
    id: 'latency.disable-accessibility-hotkeys',
    name: 'Disable Sticky/Filter/Toggle Keys shortcuts',
    description: 'Stops Shift x5, holding right Shift and holding Num Lock from triggering accessibility prompts mid-game.',
    technical:
      'Each feature\'s Flags string is a bitmask; bit 0x4 (SKF/FKF/TKF_HOTKEYACTIVE) enables its keyboard shortcut. Clearing it changes ' +
      'the defaults StickyKeys 510→506, Keyboard Response (Filter Keys) 126→122 and ToggleKeys 62→58. The features themselves remain ' +
      'available in Settings > Accessibility; only the hotkeys that pop up a dialog and steal focus from fullscreen games are disabled. ' +
      'Applies at next sign-in.',
    category: 'latency',
    subcategory: 'Keyboard',
    impact: 'Low',
    risk: 'Low',
    restart: 'Recommended',
    compatibility: {},
    tags: ['Recommended', 'Gaming'],
    actions: [
      sz(`${ACCESSIBILITY}\\StickyKeys`, 'Flags', '506', '510'),
      sz(`${ACCESSIBILITY}\\Keyboard Response`, 'Flags', '122', '126'),
      sz(`${ACCESSIBILITY}\\ToggleKeys`, 'Flags', '58', '62'),
    ],
    references: ['https://learn.microsoft.com/en-us/windows/win32/api/winuser/ns-winuser-stickykeys'],
  },

  // ───────────────────────── UI responsiveness ─────────────────────────
  {
    id: 'latency.menu-show-delay',
    name: 'Instant menu display (MenuShowDelay 0)',
    description: 'Removes the 400 ms delay before cascading submenus open on hover.',
    technical:
      'MenuShowDelay (milliseconds, default 400) is how long the pointer must hover over a menu item before its submenu opens (Start/' +
      'context-menu cascades, classic menus). 0 opens them immediately. Purely a desktop UI responsiveness preference with no effect on ' +
      'in-game performance; very low values can make submenus open while the pointer is just passing over. Applies at next sign-in.',
    category: 'latency',
    subcategory: 'UI responsiveness',
    impact: 'Low',
    risk: 'Low',
    restart: 'Recommended',
    compatibility: {},
    tags: [],
    actions: [sz(DESKTOP, 'MenuShowDelay', '0', '400')],
    conflicts: ['windows.menu-show-delay'],
    references: ['https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-systemparametersinfoa'],
  },

  // ───────────────────────── Interrupts ─────────────────────────
  {
    id: 'latency.gpu-msi-mode',
    name: 'Enable MSI (message-signaled interrupts) for the GPU',
    description: 'Switches the graphics card from line-based (INTx) to message-signaled interrupts where the driver leaves it on INTx.',
    technical:
      'With MSISupported=1 under the device\'s Interrupt Management\\MessageSignaledInterruptProperties key, the PnP manager assigns the ' +
      'device MSI/MSI-X vectors instead of a shared legacy IRQ line, avoiding interrupt sharing with other devices and the extra ISR ' +
      'dispatch it causes. AMD, Intel and recent NVIDIA drivers already enable MSI via their INF, so on many systems this is already the ' +
      'state and changes nothing; it mainly matters for older NVIDIA GPUs/drivers. Devices without an MSI capability fall back to INTx. ' +
      'Applied to every present PCI display device; requires a reboot.',
    category: 'latency',
    subcategory: 'Interrupts',
    impact: 'Low',
    risk: 'Moderate',
    restart: 'Required',
    compatibility: {},
    tags: ['Advanced', 'Hardware-specific', 'Latency', 'Requires restart'],
    actions: [gpuMsi()],
    warning: 'If the display fails to start after reboot, boot into Safe Mode and revert this tweak.',
    references: [
      'https://learn.microsoft.com/en-us/windows-hardware/drivers/kernel/enabling-message-signaled-interrupts-in-the-registry',
    ],
  },

  // ───────────────────────── MMCSS ─────────────────────────
  {
    id: 'latency.mmcss-no-lazy-mode',
    name: 'MMCSS: disable lazy mode (NoLazyMode)',
    description: 'Keeps the Multimedia Class Scheduler permanently in its active scheduling mode.',
    technical:
      'NoLazyMode is an undocumented value read by mmcss.sys (it appears in the driver alongside LazyModeTimeout). MMCSS normally drops into ' +
      'a "lazy" mode when no registered multimedia threads are active and stops its periodic priority boosting; NoLazyMode=1 is reported ' +
      'to keep it active. Microsoft does not document the behavior and there is no reliable measurement showing a latency benefit, so this ' +
      'is purely experimental. It only influences threads registered with MMCSS (audio engines, games using AvSetMmThreadCharacteristics).',
    category: 'latency',
    subcategory: 'MMCSS',
    impact: 'Experimental',
    risk: 'Low',
    restart: 'Required',
    compatibility: {},
    tags: ['Experimental', 'Advanced', 'Latency', 'Requires restart'],
    actions: [dword(MMCSS, 'NoLazyMode', 1, null)],
    references: ['https://learn.microsoft.com/en-us/windows/win32/procthread/multimedia-class-scheduler-service'],
  },
]);
