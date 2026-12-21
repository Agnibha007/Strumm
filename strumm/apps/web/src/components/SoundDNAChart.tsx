import type { SoundDNA } from "@strumm/types";

export function SoundDNABar({ value, label }: { value: number; label: string }) {
  const pct = Math.min(100, Math.max(0, Math.round(value * 10)));

  return (
    <div className="space-y-1.5">
      <div className="flex justify-between items-baseline text-xs">
        <span className="text-text font-medium">{label}</span>
        <span className="font-mono text-muted tabular-nums">{pct}</span>
      </div>
      <div
        className="w-full h-2 bg-surface border border-border overflow-hidden"
        role="progressbar"
        aria-label={label}
        aria-valuenow={pct}
        aria-valuemin={0}
        aria-valuemax={100}
      >
        <div
          className="h-full bg-primary transition-all duration-150"
          style={{ width: `${pct}%` }}
        />
      </div>
    </div>
  );
}

const SOUND_DNA_LABELS: Array<{ key: keyof SoundDNA; label: string }> = [
  { key: "energy", label: "Energy" },
  { key: "discovery", label: "Discovery" },
  { key: "nostalgia", label: "Nostalgia" },
  { key: "variety", label: "Variety" },
  { key: "repeatRate", label: "Repeat Rate" },
];

export default function SoundDNAChart({ soundDNA }: { soundDNA: SoundDNA }) {
  return (
    <div className="space-y-4">
      {SOUND_DNA_LABELS.map(({ key, label }) => (
        <SoundDNABar key={key} value={soundDNA[key]} label={label} />
      ))}
    </div>
  );
}
