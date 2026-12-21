import { useEffect, useId, useState, type RefObject } from 'react';

/**
 * Edge refraction for one glass panel: an SVG displacement map that bends the
 * backdrop near the border and leaves the middle untouched, so text stays
 * readable. Sized to the panel; skipped for solid surfaces.
 */
export function Lens({ target }: { target: RefObject<HTMLElement | null> }) {
  const id = `lens${useId().replace(/[^a-z0-9]/gi, '')}`;
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);

  useEffect(() => {
    const el = target.current;
    if (!el || typeof ResizeObserver === 'undefined' || document.documentElement.dataset.material === 'solid') return;
    const ro = new ResizeObserver(() => setSize({ w: el.offsetWidth, h: el.offsetHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, [target]);

  useEffect(() => {
    if (size && target.current) target.current.style.backdropFilter = `blur(14px) url(#${id}) saturate(1.6)`;
  }, [size, id, target]);

  if (!size) return null;
  const { w, h } = size;
  // Red shifts horizontally, green vertically; 50% gray means "no shift".
  const map = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><defs><linearGradient id="x"><stop offset="0" stop-color="#f00"/><stop offset="1" stop-color="#000"/></linearGradient><linearGradient id="y" x2="0" y2="1"><stop offset="0" stop-color="#0f0"/><stop offset="1" stop-color="#000"/></linearGradient><filter id="b"><feGaussianBlur stdDeviation="9"/></filter></defs><rect width="${w}" height="${h}" fill="#000"/><rect width="${w}" height="${h}" fill="url(#x)"/><rect width="${w}" height="${h}" fill="url(#y)" style="mix-blend-mode:screen"/><rect x="14" y="14" width="${w - 28}" height="${h - 28}" rx="22" fill="#808000" filter="url(#b)"/></svg>`;
  return (
    <svg width="0" height="0" style={{ position: 'absolute' }} aria-hidden="true">
      <filter id={id} x="0" y="0" width={w} height={h} filterUnits="userSpaceOnUse" colorInterpolationFilters="sRGB">
        <feImage href={`data:image/svg+xml,${encodeURIComponent(map)}`} width={w} height={h} result="map" />
        <feDisplacementMap in="SourceGraphic" in2="map" scale="46" xChannelSelector="R" yChannelSelector="G" />
      </filter>
    </svg>
  );
}
