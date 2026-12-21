"use client";

import { useThemeStore } from "web/store/useThemeStore";
import { ThemeType } from "@strumm/types";
import { Image, Check, Palette } from "lucide-react";

export const STRUMM_THEMES: Array<{
  name: ThemeType;
  label: string;
  desc: string;
  bg: string;
  accent: string;
  border: string;
}> = [
  { name: "Obsidian", label: "Signal (Obsidian)", desc: "High-contrast dark ground with vermilion accent.", bg: "#0A0A0A", accent: "#FF3B1F", border: "#2A2A2A" },
  { name: "Paper", label: "Paper", desc: "Warm newsprint light mode with deep crimson accent.", bg: "#F2F0EA", accent: "#B82A15", border: "#CFCBC1" },
  { name: "Aurora", label: "Acid (Aurora)", desc: "Olive-black surface with electric lime accent.", bg: "#0C0D0A", accent: "#B8FF3C", border: "#2D3328" },
  { name: "Ocean Drive", label: "Cobalt (Ocean Drive)", desc: "Slate-dark ground with crisp cobalt accent.", bg: "#0A0C10", accent: "#4D7CFF", border: "#2A3140" },
  { name: "Monochrome", label: "Monochrome", desc: "Pure neutral black, silver, and white.", bg: "#080808", accent: "#D4D4D8", border: "#303036" },
  { name: "Black Cherry", label: "Black Cherry", desc: "Dark espresso-red base with sharp rose accent.", bg: "#0A0607", accent: "#FF3B64", border: "#3A2228" },
  { name: "Vinyl Classic", label: "Vinyl Classic", desc: "Warm charcoal ground with amber accent.", bg: "#0B0907", accent: "#FFB347", border: "#382F26" },
  { name: "Cyberpunk", label: "Cyberpunk", desc: "Near-black ground with stark yellow accent.", bg: "#08080A", accent: "#FAFF00", border: "#2F2F3A" },
  { name: "Sunset Blvd", label: "Sunset Blvd", desc: "Deep plum-black with gold accent.", bg: "#0C0810", accent: "#FFB000", border: "#3B284C" },
  { name: "Sage Forest", label: "Sage Forest", desc: "Pine-black ground with muted mint accent.", bg: "#080B09", accent: "#9AE6B4", border: "#2C3831" },
  { name: "Midnight Amethyst", label: "Midnight Amethyst", desc: "Deep violet ground with bright lavender accent.", bg: "#09070D", accent: "#B07CFF", border: "#342B47" },
  { name: "Custom", label: "Custom", desc: "Pick your own accent and text colors.", bg: "#0A0B0E", accent: "#6C8CFF", border: "#2B3140" },
];

export default function ThemeSwitcher() {
  const {
    currentTheme,
    setTheme,
    isAnimated,
    setAnimated,
    customImage,
    setCustomImage,
    customPrimary,
    customText,
    setCustomColors,
  } = useThemeStore();
  const isCustom = currentTheme === "Custom";

  const handleImageUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      const reader = new FileReader();
      reader.onload = (event) => {
        const img = new window.Image();
        img.onload = () => {
          const canvas = document.createElement("canvas");
          const MAX_WIDTH = 1200;
          const MAX_HEIGHT = 800;
          let width = img.width;
          let height = img.height;

          if (width > height) {
            if (width > MAX_WIDTH) {
              height *= MAX_WIDTH / width;
              width = MAX_WIDTH;
            }
          } else {
            if (height > MAX_HEIGHT) {
              width *= MAX_HEIGHT / height;
              height = MAX_HEIGHT;
            }
          }

          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext("2d");
          if (ctx) {
            ctx.drawImage(img, 0, 0, width, height);
            const dataUrl = canvas.toDataURL("image/jpeg", 0.6);
            setCustomImage(dataUrl);
          }
        };
        img.src = event.target?.result as string;
      };
      reader.readAsDataURL(file);
    }
  };

  return (
    <div className="space-y-6">
      <div className="border-b border-border pb-3 flex items-baseline justify-between gap-4">
        <h3 className="font-editorial text-xl text-text">Theme</h3>
        <span className="text-xs text-muted">{STRUMM_THEMES.length} themes</span>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-2 xl:grid-cols-3 border-t border-l border-border">
        {STRUMM_THEMES.map((t) => {
          const active = currentTheme === t.name;
          return (
            <button
              key={t.name}
              type="button"
              onClick={() => setTheme(t.name)}
              title={`Apply the ${t.name} theme`}
              aria-pressed={active}
              className={`flex items-start gap-3 p-4 border-r border-b border-border text-left cursor-pointer transition ${
                active ? "bg-surface" : "bg-background hover:bg-surface-hover"
              }`}
            >
              <div
                className="w-8 h-8 flex-shrink-0 border flex items-center justify-center relative"
                style={{ backgroundColor: t.bg, borderColor: active ? t.accent : t.border }}
              >
                <span
                  className="w-3.5 h-3.5"
                  style={{ backgroundColor: t.name === "Custom" ? customPrimary : t.accent }}
                />
                {active && (
                  <span
                    className="absolute -top-1 -right-1 w-3.5 h-3.5 flex items-center justify-center"
                    style={{ backgroundColor: t.name === "Custom" ? customPrimary : t.accent, color: t.bg }}
                  >
                    <Check className="w-2.5 h-2.5" strokeWidth={3} />
                  </span>
                )}
              </div>
              <div className="min-w-0">
                <div className="font-editorial text-sm font-semibold leading-tight text-text mb-1">
                  {t.label}
                </div>
                <div className="text-xs text-muted leading-snug">{t.desc}</div>
              </div>
            </button>
          );
        })}
      </div>

      {isCustom && (
        <div className="border border-border bg-surface p-5 space-y-4">
          <div className="flex items-center gap-2 border-b border-border pb-2">
            <Palette className="w-4 h-4 text-primary" />
            <h3 className="font-editorial text-base text-text">Custom palette</h3>
          </div>
          <p className="text-xs text-muted leading-relaxed">
            Pick any accent and text color. Changes save locally and apply immediately.
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="flex items-center justify-between gap-3 p-3 bg-background border border-border cursor-pointer">
              <div>
                <div className="text-sm font-medium text-text">Accent color</div>
                <div className="text-xs text-muted font-mono uppercase mt-0.5">{customPrimary}</div>
              </div>
              <input
                type="color"
                value={customPrimary}
                onChange={(e) => setCustomColors({ primary: e.target.value })}
                className="w-10 h-8 border border-border bg-transparent cursor-pointer"
                aria-label="Custom accent color"
              />
            </label>
            <label className="flex items-center justify-between gap-3 p-3 bg-background border border-border cursor-pointer">
              <div>
                <div className="text-sm font-medium text-text">Text color</div>
                <div className="text-xs text-muted font-mono uppercase mt-0.5">{customText}</div>
              </div>
              <input
                type="color"
                value={customText}
                onChange={(e) => setCustomColors({ text: e.target.value })}
                className="w-10 h-8 border border-border bg-transparent cursor-pointer"
                aria-label="Custom text color"
              />
            </label>
          </div>
        </div>
      )}

      <div className="border-t border-border divide-y divide-border">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 py-4">
          <div>
            <h3 className="font-editorial text-base text-text">Custom backdrop</h3>
            <p className="text-xs text-muted mt-0.5">Overlay your workspace with a personal image.</p>
          </div>
          <div className="flex items-center gap-3">
            <label className="py-2 px-4 bg-background hover:bg-surface-hover border border-border text-text text-xs font-medium flex items-center justify-center gap-2 cursor-pointer transition select-none">
              <Image className="w-3.5 h-3.5 text-primary" />
              Upload image
              <input type="file" accept="image/*" onChange={handleImageUpload} className="hidden" />
            </label>
            {customImage && (
              <button
                type="button"
                onClick={() => setCustomImage(null)}
                className="text-xs text-primary hover:underline cursor-pointer"
              >
                Reset
              </button>
            )}
          </div>
        </div>

        <div className="flex items-center justify-between gap-4 py-4">
          <div>
            <h3 className="font-editorial text-base text-text">Motion</h3>
            <p className="text-xs text-muted mt-0.5">Disable transitions to reduce motion and battery use.</p>
          </div>
          <div className="inline-flex border border-border">
            <button
              type="button"
              onClick={() => setAnimated(false)}
              aria-pressed={!isAnimated}
              className={`px-3 py-1.5 text-xs font-medium cursor-pointer transition ${
                !isAnimated ? "bg-text text-background" : "bg-background text-muted hover:text-text"
              }`}
            >
              Reduced
            </button>
            <button
              type="button"
              onClick={() => setAnimated(true)}
              aria-pressed={isAnimated}
              className={`px-3 py-1.5 text-xs font-medium border-l border-border cursor-pointer transition ${
                isAnimated ? "bg-text text-background" : "bg-background text-muted hover:text-text"
              }`}
            >
              Normal
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
