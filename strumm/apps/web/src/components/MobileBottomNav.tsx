"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  Home,
  Radio,
  Library,
  Sparkles,
  Users,
  Tv,
} from "lucide-react";
import { isNavActive } from "web/lib/routes";

const bottomNavItems = [
  { label: "Home", href: "/", icon: Home },
  { label: "Playlists", href: "/playlists", icon: Library },
  { label: "Podcasts", href: "/podcasts", icon: Radio },
  { label: "Circle", href: "/circle", icon: Users },
  { label: "Rooms", href: "/rooms", icon: Tv },
  { label: "Replay", href: "/replay", icon: Sparkles },
];

export default function MobileBottomNav() {
  const pathname = usePathname();

  return (
    <nav
      aria-label="Mobile navigation"
      className="md:hidden fixed bottom-0 left-0 right-0 z-50 bg-background border-t border-border h-14 safe-area-bottom"
    >
      <div className="grid grid-cols-6 h-full">
        {bottomNavItems.map((item) => {
          const Icon = item.icon;
          const active = isNavActive(pathname, item.href);

          return (
            <Link
              key={item.href}
              href={item.href}
              aria-label={item.label}
              aria-current={active ? "page" : undefined}
              title={item.label}
              className={`flex items-center justify-center border-r last:border-r-0 border-border transition ${
                active
                  ? "bg-text text-background"
                  : "text-muted hover:text-text hover:bg-surface-hover"
              }`}
            >
              <Icon className="w-5 h-5" strokeWidth={1.6} />
            </Link>
          );
        })}
      </div>
    </nav>
  );
}
