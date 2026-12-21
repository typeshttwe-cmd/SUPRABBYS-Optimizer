import { Brush, Crosshair, Gauge, MousePointer, Rocket, Scale, Shield, Zap, type LucideIcon } from 'lucide-react';

const ICONS: Record<string, LucideIcon> = { scale: Scale, gauge: Gauge, 'mouse-pointer': MousePointer, crosshair: Crosshair, zap: Zap, shield: Shield, broom: Brush };

export function ProfileIcon({ icon }: { icon?: string }) {
  const Icon = ICONS[icon ?? ''] ?? Rocket;
  return (
    <span className="icon-box">
      <Icon size={16} aria-hidden="true" />
    </span>
  );
}
