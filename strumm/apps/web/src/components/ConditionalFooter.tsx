"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useAuthStore } from "web/store/useAuthStore";

const footerLinks = [
  { href: "/about", label: "About" },
  { href: "/privacy", label: "Privacy" },
  { href: "/terms", label: "Terms" },
  { href: "/cookies", label: "Cookies" },
  { href: "/dmca", label: "DMCA" },
  { href: "/contact", label: "Contact" },
  { href: "/status", label: "Status" },
  { href: "/changelog", label: "Changelog" },
];

export default function ConditionalFooter() {
  const { user } = useAuthStore();
  const [isCircleCollapsed, setIsCircleCollapsed] = useState(false);

  useEffect(() => {
    const sync = () => {
      setIsCircleCollapsed(localStorage.getItem("strumm-circle-collapsed") === "true");
    };
    sync();
    window.addEventListener("strumm:circle-collapsed", sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener("strumm:circle-collapsed", sync);
      window.removeEventListener("storage", sync);
    };
  }, []);

  const shellOffset = user
    ? `md:ml-[220px] ${isCircleCollapsed ? "xl:mr-14" : "xl:mr-72"} pb-40 md:pb-[78px]`
    : "";

  return (
    <footer className={`relative z-10 border-t border-border bg-background mt-auto ${shellOffset}`}>
      <div className="max-w-[1440px] mx-auto px-4 sm:px-6 md:px-8 py-4 sm:py-5">
        <div className="flex flex-wrap items-center justify-center sm:justify-between gap-x-6 gap-y-2 text-[10px] uppercase tracking-[0.15em] font-mono text-muted">
          <div className="flex flex-wrap items-center justify-center gap-x-5 gap-y-1">
            <span className="font-semibold text-text whitespace-nowrap">© {new Date().getFullYear()} Strumm</span>
            {footerLinks.slice(0, 6).map((link) => (
              <Link key={link.href} href={link.href} className="hover:text-text transition whitespace-nowrap">
                {link.label}
              </Link>
            ))}
          </div>
          <div className="flex items-center gap-5">
            {footerLinks.slice(6).map((link) => (
              <Link key={link.href} href={link.href} className="hover:text-text transition whitespace-nowrap">
                {link.label}
              </Link>
            ))}
            <a href="https://github.com/Agnibha007/Strumm" target="_blank" rel="noopener noreferrer" className="hover:text-text transition whitespace-nowrap">
              GitHub
            </a>
          </div>
        </div>
      </div>
    </footer>
  );
}
