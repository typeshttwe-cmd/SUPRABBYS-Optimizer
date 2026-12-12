import { defineTweaks, powercfg, ps } from './define';
import type { PowerShellAction } from '../engine/types';

/** PowerShell scripts are written with String.raw so backslashes survive untouched. */
const R = String.raw;

/** USB settings power subgroup (no built-in alias on all builds, so GUIDs are used). */
const SUB_USB = '2a737441-1930-4402-8d77-b2bebba308a3';
const USB_SELECTIVE_SUSPEND = '48e6b7a6-50f5-4782-a5d4-53bb8f07e226';
/** "USB 3 Link Power Management" (hidden). 0 = Off, 1 = Minimum, 2 = Moderate, 3 = Maximum power savings. */
const USB3_LINK_POWER = 'd4e98f31-5ffe-4ce1-be31-1b38b384c009';

/**
 * "Allow the computer to turn off this device to save power" for present devices of the given PnP classes.
 *
 * Backed by the documented WMI class root\wmi:MSPower_DeviceEnable (InstanceName = PnP instance id + "_0").
 * detect prints `all=False` / `all=True`, `mixed:<instance>=<bool>;...` (sorted) or `unsupported` when no matching
 * device exposes the checkbox. revert restores per instance from `$Previous`, or re-enables when no snapshot exists.
 */
const devicePowerOff = (label: string, classes: string[], usbOnly: boolean): PowerShellAction => {
  const items =
    R`$ids=@{}; Get-PnpDevice -PresentOnly -ErrorAction SilentlyContinue | Where-Object { @(${classes.map((c) => `'${c}'`).join(',')}) -contains $_.Class` +
    (usbOnly ? R` -and $_.InstanceId -like 'USB\*'` : '') +
    R` } | ForEach-Object { $ids[$_.InstanceId.ToUpper()]=1 }; ` +
    R`Get-CimInstance -Namespace root\wmi -ClassName MSPower_DeviceEnable -ErrorAction SilentlyContinue | ` +
    R`Where-Object { $ids.ContainsKey(($_.InstanceName -replace '_\d+$','').ToUpper()) } | Sort-Object InstanceName`;
  const write = R`Set-CimInstance -InputObject $i -Property @{ Enable = ($v -eq 'True') } -ErrorAction Stop`;
  return ps({
    label,
    detect:
      R`$r=@(); foreach($i in @(${items})){ $r+=($i.InstanceName+'='+$i.Enable) }; ` +
      R`if($r.Count -eq 0){'unsupported'} else { $u=@($r | ForEach-Object { $_.Substring($_.LastIndexOf('=')+1) } | Sort-Object -Unique); ` +
      R`if($u.Count -eq 1){'all='+$u[0]} else {'mixed:'+($r -join ';')} }`,
    apply: R`$v='False'; foreach($i in @(${items})){ if("$($i.Enable)" -ne $v){ ${write} } }`,
    revert:
      R`$P=[string]$Previous; if($P -ne 'unsupported'){ $m=@{}; if($P -like 'mixed:*'){ foreach($e in ($P.Substring(6) -split ';')){ $k=$e.LastIndexOf('='); if($k -gt 0){ $m[$e.Substring(0,$k)]=$e.Substring($k+1) } } }; ` +
      R`foreach($i in @(${items})){ if($P -like 'all=*'){ $v=$P.Substring(4) } elseif($P -like 'mixed:*'){ $v=$m[$i.InstanceName]; if($null -eq $v){ continue } } else { $v='True' }; ` +
      R`if("$($i.Enable)" -ne $v){ ${write} } } }`,
    expected: 'all=False',
    unsupportedWhen: 'unsupported',
  });
};

const DEVICE_POWER_NOTE =
  'Only devices present at apply time are changed; devices plugged in later (or moved to another port, which creates a new instance) ' +
  'keep the Windows default until the tweak is applied again, so the status may show Partial.';

export default defineTweaks([
  {
    id: 'usb.selective-suspend-off',
    name: 'Disable USB selective suspend (power plan)',
    description: 'Stops Windows from suspending idle USB devices and ports on the active power plan.',
    technical:
      'USB selective suspend lets the hub driver put an idle device (and then its port/hub) into suspend; resuming takes several milliseconds ' +
      'and buggy firmware sometimes drops input, audio packets or disconnects instead of waking cleanly (common with USB audio interfaces, ' +
      'DACs, wireless dongles and some mice). Setting the plan value (SUB_USB 48e6b7a6-...) to 0 disables it for all devices. Balanced ' +
      'default is Enabled on AC and DC. Increases idle power, notably on laptops.',
    category: 'usb',
    subcategory: 'Power',
    impact: 'Medium',
    risk: 'Low',
    restart: 'None',
    compatibility: {},
    tags: ['Recommended', 'Latency', 'Laptop caution'],
    actions: [powercfg(SUB_USB, USB_SELECTIVE_SUSPEND, 0, 0, { defaultAc: 1, defaultDc: 1 })],
    references: ['https://learn.microsoft.com/en-us/windows-hardware/drivers/usbcon/usb-selective-suspend'],
  },
  {
    id: 'usb.usb3-link-power-off',
    name: 'Disable USB 3 link power management (U1/U2)',
    description: 'Keeps SuperSpeed USB links in U0 instead of letting them enter U1/U2 low-power link states.',
    technical:
      'The hidden "USB 3 Link Power Management" plan setting (SUB_USB d4e98f31-5ffe-4ce1-be31-1b38b384c009; 0 Off, 1 Minimum, 2 Moderate, ' +
      '3 Maximum power savings) controls whether the USB 3 stack enables U1/U2 link states on SuperSpeed links. Exit latency from U1/U2 is ' +
      'microseconds to a few hundred microseconds, and some hubs/devices misbehave with LPM. Only affects USB 3.x SuperSpeed devices; ' +
      'mice/keyboards are almost always USB 2.0 and unaffected. The setting is unhidden in Power Options.',
    category: 'usb',
    subcategory: 'Power',
    impact: 'Low',
    risk: 'Low',
    restart: 'None',
    compatibility: { note: 'USB 3.x SuperSpeed devices' },
    tags: ['Latency', 'Hardware-specific', 'Laptop caution'],
    actions: [powercfg(SUB_USB, USB3_LINK_POWER, 0, 0, { unhide: true })],
    references: ['https://learn.microsoft.com/en-us/windows-hardware/drivers/usbcon/usb-3-0-lpm-mechanism'],
  },
  {
    id: 'usb.hub-power-management-off',
    name: 'Disallow Windows turning off USB hubs and controllers\' devices',
    description: 'Clears "Allow the computer to turn off this device to save power" on USB root hubs, hubs and composite devices.',
    technical:
      'Each USB hub/composite device exposes the Device Manager power checkbox through the MSPower_DeviceEnable WMI class. When enabled, the ' +
      'hub may be put into D2/D3 when all its children are idle, so the next input or audio packet waits for the hub to resume. Applies to ' +
      'present devices of PnP class "USB" whose instance id starts with USB\\ (root hubs, external hubs, composite parents); host controllers ' +
      '(PCI) are untouched. ' + DEVICE_POWER_NOTE,
    category: 'usb',
    subcategory: 'Device power',
    impact: 'Low',
    risk: 'Low',
    restart: 'None',
    compatibility: {},
    tags: ['Recommended', 'Latency', 'Laptop caution'],
    actions: [devicePowerOff('USB hubs: allow turn off (MSPower_DeviceEnable)', ['USB'], true)],
  },
  {
    id: 'usb.hid-power-management-off',
    name: 'Disallow Windows turning off USB input devices',
    description: 'Clears "Allow the computer to turn off this device to save power" on USB HID devices (mice, keyboards, controllers).',
    technical:
      'USB HID interfaces (PnP class HIDClass, instance id USB\\VID_...) can be idled by the HID/USB stack when the checkbox is enabled; a ' +
      'suspended device must signal remote wake before its first report is delivered, which can drop or delay the first input after idle on ' +
      'some devices (notably wireless receivers and gamepads). Disabling it keeps them in D0. Bluetooth HID devices are not covered (see the ' +
      'Bluetooth tweak). ' + DEVICE_POWER_NOTE,
    category: 'usb',
    subcategory: 'Device power',
    impact: 'Low',
    risk: 'Low',
    restart: 'None',
    compatibility: {},
    tags: ['Recommended', 'Gaming', 'Latency', 'Laptop caution'],
    actions: [devicePowerOff('USB HID devices: allow turn off (MSPower_DeviceEnable)', ['HIDClass'], true)],
  },
  {
    id: 'usb.bluetooth-power-management-off',
    name: 'Disallow Windows turning off the Bluetooth radio',
    description: 'Clears "Allow the computer to turn off this device to save power" on Bluetooth adapters.',
    technical:
      'When Windows may power down the Bluetooth radio (via MSPower_DeviceEnable), connected controllers and headsets can disconnect or ' +
      'stutter after idle while the radio resumes. Applies to present devices of PnP class "Bluetooth" that expose the checkbox (typically the ' +
      'radio itself, whether USB- or PCIe-attached). Audio codec choice and radio contention with 2.4 GHz Wi-Fi are unaffected. Slightly ' +
      'higher idle power. ' + DEVICE_POWER_NOTE,
    category: 'usb',
    subcategory: 'Device power',
    impact: 'Low',
    risk: 'Low',
    restart: 'None',
    compatibility: { note: 'Systems with a Bluetooth adapter' },
    tags: ['Latency', 'Hardware-specific', 'Laptop caution'],
    actions: [devicePowerOff('Bluetooth radio: allow turn off (MSPower_DeviceEnable)', ['Bluetooth'], false)],
  },
]);
