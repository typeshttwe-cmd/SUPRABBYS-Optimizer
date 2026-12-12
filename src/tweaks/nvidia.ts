/**
 * NVIDIA driver settings (the NVIDIA Control Panel "Manage 3D settings" values),
 * written to the driver's settings database through NVAPI DRS — the documented
 * interface NVIDIA publishes in NvApiDriverSettings.h. Each tweak snapshots the
 * previous user value and restores it (or removes the override) on revert.
 *
 * Only settings and values documented in NvApiDriverSettings.h are used. The
 * Electron build cannot read these (they show as unsupported there).
 */
import type { NvidiaDrsAction, TweakDefinition } from '../engine/types';
import { defineTweaks } from './define';

/** Setting ids from NvApiDriverSettings.h (keep in sync with src-tauri/engine/src/nvsettings.rs). */
export const NV = {
  PREFERRED_PSTATE: 0x1057eb71,
  PRERENDERLIMIT: 0x007ba09e,
  SHADER_CACHE: 0x00198fff,
  TEXTURE_QUALITY: 0x00ce2691,
  THREADED_OPTIMIZATION: 0x20c1221e,
  VSYNC_MODE: 0x00a879cf,
} as const;

export const nvDrs = (settingId: number, setting: string, value: number, valueLabel: string, defaultValue: number, app?: string): NvidiaDrsAction => ({
  kind: 'nvidiaDrs',
  settingId,
  setting,
  value,
  valueLabel,
  defaultValue,
  ...(app ? { app } : {}),
});

const REF_NVAPI = 'https://github.com/NVIDIA/nvapi/blob/main/NvApiDriverSettings.h';
const NVIDIA = { gpuVendor: ['nvidia' as const], note: 'NVIDIA driver settings (NVAPI). Rust build; administrator rights required to change.' };

const tweaks: TweakDefinition[] = [
  {
    id: 'gpu.nv-power-prefer-max',
    name: 'NVIDIA: Power management mode — Prefer maximum performance',
    description: 'Keeps the GPU at high clocks while a 3D application runs instead of lowering them between loads.',
    technical:
      'Sets PREFERRED_PSTATE (0x1057EB71) to PREFER_MAX in the global driver profile — the same value as "Power management mode: Prefer maximum ' +
      'performance" in the NVIDIA Control Panel. The driver then avoids dropping to lower performance states while a 3D application is active, ' +
      'which removes clock ramp-up when a scene suddenly becomes heavier. The desktop still idles normally. Costs power and heat while gaming, ' +
      'mostly in light or menu scenes. The documented, supported alternative to forcing P0 through the registry.',
    category: 'gpu',
    subcategory: 'NVIDIA Driver',
    impact: 'Low',
    risk: 'Low',
    restart: 'None',
    compatibility: NVIDIA,
    tags: ['Gaming', 'Hardware-specific', 'Laptop caution'],
    actions: [nvDrs(NV.PREFERRED_PSTATE, 'Power management mode', 1, 'Prefer maximum performance', 5)],
    references: [REF_NVAPI],
  },
  {
    id: 'gpu.nv-low-latency-on',
    name: 'NVIDIA: Low Latency Mode — On',
    description: 'Limits the CPU to queuing one frame ahead of the GPU, which shortens the render queue when the GPU is the bottleneck.',
    technical:
      'Sets PRERENDERLIMIT (0x007BA09E, "Maximum pre-rendered frames") to 1 in the global profile, which is what the Control Panel calls Low Latency ' +
      'Mode "On". With a full GPU (GPU-bound), fewer queued frames means each frame waits less before it is rendered. In CPU-bound games it ' +
      'can lower the frame rate slightly, and games with NVIDIA Reflex override it. The "Ultra" mode relies on a setting NVIDIA does not ' +
      'document and is intentionally not offered. Applies to DirectX 9/11 and OpenGL; DirectX 12 and Vulkan games manage their own queue.',
    category: 'gpu',
    subcategory: 'NVIDIA Driver',
    impact: 'Low',
    risk: 'Low',
    restart: 'None',
    compatibility: NVIDIA,
    tags: ['Gaming', 'Latency', 'Hardware-specific'],
    actions: [nvDrs(NV.PRERENDERLIMIT, 'Low Latency Mode (maximum pre-rendered frames)', 1, 'On (1 queued frame)', 0)],
    references: [REF_NVAPI],
  },
  {
    id: 'gpu.nv-shader-cache-on',
    name: 'NVIDIA: Shader Cache — On',
    description: 'Makes sure compiled shaders are stored on disk so they are not recompiled every time a game starts.',
    technical:
      'Sets PS_SHADERDISKCACHE (0x00198FFF) to ON in the global profile. On is the driver default; this tweak exists to repair systems where ' +
      'the cache was turned off (a common bad "optimization" guide step), which causes shader-compilation stutter and longer load times.',
    category: 'gpu',
    subcategory: 'NVIDIA Driver',
    impact: 'Low',
    risk: 'Low',
    restart: 'None',
    compatibility: NVIDIA,
    tags: ['Recommended', 'Gaming', 'Hardware-specific'],
    actions: [nvDrs(NV.SHADER_CACHE, 'Shader Cache', 1, 'On', 1)],
    references: [REF_NVAPI],
  },
  {
    id: 'gpu.nv-texture-filtering-performance',
    name: 'NVIDIA: Texture filtering quality — Performance',
    description: 'Lets the driver use cheaper texture filtering optimizations.',
    technical:
      'Sets QUALITY_ENHANCEMENTS (0x00CE2691, "Texture filtering - Quality") to PERFORMANCE in the global profile. The driver applies more ' +
      'aggressive anisotropic/trilinear filtering optimizations. On current GPUs the frame-rate difference is usually small and textures ' +
      'can shimmer slightly at oblique angles. "High performance" is not used because its visual cost is larger.',
    category: 'gpu',
    subcategory: 'NVIDIA Driver',
    impact: 'Low',
    risk: 'Low',
    restart: 'None',
    compatibility: NVIDIA,
    tags: ['Gaming', 'Hardware-specific'],
    actions: [nvDrs(NV.TEXTURE_QUALITY, 'Texture filtering - Quality', 10, 'Performance', 0)],
    references: [REF_NVAPI],
  },
  {
    id: 'gpu.nv-threaded-optimization-on',
    name: 'NVIDIA: Threaded optimization — On',
    description: 'Forces the OpenGL driver to use a worker thread (OpenGL games only).',
    technical:
      'Sets OGL_THREAD_CONTROL (0x20C1221E) to ENABLE in the global profile instead of Auto. It only affects OpenGL applications (for example ' +
      'Minecraft Java Edition or older id Tech games); DirectX and Vulkan games ignore it. Auto is already right for most systems: try this ' +
      'only if an OpenGL game is CPU-limited on its render thread.',
    category: 'gpu',
    subcategory: 'NVIDIA Driver',
    impact: 'Experimental',
    risk: 'Low',
    restart: 'None',
    compatibility: NVIDIA,
    tags: ['Advanced', 'Hardware-specific'],
    actions: [nvDrs(NV.THREADED_OPTIMIZATION, 'Threaded optimization', 1, 'On', 0)],
    references: [REF_NVAPI],
  },
  {
    id: 'gpu.nv-vsync-force-off',
    name: 'NVIDIA: Vertical sync — Force off',
    description: 'Disables V-Sync for every game, regardless of the in-game setting.',
    technical:
      'Sets VSYNCMODE (0x00A879CF) to FORCEOFF in the global profile. Removes the wait for the display refresh, which gives the lowest ' +
      'latency at the cost of screen tearing. With a G-SYNC/FreeSync display most players prefer V-Sync on in the driver plus a frame cap ' +
      'below the refresh rate; this tweak is meant for fixed-refresh displays and competitive players who accept tearing.',
    category: 'gpu',
    subcategory: 'NVIDIA Driver',
    impact: 'Low',
    risk: 'Low',
    restart: 'None',
    compatibility: NVIDIA,
    tags: ['Gaming', 'Latency', 'Hardware-specific'],
    actions: [nvDrs(NV.VSYNC_MODE, 'Vertical sync', 0x08416747, 'Force off', 0x60925292)],
    warning: 'Screen tearing becomes visible. With a variable-refresh (G-SYNC / FreeSync) display this disables its tear-free behaviour.',
    references: [REF_NVAPI],
  },
];

export default defineTweaks(tweaks);
