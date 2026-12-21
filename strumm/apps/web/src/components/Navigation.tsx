"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useAuthStore } from "web/store/useAuthStore";
import { signOut } from "next-auth/react";
import {
  Home,
  Library,
  Settings,
  LogOut,
  User as UserIcon,
  Search,
  Radio,
  Sparkles,
  Users,
  Tv,
  MessageSquareText,
} from "lucide-react";
import MobileBottomNav from "web/components/MobileBottomNav";
import { useUserAvatar } from "web/lib/useUserAvatar";
import { isNavActive } from "web/lib/routes";

const primaryNav = [
  { label: "Home", href: "/", icon: Home },
  { label: "Playlists", href: "/playlists", icon: Library },
  { label: "Podcasts", href: "/podcasts", icon: Radio },
  { label: "Circle", href: "/circle", icon: Users },
  { label: "Rooms", href: "/rooms", icon: Tv },
  { label: "Replay", href: "/replay", icon: Sparkles },
];

const personalNav = [
  { label: "Profile", href: "/profile", icon: UserIcon },
  { label: "Settings", href: "/settings", icon: Settings },
  { label: "Feedback", href: "/feedback", icon: MessageSquareText },
];

export default function Navigation() {
  const pathname = usePathname();
  const { user, logout } = useAuthStore();
  const avatarUrl = useUserAvatar(user);

  const handleLogout = () => {
    logout();
    signOut();
  };

  const renderLink = (item: { label: string; href: string; icon: typeof Home }) => {
    const Icon = item.icon;
    const isActive = isNavActive(pathname, item.href);
    return (
      <Link
        key={item.href}
        href={item.href}
        aria-current={isActive ? "page" : undefined}
        className={`flex items-center gap-3 px-4 h-10 text-sm font-medium transition cursor-pointer select-none border-l-2 ${
          isActive
            ? "bg-text text-background border-primary font-semibold"
            : "border-transparent text-muted hover:text-text hover:bg-surface-hover"
        }`}
      >
        <Icon
          className={`w-4 h-4 flex-shrink-0 ${isActive ? "text-background" : "text-muted"}`}
          strokeWidth={1.6}
        />
        <span className="truncate">{item.label}</span>
      </Link>
    );
  };

  return (
    <>
      <aside className="hidden md:flex fixed inset-y-0 left-0 w-[220px] bg-background border-r border-border flex-col z-30 md:pb-[78px]">
        <div className="px-4 h-14 flex items-center border-b border-border flex-shrink-0">
          <Link
            href="/"
            className="font-editorial text-2xl font-bold tracking-[-0.04em] text-text hover:text-primary transition"
            aria-label="Strumm home"
          >
            strumm
          </Link>
        </div>

        <div className="flex-1 overflow-y-auto min-h-0 scrollbar-none py-3">
          <nav aria-label="Primary navigation" className="flex flex-col">
            {primaryNav.map(renderLink)}
          </nav>

          <div className="my-3 border-t border-border" />

          <nav aria-label="Account navigation" className="flex flex-col">
            {personalNav.map(renderLink)}
          </nav>
        </div>

        {user && (
          <div className="px-4 py-3 border-t border-border flex items-center justify-between gap-2 flex-shrink-0 bg-background">
            <Link href="/profile" className="flex items-center gap-2.5 min-w-0 flex-1 group">
              {avatarUrl ? (
                <img
                  src={avatarUrl}
                  alt={user.displayName}
                  loading="lazy"
                  decoding="async"
                  className="w-7 h-7 object-cover border border-border flex-shrink-0"
                />
              ) : (
                <div className="w-7 h-7 bg-surface border border-border flex items-center justify-center flex-shrink-0">
                  <span className="text-[11px] font-semibold text-text uppercase">
                    {(user.displayName || user.username || "U").slice(0, 1)}
                  </span>
                </div>
              )}
              <div className="text-left min-w-0">
                <div className="text-xs font-semibold text-text truncate group-hover:text-primary transition">
                  {user.displayName}
                </div>
                <div className="text-[11px] text-muted truncate font-mono">
                  @{user.username}
                </div>
              </div>
            </Link>

            <button
              type="button"
              onClick={handleLogout}
              className="p-1.5 text-muted hover:text-primary hover:bg-surface-hover cursor-pointer transition"
              title="Sign out"
              aria-label={`Sign out ${user.displayName}`}
            >
              <LogOut className="w-4 h-4" strokeWidth={1.6} />
            </button>
          </div>
        )}
      </aside>

      <MobileBottomNav />
    </>
  );
}
