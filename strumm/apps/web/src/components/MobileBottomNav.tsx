"use client";

import { useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  Home,
  Radio,
  Library,
  Sparkles,
  Users,
  Tv,
  User,
  Settings as SettingsIcon,
  MessageSquareText,
  MoreHorizontal,
} from "lucide-react";
import { isNavActive } from "web/lib/routes";

const primaryNavItems = [
  { label: "Home", href: "/", icon: Home },
  { label: "Playlists", href: "/playlists", icon: Library },
  { label: "Podcasts", href: "/podcasts", icon: Radio },
  { label: "Circle", href: "/circle", icon: Users },
  { label: "Rooms", href: "/rooms", icon: Tv },
  { label: "Replay", href: "/replay", icon: Sparkles },
];

const secondaryNavItems = [
  { label: "Profile", href: "/profile", icon: User },
  { label: "Settings", href: "/settings", icon: SettingsIcon },
  { label: "Feedback", href: "/feedback", icon: MessageSquareText },
];

export default function MobileBottomNav() {
  const pathname = usePathname();
  const [isMenuOpen, setIsMenuOpen] = useState(false);

  return (
    <nav
      aria-label="Mobile navigation"
      className="md:hidden fixed bottom-0 left-0 right-0 z-50 bg-surface border-t border-border h-14 safe-area-bottom"
    >
      <div className="grid grid-cols-6 h-full">
        {primaryNavItems.map((item) => {
          const Icon = item.icon;
          const active = isNavActive(pathname, item.href);

          return (
            <Link
              key={item.href}
              href={item.href}
              aria-label={item.label}
              aria-current={active ? "page" : undefined}
              title={item.label}
              className={`flex flex-col items-center justify-center gap-0.5 min-w-0 border-t-2 transition ${
                active
                  ? "border-primary text-primary"
                  : "border-transparent text-muted hover:text-text"
              }`}
            >
              <Icon className="w-5 h-5" strokeWidth={1.6} />
              <span aria-hidden="true" className="w-full truncate text-center font-mono text-[9px] uppercase">
                {item.label}
              </span>
            </Link>
          );
        })}
      </div>

      {/* Dropdown menu for Profile, Settings, Feedback */}
      {isMenuOpen && (
        <div
          role="menu"
          className="absolute bottom-full mb-2 left-0 right-0 mx-auto w-44 bg-background border border-border-strong z-50"
        >
          {secondaryNavItems.map((item) => {
            const Icon = item.icon;
            const active = isNavActive(pathname, item.href);
            return (
              <Link
                key={item.href}
                role="menuitem"
                href={item.href}
                onClick={() => setIsMenuOpen(false)}
                className={`flex items-center gap-2 px-4 py-2.5 text-xs font-medium transition ${
                  active
                    ? "text-primary bg-surface-elevated"
                    : "text-text hover:bg-text hover:text-background"
                }`}
              >
                <Icon className="w-4 h-4" strokeWidth={1.6} />
                {item.label}
              </Link>
            );
          })}
        </div>
      )}

      <div className="absolute -bottom-3 left-1/2 -translate-x-1/2 z-50">
        <button
          type="button"
          onClick={() => setIsMenuOpen((prev) => !prev)}
          aria-haspopup="menu"
          aria-expanded={isMenuOpen}
          aria-label="More options"
          className="flex items-center justify-center w-10 h-10 bg-background border border-border hover:bg-surface-hover cursor-pointer"
        >
          <MoreHorizontal className="w-5 h-5 text-muted" strokeWidth={1.6} />
        </button>
      </div>
    </nav>
  );
}
