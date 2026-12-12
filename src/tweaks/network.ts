import { defineTweaks, dword, ps, MMCSS, POLICIES, TCPIP_PARAMS } from './define';
import type { PowerShellAction } from '../engine/types';

/** PowerShell scripts are written with String.raw so registry backslashes survive untouched. */
const R = String.raw;

const TCPIP6_PARAMS = 'HKLM\\SYSTEM\\CurrentControlSet\\Services\\Tcpip6\\Parameters';
const DNS_CLIENT_POLICY = 'HKLM\\SOFTWARE\\Policies\\Microsoft\\Windows NT\\DNSClient';
const DELIVERY_OPT_POLICY = `${POLICIES}\\DeliveryOptimization`;

// ───────────────────────────── PowerShell builders ─────────────────────────────

/**
 * Generic "set the same value on every item" action (adapters, adapter properties, ...).
 *
 * detect prints `all=<value>` when every supporting item agrees, `mixed:<key>=<value>;...` (sorted) otherwise,
 * or `unsupported` when no item exposes the setting. revert parses that string from `$Previous`; when no snapshot
 * exists it runs `reset` (driver / Windows default).
 *
 * Script contracts: `items` yields objects (sorted), `key` / `read` are expressions over `$i` (`read` yields
 * `$null` to skip an item that lacks the setting), `write` / `reset` are statements using `$i` and `$v`.
 */
interface ItemSpec {
  label: string;
  items: string;
  key: string;
  read: string;
  write: string;
  reset: string;
  target: string;
}

const perItem = (s: ItemSpec): PowerShellAction =>
  ps({
    label: s.label,
    detect:
      R`$r=@(); foreach($i in @(${s.items})){ $x=$(${s.read}); if($null -ne $x -and "$x" -ne ''){ $r+=((${s.key})+'='+$x) } }; ` +
      R`if($r.Count -eq 0){'unsupported'} else { $u=@($r | ForEach-Object { $_.Substring($_.LastIndexOf('=')+1) } | Sort-Object -Unique); ` +
      R`if($u.Count -eq 1){'all='+$u[0]} else {'mixed:'+($r -join ';')} }`,
    apply: R`$v='${s.target}'; foreach($i in @(${s.items})){ $x=$(${s.read}); if($null -ne $x -and "$x" -ne '' -and "$x" -ne $v){ ${s.write} } }`,
    revert:
      R`$P=[string]$Previous; if($P -ne 'unsupported'){ $m=@{}; if($P -like 'mixed:*'){ foreach($e in ($P.Substring(6) -split ';')){ $k=$e.LastIndexOf('='); if($k -gt 0){ $m[$e.Substring(0,$k)]=$e.Substring($k+1) } } }; ` +
      R`foreach($i in @(${s.items})){ $x=$(${s.read}); if($null -eq $x -or "$x" -eq ''){ continue }; ` +
      R`if($P -like 'all=*'){ $v=$P.Substring(4) } elseif($P -like 'mixed:*'){ $v=$m[(${s.key})]; if($null -eq $v){ continue } } else { ${s.reset}; continue }; ` +
      R`if("$x" -ne $v){ ${s.write} } } }`,
    expected: `all=${s.target}`,
    unsupportedWhen: 'unsupported',
  });

const PHYSICAL = R`Get-NetAdapter -Physical -ErrorAction SilentlyContinue | Sort-Object Name`;

/** Advanced NIC property identified by exact registry keyword(s) — sets every matching property on every physical adapter. */
const adapterProp = (label: string, keywords: string[], target: string): PowerShellAction =>
  perItem({
    label,
    items:
      R`Get-NetAdapter -Physical -ErrorAction SilentlyContinue | ForEach-Object { Get-NetAdapterAdvancedProperty -Name $_.Name -ErrorAction SilentlyContinue } | ` +
      R`Where-Object { @(${keywords.map((k) => `'${k}'`).join(',')}) -ccontains $_.RegistryKeyword } | Sort-Object Name,RegistryKeyword`,
    key: R`$i.Name+'|'+$i.RegistryKeyword`,
    read: R`$i.RegistryValue -join ','`,
    write: R`$i | Set-NetAdapterAdvancedProperty -RegistryValue $v -ErrorAction Stop`,
    reset: R`$i | Reset-NetAdapterAdvancedProperty -ErrorAction Stop`,
    target,
  });

/** DWORD under a per-interface registry key (`keyExpr` is a PS expression over `$i`, a physical adapter). `absent` = value not present. */
const interfaceDword = (label: string, keyExpr: string, name: string, target: number, resetToAbsent: boolean, resetValue = 0): PowerShellAction =>
  perItem({
    label,
    items: PHYSICAL,
    key: R`$i.Name`,
    read: R`$k=${keyExpr}; if(Test-Path $k){ $q=(Get-ItemProperty -Path $k -Name '${name}' -ErrorAction SilentlyContinue).'${name}'; if($null -eq $q){'absent'} else {"$q"} }`,
    write: R`if($v -eq 'absent'){ Remove-ItemProperty -Path $k -Name '${name}' -ErrorAction SilentlyContinue } else { New-ItemProperty -Path $k -Name '${name}' -PropertyType DWord -Value ([int]$v) -Force | Out-Null }`,
    reset: resetToAbsent
      ? R`Remove-ItemProperty -Path $k -Name '${name}' -ErrorAction SilentlyContinue`
      : R`New-ItemProperty -Path $k -Name '${name}' -PropertyType DWord -Value ${String(resetValue)} -Force | Out-Null`,
    target: String(target),
  });

const TCPIP_IF_KEY = R`'HKLM:\SYSTEM\CurrentControlSet\Services\Tcpip\Parameters\Interfaces\'+$i.InterfaceGuid`;
const NETBT_IF_KEY = R`'HKLM:\SYSTEM\CurrentControlSet\Services\NetBT\Parameters\Interfaces\Tcpip_'+$i.InterfaceGuid`;

/** Static IPv4 DNS servers on every physical adapter (`dhcp` = automatic). */
const dnsServers = (label: string, servers: string[]): PowerShellAction =>
  perItem({
    label,
    items: PHYSICAL,
    key: R`$i.Name`,
    read:
      R`$k=${TCPIP_IF_KEY}; if(Test-Path $k){ $s=[string](Get-ItemProperty -Path $k -Name NameServer -ErrorAction SilentlyContinue).NameServer; ` +
      R`if($s.Trim() -eq ''){'dhcp'} else { (@($s -split '[ ,]') | Where-Object { $_ }) -join ',' } }`,
    write:
      R`if($v -eq 'dhcp'){ Set-DnsClientServerAddress -InterfaceIndex $i.ifIndex -ResetServerAddresses -ErrorAction Stop } ` +
      R`else { Set-DnsClientServerAddress -InterfaceIndex $i.ifIndex -ServerAddresses ($v -split ',') -ErrorAction Stop }; Clear-DnsClientCache`,
    reset: R`Set-DnsClientServerAddress -InterfaceIndex $i.ifIndex -ResetServerAddresses -ErrorAction Stop; Clear-DnsClientCache`,
    target: servers.join(','),
  });

/** Property of the default ("Internet") TCP template. Apply via Set-NetTCPSetting, falling back to netsh. */
const tcpTemplate = (label: string, prop: string, target: string, netsh: (v: string) => string): PowerShellAction =>
  ps({
    label,
    detect: R`try { $t=Get-NetTCPSetting -SettingName Internet -ErrorAction Stop; if($null -eq $t.${prop}){'unsupported'} else {"$($t.${prop})"} } catch { 'unsupported' }`,
    apply: R`$v='${target}'; try { Set-NetTCPSetting -SettingName Internet -${prop} $v -ErrorAction Stop } catch { ${netsh('$v')} | Out-Null }`,
    revert: R`$v=[string]$Previous; if($v -and $v -ne 'unsupported'){ try { Set-NetTCPSetting -SettingName Internet -${prop} $v -ErrorAction Stop } catch { ${netsh('$v')} | Out-Null } }`,
    expected: target,
    unsupportedWhen: 'unsupported',
  });

/** Global NDIS offload setting (Get/Set-NetOffloadGlobalSetting). */
const offloadGlobal = (label: string, prop: string, target: string): PowerShellAction =>
  ps({
    label,
    detect: R`try { "$((Get-NetOffloadGlobalSetting -ErrorAction Stop).${prop})" } catch { 'unsupported' }`,
    apply: R`Set-NetOffloadGlobalSetting -${prop} ${target} -ErrorAction Stop`,
    revert: R`if($Previous -in @('Enabled','Disabled')){ Set-NetOffloadGlobalSetting -${prop} $Previous -ErrorAction Stop }`,
    expected: target,
    unsupportedWhen: 'unsupported',
  });

const ADAPTER_RESET_WARNING = 'Changing a NIC advanced property makes Windows restart the adapter: expect a few seconds without connectivity. Do not apply mid-match.';

export default defineTweaks([
  // ───────────────────────────── TCP stack ─────────────────────────────
  {
    id: 'network.tcp-autotuning-normal',
    name: 'TCP receive window auto-tuning: Normal',
    description: 'Ensures the TCP receive window can grow dynamically instead of being capped by a "disabled" or "restricted" level.',
    technical:
      'Receive Window Auto-Tuning scales the advertised TCP receive window (RFC 7323 window scaling) to the measured bandwidth-delay product. ' +
      'Normal is the Windows default; "disabled" pins the window to 64 KB, which caps a single TCP stream at roughly 64 KB per RTT (about 5 Mbit/s ' +
      'at 100 ms) and slows game/patch downloads without improving latency. Many "gaming" guides disable it based on Vista-era router bugs that ' +
      'no longer apply. This tweak restores Normal on the Internet template; a Group Policy level, if configured, still overrides it.',
    category: 'network',
    subcategory: 'TCP stack',
    impact: 'Medium',
    risk: 'Low',
    restart: 'None',
    compatibility: {},
    tags: ['Recommended'],
    actions: [tcpTemplate('TCP auto-tuning level (Internet template)', 'AutoTuningLevelLocal', 'Normal', (v) => `netsh int tcp set global autotuninglevel=$(${v}.ToLower())`)],
    references: ['https://learn.microsoft.com/en-us/troubleshoot/windows-client/networking/tcp-ip-performance-known-issues'],
  },
  {
    id: 'network.tcp-ecn-enable',
    name: 'Enable ECN (Explicit Congestion Notification)',
    description: 'Lets TCP connections negotiate ECN so routers can signal congestion by marking packets instead of dropping them.',
    technical:
      'With ECN (RFC 3168) a congested router that runs active queue management sets the CE bit instead of discarding a segment, so the sender ' +
      'slows down without waiting for a retransmission. It only helps when the path actually supports it (e.g. ISP/home routers with FQ-CoDel or ' +
      'L4S-style AQM); otherwise it is a no-op. Windows client default is Disabled; rare middleboxes mishandle ECN-marked SYNs, which Windows ' +
      'falls back from. Affects TCP only — most game traffic is UDP.',
    category: 'network',
    subcategory: 'TCP stack',
    impact: 'Experimental',
    risk: 'Low',
    restart: 'None',
    compatibility: {},
    tags: ['Experimental', 'Advanced'],
    actions: [tcpTemplate('ECN capability (Internet template)', 'EcnCapability', 'Enabled', (v) => `netsh int tcp set global ecncapability=$(${v}.ToLower())`)],
    references: ['https://learn.microsoft.com/en-us/powershell/module/nettcpip/set-nettcpsetting'],
  },
  {
    id: 'network.tcp-timestamps-disable',
    name: 'Disable TCP timestamps',
    description: 'Stops Windows from negotiating RFC 7323 timestamps, saving 12 bytes of header per TCP segment.',
    technical:
      'TCP timestamps add a 12-byte option to every segment and are used for RTT measurement (RTTM) and protection against wrapped sequence ' +
      'numbers (PAWS). Windows 11 defaults to "Allowed" (accept if the peer initiates), Windows 10 to "Disabled". Turning them off saves a ' +
      'trivial amount of bandwidth and slightly reduces RTT-estimation accuracy on lossy links; there is no measurable effect on UDP game ' +
      'traffic. Included for completeness, not as a performance tweak.',
    category: 'network',
    subcategory: 'TCP stack',
    impact: 'Experimental',
    risk: 'Low',
    restart: 'None',
    compatibility: {},
    tags: ['Experimental', 'Advanced'],
    actions: [tcpTemplate('TCP timestamps (Internet template)', 'Timestamps', 'Disabled', (v) => `netsh int tcp set global timestamps=$(${v}.ToLower())`)],
  },
  {
    id: 'network.congestion-provider-bbr2',
    name: 'TCP congestion control: BBRv2',
    description: 'Switches the Internet TCP template from CUBIC to Microsoft\'s BBRv2 implementation.',
    technical:
      'Windows 11 22H2+ ships a BBRv2 congestion controller selectable with "netsh int tcp set supplemental template=Internet ' +
      'congestionprovider=bbr2". BBR paces sends based on estimated bottleneck bandwidth and min-RTT instead of reacting to loss, which can ' +
      'reduce queueing (bufferbloat) during large TCP uploads/downloads. CUBIC remains the Microsoft default, and the BBR2 implementation has ' +
      'had reported problems (e.g. stalled loopback/localhost connections on some 24H2 builds). TCP only — UDP game traffic is unaffected.',
    category: 'network',
    subcategory: 'TCP stack',
    impact: 'Experimental',
    risk: 'Moderate',
    restart: 'None',
    compatibility: { os: ['win11'], minBuild: 22621, note: 'Windows 11 22H2+' },
    tags: ['Experimental', 'Advanced'],
    actions: [
      ps({
        label: 'Congestion provider (Internet template)',
        detect: R`try { $t=Get-NetTCPSetting -SettingName Internet -ErrorAction Stop; "$($t.CongestionProvider)".ToUpper() } catch { 'unsupported' }`,
        apply: R`netsh int tcp set supplemental template=Internet congestionprovider=bbr2 | Out-Null; if($LASTEXITCODE -ne 0){ throw 'netsh failed to set bbr2' }`,
        revert: R`$v=([string]$Previous).ToLower(); if(-not $v -or $v -eq 'unsupported'){ $v='cubic' }; netsh int tcp set supplemental template=Internet congestionprovider=$v | Out-Null`,
        expected: 'BBR2',
        unsupportedWhen: 'unsupported',
      }),
    ],
    warning: 'Some Windows 11 builds have had issues with BBR2 (localhost/loopback connections stalling, some VPNs). Revert if any app misbehaves.',
    references: ['https://learn.microsoft.com/en-us/windows-server/administration/windows-commands/netsh-interface'],
  },
  {
    id: 'network.tcp-ack-frequency',
    name: 'Disable TCP delayed ACK (TcpAckFrequency = 1)',
    description: 'Makes Windows acknowledge every incoming TCP segment immediately on physical adapters.',
    technical:
      'By default Windows delays ACKs (every 2nd segment or after a 40-200 ms timer). TcpAckFrequency=1 under ' +
      'Tcpip\\Parameters\\Interfaces\\{guid} (documented by Microsoft) sends an ACK per segment, which removes the delayed-ACK/Nagle interaction ' +
      'that can add tens of milliseconds to small request/response TCP traffic. It only matters for TCP apps that do not already set TCP_NODELAY; ' +
      'nearly all real-time game traffic is UDP and unaffected. TCPNoDelay is deliberately not set: it is not a documented Tcpip interface value. ' +
      'Costs slightly more upstream ACK packets.',
    category: 'network',
    subcategory: 'TCP stack',
    impact: 'Low',
    risk: 'Low',
    restart: 'Recommended',
    compatibility: {},
    tags: ['Latency', 'Advanced'],
    actions: [interfaceDword('TcpAckFrequency on physical adapter interfaces', TCPIP_IF_KEY, 'TcpAckFrequency', 1, true)],
    references: ['https://learn.microsoft.com/en-us/troubleshoot/windows-server/networking/registry-entry-control-tcp-acknowledgment-behavior'],
  },
  {
    id: 'network.tcp-timed-wait-delay',
    name: 'Shorter TIME_WAIT (TcpTimedWaitDelay = 30 s)',
    description: 'Releases closed TCP connections\' ports after 30 seconds instead of 120.',
    technical:
      'After an active close, a socket stays in TIME_WAIT for 2×MSL; TcpTimedWaitDelay (30-300 s, default 120) sets that interval and is still ' +
      'honored on current Windows. Shortening it only matters for hosts that open thousands of short-lived outbound connections and risk ' +
      'ephemeral-port exhaustion (servers, scrapers, some launchers/downloaders). For gaming it has no effect on latency. The related MaxUserPort ' +
      'value is obsolete since Vista (the dynamic port range is configured with netsh) and is not touched.',
    category: 'network',
    subcategory: 'TCP stack',
    impact: 'Low',
    risk: 'Low',
    restart: 'Required',
    compatibility: {},
    tags: ['Advanced', 'Requires restart'],
    actions: [dword(TCPIP_PARAMS, 'TcpTimedWaitDelay', 30, null)],
    references: ['https://learn.microsoft.com/en-us/biztalk/technical-guides/settings-that-can-be-modified-to-improve-network-performance'],
  },

  // ───────────────────────────── Offloads (global) ─────────────────────────────
  {
    id: 'network.rss-enable',
    name: 'Ensure Receive Side Scaling is enabled',
    description: 'Spreads network receive processing across multiple CPU cores instead of one.',
    technical:
      'RSS lets a capable NIC hash incoming flows to multiple receive queues, each serviced by a different core\'s DPC. With RSS off, all ' +
      'receive interrupts/DPCs land on one core, which can raise DPC latency on that core under heavy traffic (downloads while gaming). It is ' +
      'enabled by default; this tweak restores it if a previous "optimizer" disabled it. Adapter-level *RSS must also be on for an effect.',
    category: 'network',
    subcategory: 'Offloads',
    impact: 'Low',
    risk: 'Low',
    restart: 'None',
    compatibility: {},
    tags: ['Recommended', 'Latency'],
    actions: [offloadGlobal('Global Receive Side Scaling', 'ReceiveSideScaling', 'Enabled')],
    references: ['https://learn.microsoft.com/en-us/windows-hardware/drivers/network/introduction-to-receive-side-scaling'],
  },
  {
    id: 'network.rsc-disable',
    name: 'Disable Receive Segment Coalescing (RSC)',
    description: 'Stops the NIC/stack from merging consecutive TCP segments, trading some throughput efficiency for less batching.',
    technical:
      'RSC coalesces multiple received TCP segments of the same flow into one large packet before indicating it to the stack, reducing CPU per ' +
      'byte. Coalescing holds segments briefly, so it adds small delivery jitter for TCP; UDP is not coalesced by RSC. Enabled by default. ' +
      'Disabling it globally (Set-NetOffloadGlobalSetting) raises CPU use during large TCP downloads; the latency effect for games is minor ' +
      'because most game traffic is UDP.',
    category: 'network',
    subcategory: 'Offloads',
    impact: 'Low',
    risk: 'Low',
    restart: 'None',
    compatibility: {},
    tags: ['Latency', 'Advanced'],
    actions: [offloadGlobal('Global Receive Segment Coalescing', 'ReceiveSegmentCoalescing', 'Disabled')],
    references: ['https://learn.microsoft.com/en-us/windows-hardware/drivers/network/overview-of-receive-segment-coalescing'],
  },
  {
    id: 'network.packet-coalescing-filter-disable',
    name: 'Disable NDIS packet coalescing filter',
    description: 'Stops the NIC from batching non-unicast (broadcast/multicast) receives to save power.',
    technical:
      'NDIS packet coalescing (Windows 8+) lets the NIC buffer matching broadcast/multicast packets (ARP, mDNS, SSDP) and deliver them in ' +
      'batches so the CPU can stay idle longer — a power feature aimed at mobile/Connected Standby devices. It never applies to unicast game ' +
      'traffic, so the gain is limited to timelier delivery of discovery/LAN-broadcast packets. Enabled by default; costs a little idle power.',
    category: 'network',
    subcategory: 'Offloads',
    impact: 'Low',
    risk: 'Low',
    restart: 'None',
    compatibility: {},
    tags: ['Advanced', 'Laptop caution'],
    actions: [offloadGlobal('Global packet coalescing filter', 'PacketCoalescingFilter', 'Disabled')],
    references: ['https://learn.microsoft.com/en-us/windows-hardware/drivers/network/overview-of-ndis-packet-coalescing'],
  },

  // ───────────────────────────── Adapter (per-NIC) ─────────────────────────────
  {
    id: 'network.adapter-eee-disable',
    name: 'Disable Energy Efficient Ethernet (802.3az)',
    description: 'Prevents the Ethernet link from entering Low Power Idle between bursts of traffic.',
    technical:
      'EEE (IEEE 802.3az) lets both link partners enter Low Power Idle when the wire is quiet; waking costs a few to tens of microseconds per ' +
      'transition and some PHY/switch combinations show link drops or latency spikes with it on. Sets the standardized *EEE keyword (and the ' +
      'legacy Realtek "EEE" keyword) to 0 on every physical adapter that exposes it; adapters without it are skipped. Costs well under a watt.',
    category: 'network',
    subcategory: 'Adapter',
    impact: 'Low',
    risk: 'Low',
    restart: 'None',
    compatibility: { note: 'Wired adapters whose driver exposes EEE' },
    tags: ['Recommended', 'Latency', 'Hardware-specific'],
    actions: [adapterProp('Energy Efficient Ethernet (*EEE / EEE)', ['*EEE', 'EEE'], '0')],
    warning: ADAPTER_RESET_WARNING,
  },
  {
    id: 'network.adapter-green-ethernet-disable',
    name: 'Disable Realtek Green Ethernet / Power Saving Mode',
    description: 'Turns off Realtek-specific power-saving features that reduce PHY power on idle or short cables.',
    technical:
      'Realtek drivers expose vendor keywords beyond the standard set: EnableGreenEthernet (reduces transmit power based on cable length / link ' +
      'idle) and PowerSavingMode (lets the controller enter low-power states when idle). Both can cause link renegotiation or wake latency on ' +
      'some switches. Values are set to 0 on adapters that expose these exact keywords; Intel/Killer/Wi-Fi adapters are skipped. Microsoft does ' +
      'not document these keywords — they come from Realtek INF files.',
    category: 'network',
    subcategory: 'Adapter',
    impact: 'Low',
    risk: 'Low',
    restart: 'None',
    compatibility: { note: 'Realtek Ethernet drivers only' },
    tags: ['Latency', 'Hardware-specific'],
    actions: [adapterProp('Realtek EnableGreenEthernet / PowerSavingMode', ['EnableGreenEthernet', 'PowerSavingMode'], '0')],
    warning: ADAPTER_RESET_WARNING,
  },
  {
    id: 'network.adapter-power-management-off',
    name: 'Disallow Windows turning off network adapters',
    description: 'Clears "Allow the computer to turn off this device to save power" on physical network adapters.',
    technical:
      'When allowed, Windows may put an idle NIC into D3 (selective suspend / runtime power management), which can cause a short stall or ' +
      'reconnect when traffic resumes, and is a common cause of Wi-Fi dropping after idle. Set-NetAdapterPowerManagement ' +
      '-AllowComputerToTurnOffDevice Disabled is applied per physical adapter; adapters reporting "Unsupported" are skipped. Increases idle ' +
      'power slightly, more noticeable on laptops.',
    category: 'network',
    subcategory: 'Adapter',
    impact: 'Low',
    risk: 'Low',
    restart: 'None',
    compatibility: {},
    tags: ['Recommended', 'Latency', 'Laptop caution'],
    actions: [
      perItem({
        label: 'AllowComputerToTurnOffDevice on physical adapters',
        items: PHYSICAL,
        key: R`$i.Name`,
        read: R`$p=Get-NetAdapterPowerManagement -Name $i.Name -ErrorAction SilentlyContinue; if($p -and @('Enabled','Disabled') -contains "$($p.AllowComputerToTurnOffDevice)"){ "$($p.AllowComputerToTurnOffDevice)" }`,
        write: R`Set-NetAdapterPowerManagement -Name $i.Name -AllowComputerToTurnOffDevice $v -ErrorAction Stop`,
        reset: R`Set-NetAdapterPowerManagement -Name $i.Name -AllowComputerToTurnOffDevice Enabled -ErrorAction Stop`,
        target: 'Disabled',
      }),
    ],
    warning: 'Windows briefly restarts each adapter to apply the change (a few seconds without connectivity).',
    references: ['https://learn.microsoft.com/en-us/powershell/module/netadapter/set-netadapterpowermanagement'],
  },
  {
    id: 'network.adapter-interrupt-moderation-off',
    name: 'Disable NIC interrupt moderation',
    description: 'Makes the network adapter raise an interrupt for each received packet instead of batching them.',
    technical:
      'Interrupt moderation (*InterruptModeration) delays receive interrupts so several packets are handled per interrupt/DPC, cutting CPU load ' +
      'at high packet rates. The cost is added per-packet delay (typically tens to a few hundred microseconds, driver-dependent). Disabling it ' +
      'gives the lowest NIC-side latency but raises interrupt/DPC load considerably during downloads or streaming, which can itself hurt frame ' +
      'pacing on weak CPUs. Measure with a latency tool before keeping it.',
    category: 'network',
    subcategory: 'Adapter',
    impact: 'Low',
    risk: 'Low',
    restart: 'None',
    compatibility: {},
    tags: ['Latency', 'Advanced', 'Hardware-specific'],
    actions: [adapterProp('Interrupt Moderation (*InterruptModeration)', ['*InterruptModeration'], '0')],
    warning: ADAPTER_RESET_WARNING + ' Increases CPU/DPC load at high packet rates.',
    references: ['https://learn.microsoft.com/en-us/windows-hardware/drivers/network/standardized-inf-keywords-for-interrupt-moderation'],
  },
  {
    id: 'network.adapter-flow-control-off',
    name: 'Disable Ethernet flow control (802.3x pause frames)',
    description: 'Stops the adapter from sending or honoring Ethernet PAUSE frames.',
    technical:
      'With *FlowControl enabled, a congested link partner can send PAUSE frames that halt all transmission on the port for a period, which ' +
      'stalls every flow (head-of-line blocking) instead of letting TCP/application congestion control react. On typical home networks pause ' +
      'frames are rare, so the practical effect is usually nil; it matters on overloaded switches or when a NIC buffer fills. Sets the standard ' +
      'keyword to 0 (Disabled) on adapters that expose it.',
    category: 'network',
    subcategory: 'Adapter',
    impact: 'Experimental',
    risk: 'Low',
    restart: 'None',
    compatibility: {},
    tags: ['Experimental', 'Advanced', 'Hardware-specific'],
    actions: [adapterProp('Flow Control (*FlowControl)', ['*FlowControl'], '0')],
    warning: ADAPTER_RESET_WARNING,
  },
  {
    id: 'network.adapter-lso-off',
    name: 'Disable Large Send Offload (LSO v1/v2)',
    description: 'Makes the TCP stack segment outgoing data itself instead of handing large buffers to the NIC.',
    technical:
      'LSO lets the stack pass up to 64 KB (v1) or larger (v2) TCP buffers to the NIC, which cuts them into MSS-sized frames in hardware. This ' +
      'saves CPU but emits line-rate bursts, and some drivers (historically certain Realtek/Intel versions) had LSO bugs causing stalls or ' +
      'retransmits. Disabling it raises CPU use during large TCP uploads and has no effect on UDP game packets. Sets *LsoV1IPv4, *LsoV2IPv4 ' +
      'and *LsoV2IPv6 to 0 where exposed.',
    category: 'network',
    subcategory: 'Adapter',
    impact: 'Experimental',
    risk: 'Low',
    restart: 'None',
    compatibility: {},
    tags: ['Experimental', 'Advanced', 'Hardware-specific'],
    actions: [adapterProp('Large Send Offload (*LsoV1IPv4 / *LsoV2IPv4 / *LsoV2IPv6)', ['*LsoV1IPv4', '*LsoV2IPv4', '*LsoV2IPv6'], '0')],
    warning: ADAPTER_RESET_WARNING,
    references: ['https://learn.microsoft.com/en-us/windows-hardware/drivers/network/using-registry-values-to-enable-and-disable-task-offloading'],
  },

  // ───────────────────────────── QoS / scheduling ─────────────────────────────
  {
    id: 'network.disable-network-throttling',
    name: 'Disable MMCSS network throttling',
    description: 'Removes the limit MMCSS places on non-multimedia network receive processing while audio/video is playing.',
    technical:
      'Since Vista, when a multimedia (MMCSS) task is active, NDIS limits non-multimedia receive processing to NetworkThrottlingIndex packets ' +
      'per millisecond (default 10) to protect audio playback from DPC load. 0xFFFFFFFF disables the throttle. It only engages while an MMCSS ' +
      'client (audio playback, many games) is running and only matters at high receive rates (roughly >100 Mbit/s of small packets), so for ' +
      'typical game traffic the effect is small; it can help large downloads while audio plays.',
    category: 'network',
    subcategory: 'QoS',
    impact: 'Low',
    risk: 'Low',
    restart: 'Recommended',
    compatibility: {},
    tags: ['Gaming', 'Latency'],
    actions: [dword(MMCSS, 'NetworkThrottlingIndex', 0xffffffff, 10)],
    references: ['https://learn.microsoft.com/en-us/windows/win32/procthread/multimedia-class-scheduler-service'],
  },
  {
    id: 'network.delivery-optimization-http-only',
    name: 'Delivery Optimization: no peer-to-peer (HTTP only)',
    description: 'Stops Windows Update / Store from uploading to or downloading from other PCs.',
    technical:
      'Delivery Optimization (DoSvc) can share update content with LAN and Internet peers, which consumes upload bandwidth in the background — ' +
      'upload saturation is a classic cause of latency spikes on asymmetric home connections. The DODownloadMode policy set to 0 (HTTP only) ' +
      'keeps downloads from Microsoft\'s CDN and disables peering. Default (no policy) is LAN peering on client SKUs. Mode 100 (Bypass) is ' +
      'deprecated and not used here.',
    category: 'network',
    subcategory: 'Background traffic',
    impact: 'Medium',
    risk: 'Low',
    restart: 'None',
    compatibility: {},
    tags: ['Recommended', 'Gaming', 'Privacy'],
    actions: [dword(DELIVERY_OPT_POLICY, 'DODownloadMode', 0, null)],
    references: ['https://learn.microsoft.com/en-us/windows/deployment/do/waas-delivery-optimization-reference'],
  },
  {
    id: 'network.delivery-optimization-background-limit',
    name: 'Limit background update downloads to 10% of bandwidth',
    description: 'Caps Delivery Optimization background downloads (Windows Update, Store) to 10% of measured available bandwidth.',
    technical:
      'DOPercentageMaxBackgroundBandwidth (Windows 10 2004+) limits background download throughput as a percentage of available bandwidth; the ' +
      'default 0 means "dynamically adjust", which can still fill the downlink during a large feature update. Limiting it keeps bufferbloat ' +
      'from background updates out of game sessions, at the cost of slower background updates. Foreground (user-initiated) downloads are not ' +
      'limited by this value.',
    category: 'network',
    subcategory: 'Background traffic',
    impact: 'Low',
    risk: 'Low',
    restart: 'None',
    compatibility: { minBuild: 19041 },
    tags: ['Gaming'],
    actions: [dword(DELIVERY_OPT_POLICY, 'DOPercentageMaxBackgroundBandwidth', 10, null)],
    references: ['https://learn.microsoft.com/en-us/windows/deployment/do/waas-delivery-optimization-reference'],
  },

  // ───────────────────────────── DNS / name resolution ─────────────────────────────
  {
    id: 'network.dns-cloudflare',
    name: 'DNS: Cloudflare (1.1.1.1 / 1.0.0.1)',
    description: 'Sets static IPv4 DNS servers to Cloudflare on every physical adapter.',
    technical:
      'Replaces the ISP/DHCP-provided resolver with Cloudflare\'s anycast resolver via Set-DnsClientServerAddress. Faster DNS only shortens ' +
      'name lookups (server browser, matchmaking, launcher logins); it does not change in-game ping. IPv4 only: IPv6 resolvers learned via ' +
      'DHCPv6/RA remain in use. Revert restores the previous static list or DHCP per adapter (resetting DHCP also clears any static IPv6 DNS).',
    category: 'network',
    subcategory: 'DNS',
    impact: 'Low',
    risk: 'Low',
    restart: 'None',
    compatibility: {},
    tags: ['Potentially conflicting'],
    actions: [dnsServers('IPv4 DNS servers on physical adapters', ['1.1.1.1', '1.0.0.1'])],
    conflicts: ['network.dns-google', 'network.dns-quad9'],
    warning: 'Overrides any DNS your network requires (corporate DNS, Pi-hole, parental filtering).',
    references: ['https://developers.cloudflare.com/1.1.1.1/setup/windows/'],
  },
  {
    id: 'network.dns-google',
    name: 'DNS: Google Public DNS (8.8.8.8 / 8.8.4.4)',
    description: 'Sets static IPv4 DNS servers to Google Public DNS on every physical adapter.',
    technical:
      'Replaces the ISP/DHCP-provided resolver with Google Public DNS via Set-DnsClientServerAddress. Google supports EDNS Client Subnet, which ' +
      'can give better CDN locality than resolvers that strip it. Only lookup time changes, not in-game ping. IPv4 only; revert restores the ' +
      'previous static list or DHCP per adapter.',
    category: 'network',
    subcategory: 'DNS',
    impact: 'Low',
    risk: 'Low',
    restart: 'None',
    compatibility: {},
    tags: ['Potentially conflicting'],
    actions: [dnsServers('IPv4 DNS servers on physical adapters', ['8.8.8.8', '8.8.4.4'])],
    conflicts: ['network.dns-cloudflare', 'network.dns-quad9'],
    warning: 'Overrides any DNS your network requires (corporate DNS, Pi-hole, parental filtering).',
    references: ['https://developers.google.com/speed/public-dns/docs/using'],
  },
  {
    id: 'network.dns-quad9',
    name: 'DNS: Quad9 (9.9.9.9 / 149.112.112.112)',
    description: 'Sets static IPv4 DNS servers to Quad9 (malware-blocking resolver) on every physical adapter.',
    technical:
      'Replaces the ISP/DHCP-provided resolver with Quad9 via Set-DnsClientServerAddress. Quad9 blocks domains on threat-intelligence lists ' +
      'and does not send EDNS Client Subnet on these addresses, which can occasionally pick a less local CDN node. Only lookup time changes. IPv4 ' +
      'only; revert restores the previous static list or DHCP per adapter.',
    category: 'network',
    subcategory: 'DNS',
    impact: 'Low',
    risk: 'Low',
    restart: 'None',
    compatibility: {},
    tags: ['Potentially conflicting', 'Privacy'],
    actions: [dnsServers('IPv4 DNS servers on physical adapters', ['9.9.9.9', '149.112.112.112'])],
    conflicts: ['network.dns-cloudflare', 'network.dns-google'],
    warning: 'Overrides any DNS your network requires (corporate DNS, Pi-hole, parental filtering).',
    references: ['https://www.quad9.net/support/set-up-guides/windows/'],
  },
  {
    id: 'network.dns-over-https-allow',
    name: 'Allow DNS over HTTPS (automatic upgrade)',
    description: 'Lets Windows encrypt DNS queries with DoH when the configured server is a known DoH provider.',
    technical:
      'The "Configure DNS over HTTPS (DoH) name resolution" policy (DoHPolicy) on Windows 11: 2 = Allow DoH, 3 = Require DoH, 0/absent = not ' +
      'configured. With Allow, the DNS client upgrades to DoH for servers in its built-in list (Get-DnsClientDohServerAddress: Cloudflare, ' +
      'Google, Quad9) and falls back to plain DNS otherwise. Pair with one of the DNS server tweaks. Privacy feature; adds TLS overhead to the ' +
      'first query of a connection, negligible for gaming.',
    category: 'network',
    subcategory: 'DNS',
    impact: 'Low',
    risk: 'Low',
    restart: 'Recommended',
    compatibility: { os: ['win11'], minBuild: 22000 },
    tags: ['Privacy'],
    actions: [dword(DNS_CLIENT_POLICY, 'DoHPolicy', 2, null)],
    references: ['https://learn.microsoft.com/en-us/windows-server/networking/dns/doh-client-support'],
  },
  {
    id: 'network.llmnr-disable',
    name: 'Disable LLMNR (multicast name resolution)',
    description: 'Stops Windows from broadcasting failed DNS lookups to the local network via LLMNR.',
    technical:
      'Link-Local Multicast Name Resolution answers single-label names on the LAN when DNS fails. It adds multicast chatter and a delay on ' +
      'failed lookups, and is a well-known credential-relay attack vector (LLMNR poisoning). The "Turn off multicast name resolution" policy ' +
      '(EnableMulticast = 0) disables it. LAN devices then need DNS or mDNS names; old LAN games that browse peers by NetBIOS/LLMNR name may ' +
      'not find hosts.',
    category: 'network',
    subcategory: 'DNS',
    impact: 'Low',
    risk: 'Low',
    restart: 'None',
    compatibility: {},
    tags: ['Privacy'],
    actions: [dword(DNS_CLIENT_POLICY, 'EnableMulticast', 0, null)],
    references: ['https://learn.microsoft.com/en-us/windows/client-management/mdm/policy-csp-admx-dnsclient'],
  },
  {
    id: 'network.netbios-disable',
    name: 'Disable NetBIOS over TCP/IP',
    description: 'Turns off legacy NetBIOS name service and datagram traffic on physical adapters.',
    technical:
      'NetbiosOptions under NetBT\\Parameters\\Interfaces\\Tcpip_{guid}: 0 = use DHCP setting (default), 1 = enable, 2 = disable. NetBIOS ' +
      'adds periodic broadcasts (ports 137/138) and is an attack surface; modern SMB uses direct TCP 445 and does not need it. Disabling it ' +
      'breaks browsing very old SMB1 devices and some legacy LAN games that discover hosts by NetBIOS name. Takes full effect after the ' +
      'adapter reconnects or a restart.',
    category: 'network',
    subcategory: 'DNS',
    impact: 'Low',
    risk: 'Low',
    restart: 'Recommended',
    compatibility: {},
    tags: ['Privacy', 'Advanced'],
    actions: [interfaceDword('NetbiosOptions on physical adapter interfaces', NETBT_IF_KEY, 'NetbiosOptions', 2, false, 0)],
  },
  {
    id: 'network.prefer-ipv4',
    name: 'Prefer IPv4 over IPv6 (prefix policy)',
    description: 'Keeps IPv6 enabled but makes Windows choose IPv4 when a host has both address families.',
    technical:
      'DisabledComponents = 0x20 under Tcpip6\\Parameters changes the prefix-policy table so IPv4 addresses are preferred over IPv6 in ' +
      'destination selection (Microsoft-documented value; fully disabling IPv6 with 0xFF is unsupported and not done). Useful only when the ' +
      'IPv6 path is worse than IPv4 (poor ISP IPv6, tunnels); on good dual-stack connections it changes nothing or makes things slightly ' +
      'worse because IPv6 avoids carrier-grade NAT. Requires a restart.',
    category: 'network',
    subcategory: 'IP',
    impact: 'Experimental',
    risk: 'Low',
    restart: 'Required',
    compatibility: {},
    tags: ['Experimental', 'Advanced', 'Requires restart'],
    actions: [dword(TCPIP6_PARAMS, 'DisabledComponents', 0x20, null)],
    references: ['https://learn.microsoft.com/en-us/troubleshoot/windows-server/networking/configure-ipv6-in-windows'],
  },
]);
