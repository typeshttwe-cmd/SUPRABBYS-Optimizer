/**
 * Hardware detection. A single read-only PowerShell/CIM script collects raw
 * data as JSON; `parseHardware` (pure, unit-tested) normalizes it.
 */
import type { SystemProfile } from './compat';
import type { Vendor } from './types';

export interface GpuInfo {
  name: string;
  vendor: Vendor | 'other';
  driverVersion: string;
  /** NVIDIA-style driver version (e.g. 566.36) when derivable. */
  vendorDriverVersion?: string;
  vramMB: number | null;
  resolution?: string;
  refreshRate?: number;
}

export interface DiskInfo {
  model: string;
  mediaType: 'SSD' | 'HDD' | 'Unspecified';
  busType: string;
  sizeGB: number;
  isSystem?: boolean;
}

export interface MemoryModule {
  capacityGB: number;
  speedMTs: number | null;
  configuredSpeedMTs: number | null;
  manufacturer: string;
  partNumber: string;
  slot: string;
}

export interface NetAdapterInfo {
  name: string;
  description: string;
  linkSpeed: string;
  mac: string;
  status: string;
  wireless: boolean;
}

export interface HardwareInfo {
  cpu: { name: string; vendor: 'intel' | 'amd' | 'other'; cores: number; threads: number; baseClockMHz: number | null; l3KB: number | null; hybrid: boolean | null };
  gpus: GpuInfo[];
  memory: { totalGB: number; modules: MemoryModule[]; channelsGuess: string };
  motherboard: { manufacturer: string; product: string; biosVersion: string; biosDate: string };
  disks: DiskInfo[];
  network: NetAdapterInfo[];
  os: { caption: string; edition: string; version: string; build: number; ubr: number | null; displayVersion: string; architecture: string; installDate: string };
  system: { manufacturer: string; model: string; hasBattery: boolean; isAdmin: boolean; virtualMachine: boolean };
  detectedAt: string;
}

/** Read-only detection script — returns one JSON document. */
export const HARDWARE_SCRIPT = String.raw`
$ErrorActionPreference = 'SilentlyContinue'
$cpu = Get-CimInstance Win32_Processor | Select-Object -First 1 Name, Manufacturer, NumberOfCores, NumberOfLogicalProcessors, MaxClockSpeed, L3CacheSize
$gpu = @(Get-CimInstance Win32_VideoController | Select-Object Name, AdapterCompatibility, DriverVersion, AdapterRAM, CurrentHorizontalResolution, CurrentVerticalResolution, CurrentRefreshRate, PNPDeviceID)
$vram = @{}
Get-ChildItem 'HKLM:\SYSTEM\CurrentControlSet\Control\Class\{4d36e968-e325-11ce-bfc1-08002be10318}' | ForEach-Object {
  $p = Get-ItemProperty $_.PSPath
  if ($p.DriverDesc -and $p.'HardwareInformation.qwMemorySize') { $vram[$p.DriverDesc] = [int64]$p.'HardwareInformation.qwMemorySize' }
}
$mem = @(Get-CimInstance Win32_PhysicalMemory | Select-Object Capacity, Speed, ConfiguredClockSpeed, Manufacturer, PartNumber, DeviceLocator, BankLabel)
$bb = Get-CimInstance Win32_BaseBoard | Select-Object -First 1 Manufacturer, Product
$bios = Get-CimInstance Win32_BIOS | Select-Object -First 1 SMBIOSBIOSVersion, ReleaseDate
$cs = Get-CimInstance Win32_ComputerSystem | Select-Object -First 1 Manufacturer, Model, TotalPhysicalMemory, HypervisorPresent
$os = Get-CimInstance Win32_OperatingSystem | Select-Object -First 1 Caption, Version, BuildNumber, OSArchitecture, InstallDate
$cv = Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion'
$disks = @(Get-PhysicalDisk | Select-Object FriendlyName, MediaType, BusType, Size, DeviceId)
$sysDiskNum = (Get-Partition -DriveLetter ($env:SystemDrive.TrimEnd(':')) | Select-Object -First 1).DiskNumber
$nets = @(Get-NetAdapter -Physical | Select-Object Name, InterfaceDescription, LinkSpeed, MacAddress, Status, NdisPhysicalMedium)
$bat = @(Get-CimInstance Win32_Battery).Count -gt 0
$admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
[pscustomobject]@{
  cpu = $cpu; gpu = $gpu; vram = $vram; mem = $mem; board = $bb; bios = $bios; cs = $cs; os = $os
  edition = $cv.EditionID; displayVersion = $cv.DisplayVersion; ubr = $cv.UBR
  disks = $disks; sysDisk = $sysDiskNum; nets = $nets; battery = $bat; admin = $admin
} | ConvertTo-Json -Depth 4 -Compress
`;

const arr = <T>(x: T | T[] | null | undefined): T[] => (x == null ? [] : Array.isArray(x) ? x : [x]);
const str = (x: unknown) => (typeof x === 'string' ? x.trim() : x == null ? '' : String(x));
const num = (x: unknown): number | null => (typeof x === 'number' && Number.isFinite(x) ? x : typeof x === 'string' && x.trim() && !Number.isNaN(Number(x)) ? Number(x) : null);

export function gpuVendor(name: string, compat = ''): Vendor | 'other' {
  const s = `${name} ${compat}`.toLowerCase();
  if (/nvidia|geforce|quadro|rtx|gtx/.test(s)) return 'nvidia';
  if (/\bamd\b|radeon|advanced micro devices|\bati\b/.test(s)) return 'amd';
  if (/intel|arc\b|iris|uhd graphics/.test(s)) return 'intel';
  return 'other';
}

/** NVIDIA Windows driver 32.0.15.6636 → 566.36 (last 5 digits of the last two groups). */
export function nvidiaDriverVersion(winVersion: string): string | undefined {
  const parts = winVersion.split('.');
  if (parts.length !== 4) return undefined;
  const digits = (parts[2]! + parts[3]!.padStart(4, '0')).slice(-5);
  if (digits.length !== 5) return undefined;
  return `${Number(digits.slice(0, 3))}.${digits.slice(3)}`;
}

const MEDIA: Record<string, DiskInfo['mediaType']> = { '3': 'HDD', '4': 'SSD', HDD: 'HDD', SSD: 'SSD' };
const BUS: Record<string, string> = { '17': 'NVMe', '11': 'SATA', '7': 'USB', '3': 'ATA', '8': 'RAID', '10': 'SAS', '16': 'File-backed virtual', '15': 'Virtual' };

function wmiDate(s: string): string {
  const m = /^(\d{4})(\d{2})(\d{2})/.exec(s);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  const d = /\/Date\((\d+)\)\//.exec(s);
  if (d) return new Date(Number(d[1])).toISOString().slice(0, 10);
  return s;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function parseHardware(raw: any): HardwareInfo {
  const cpuName = str(raw?.cpu?.Name);
  const cpuVendorRaw = `${cpuName} ${str(raw?.cpu?.Manufacturer)}`.toLowerCase();
  const cpuVendor = cpuVendorRaw.includes('intel') ? 'intel' : /amd|advanced micro/.test(cpuVendorRaw) ? 'amd' : 'other';
  const cores = num(raw?.cpu?.NumberOfCores) ?? 0;
  const threads = num(raw?.cpu?.NumberOfLogicalProcessors) ?? 0;
  // Intel hybrid (P+E cores): 12th gen+ Core i5/i7/i9 or Core Ultra where threads < 2*cores.
  const hybrid = cpuVendor === 'intel' && threads > 0 && cores > 0 ? threads < cores * 2 && /(1[2-9]\d{2,3}|ultra)/i.test(cpuName) : cpuVendor === 'intel' ? null : false;

  const vram = (raw?.vram ?? {}) as Record<string, number>;
  const gpus: GpuInfo[] = arr(raw?.gpu)
    .map((g: Record<string, unknown>) => {
      const name = str(g.Name);
      const vendor = gpuVendor(name, str(g.AdapterCompatibility));
      const driverVersion = str(g.DriverVersion);
      const qw = vram[name];
      const adapterRam = num(g.AdapterRAM);
      const vramMB = qw ? Math.round(qw / 1048576) : adapterRam && adapterRam > 0 ? Math.round(adapterRam / 1048576) : null;
      const w = num(g.CurrentHorizontalResolution);
      const h = num(g.CurrentVerticalResolution);
      return {
        name,
        vendor,
        driverVersion,
        vendorDriverVersion: vendor === 'nvidia' ? nvidiaDriverVersion(driverVersion) : undefined,
        vramMB,
        resolution: w && h ? `${w}×${h}` : undefined,
        refreshRate: num(g.CurrentRefreshRate) ?? undefined,
      };
    })
    .filter((g) => g.name && !/basic display|remote display|parsec|virtual display|meta virtual|idd/i.test(g.name));

  const modules: MemoryModule[] = arr(raw?.mem).map((m: Record<string, unknown>) => ({
    capacityGB: Math.round(((num(m.Capacity) ?? 0) / 1073741824) * 10) / 10,
    speedMTs: num(m.Speed),
    configuredSpeedMTs: num(m.ConfiguredClockSpeed),
    manufacturer: str(m.Manufacturer),
    partNumber: str(m.PartNumber),
    slot: str(m.DeviceLocator) || str(m.BankLabel),
  }));
  const totalFromModules = modules.reduce((s, m) => s + m.capacityGB, 0);
  const totalGB = totalFromModules || Math.round(((num(raw?.cs?.TotalPhysicalMemory) ?? 0) / 1073741824) * 10) / 10;
  const channelsGuess =
    modules.length === 0 ? 'Unknown' : modules.length === 1 ? 'Single channel (1 module)' : modules.length % 2 === 0 ? `Likely dual channel (${modules.length} modules)` : `${modules.length} modules (check channel population)`;

  const sysDisk = num(raw?.sysDisk);
  const disks: DiskInfo[] = arr(raw?.disks).map((d: Record<string, unknown>) => ({
    model: str(d.FriendlyName),
    mediaType: MEDIA[str(d.MediaType)] ?? 'Unspecified',
    busType: BUS[str(d.BusType)] ?? str(d.BusType),
    sizeGB: Math.round((num(d.Size) ?? 0) / 1e9),
    isSystem: sysDisk !== null && str(d.DeviceId) === String(sysDisk),
  }));
  for (const d of disks) if (d.mediaType === 'Unspecified' && d.busType === 'NVMe') d.mediaType = 'SSD';

  const network: NetAdapterInfo[] = arr(raw?.nets).map((n: Record<string, unknown>) => ({
    name: str(n.Name),
    description: str(n.InterfaceDescription),
    linkSpeed: str(n.LinkSpeed),
    mac: str(n.MacAddress),
    status: str(n.Status),
    wireless: /wi-?fi|wireless|802\.11|wlan/i.test(`${str(n.InterfaceDescription)} ${str(n.Name)}`) || num(n.NdisPhysicalMedium) === 9,
  }));

  const caption = str(raw?.os?.Caption);
  const build = num(raw?.os?.BuildNumber) ?? 0;

  return {
    cpu: { name: cpuName, vendor: cpuVendor, cores, threads, baseClockMHz: num(raw?.cpu?.MaxClockSpeed), l3KB: num(raw?.cpu?.L3CacheSize), hybrid },
    gpus,
    memory: { totalGB, modules, channelsGuess },
    motherboard: {
      manufacturer: str(raw?.board?.Manufacturer),
      product: str(raw?.board?.Product),
      biosVersion: str(raw?.bios?.SMBIOSBIOSVersion),
      biosDate: wmiDate(str(raw?.bios?.ReleaseDate)),
    },
    disks,
    network,
    os: {
      caption,
      edition: str(raw?.edition),
      version: str(raw?.os?.Version),
      build,
      ubr: num(raw?.ubr),
      displayVersion: str(raw?.displayVersion),
      architecture: str(raw?.os?.OSArchitecture),
      installDate: wmiDate(str(raw?.os?.InstallDate)),
    },
    system: {
      manufacturer: str(raw?.cs?.Manufacturer),
      model: str(raw?.cs?.Model),
      hasBattery: Boolean(raw?.battery),
      isAdmin: Boolean(raw?.admin),
      virtualMachine: Boolean(raw?.cs?.HypervisorPresent) && /virtual|vmware|qemu|kvm|hyper-v/i.test(`${str(raw?.cs?.Model)} ${str(raw?.cs?.Manufacturer)}`),
    },
    detectedAt: new Date().toISOString(),
  };
}

export function profileFromHardware(h: HardwareInfo): SystemProfile {
  const sys = h.disks.find((d) => d.isSystem);
  return {
    os: h.os.build >= 22000 ? 'win11' : h.os.build > 0 ? 'win10' : 'unknown',
    build: h.os.build,
    cpuVendor: h.cpu.vendor,
    gpuVendors: [...new Set(h.gpus.map((g) => g.vendor).filter((v): v is Vendor => v !== 'other'))],
    hasBattery: h.system.hasBattery,
    systemDiskSsd: sys ? sys.mediaType === 'SSD' : null,
    isAdmin: h.system.isAdmin,
  };
}

export interface Recommendation {
  id: string;
  title: string;
  detail: string;
  severity: 'info' | 'suggestion' | 'warning';
  tweakIds?: string[];
}

/** Hardware-aware recommendations — factual observations, no performance promises. */
export function recommendationsFor(h: HardwareInfo): Recommendation[] {
  const out: Recommendation[] = [];
  const single = h.memory.modules.length === 1;
  if (single) out.push({ id: 'ram-single-channel', severity: 'warning', title: 'Single memory module detected', detail: 'Running one DIMM limits the memory controller to one channel. Adding a matched second module typically has a larger effect on CPU-bound frame times than any software tweak.' });
  const xmp = h.memory.modules.find((m) => m.speedMTs && m.configuredSpeedMTs && m.configuredSpeedMTs < m.speedMTs);
  if (xmp) out.push({ id: 'ram-xmp', severity: 'suggestion', title: 'Memory running below its rated speed', detail: `Modules are rated ${xmp.speedMTs} MT/s but configured at ${xmp.configuredSpeedMTs} MT/s. Enabling XMP/EXPO in BIOS applies the rated profile (a firmware setting — SUPRABBYS cannot change it).` });
  if (h.system.hasBattery) out.push({ id: 'laptop', severity: 'info', title: 'Laptop detected', detail: 'Tweaks that disable power saving are marked "Laptop caution": they raise heat and reduce battery life. Prefer applying them only on AC power.' });
  const sys = h.disks.find((d) => d.isSystem);
  if (sys?.mediaType === 'HDD') out.push({ id: 'hdd-system', severity: 'warning', title: 'Windows is on a hard disk', detail: 'An SSD will improve load times and stutter far more than any setting. Keep SysMain (Superfetch) enabled on HDD systems.' });
  const nv = h.gpus.find((g) => g.vendor === 'nvidia');
  if (nv) out.push({ id: 'gpu-nvidia', severity: 'info', title: `NVIDIA GPU: ${nv.name}`, detail: `Driver ${nv.vendorDriverVersion ?? nv.driverVersion}. NVIDIA-specific tweaks are unlocked in the GPU section.` });
  const amd = h.gpus.find((g) => g.vendor === 'amd');
  if (amd) out.push({ id: 'gpu-amd', severity: 'info', title: `AMD GPU: ${amd.name}`, detail: 'AMD-specific tweaks (ULPS, services) are unlocked in the GPU section.' });
  if (h.cpu.hybrid) out.push({ id: 'cpu-hybrid', severity: 'info', title: 'Hybrid CPU (P-cores + E-cores)', detail: 'Thread Director relies on Windows 11 scheduling and Power Throttling hints. Keep Windows 11 up to date; disabling power throttling keeps background helpers off E-cores.' });
  if (h.network.some((n) => n.wireless && n.status === 'Up') && !h.network.some((n) => !n.wireless && n.status === 'Up'))
    out.push({ id: 'wifi', severity: 'suggestion', title: 'Connected over Wi-Fi', detail: 'Wireless links add jitter and retransmissions. A wired connection is the most effective latency improvement for online games.' });
  if (!h.system.isAdmin) out.push({ id: 'not-admin', severity: 'warning', title: 'Not running as administrator', detail: 'Most system tweaks (HKLM, services, BCD, power) need elevation. Restart SUPRABBYS as administrator to apply them.' });
  return out;
}
