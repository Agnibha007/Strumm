"use client";

import Link from "next/link";
import CursorTrail from "web/components/CursorTrail";

// Placeholder for copy that has not been written yet. Replace each <T /> with real text.
function T({ className = "" }: { className?: string }) {
  return (
    <span className={`inline-block max-w-full border border-dashed border-current px-[0.4em] py-[0.15em] opacity-70 ${className}`}>
      [enter text here]
    </span>
  );
}

const section = "border-t border-[#2a2b2c] px-5 py-16 sm:px-16 sm:py-24";
const label = "text-[11px] tracking-[0.25em] text-[#8a8a86]";
const accentButton =
  "border border-[#f0541e] px-6 py-3 text-xs tracking-[0.2em] text-[#f0541e] hover:bg-[#f0541e] hover:text-[#101112]";
const quietButton = "border border-[#2a2b2c] px-4 py-3 text-xs tracking-[0.2em] hover:border-[#e6e4df]";

export default function Landing() {
  return (
    <main
      id="main-content"
      tabIndex={-1}
      className="flex-1 bg-[#101112] text-[#e6e4df] outline-none [font-family:'JetBrains_Mono',ui-monospace,Consolas,monospace] [background-image:linear-gradient(90deg,#1b1c1d_1px,transparent_1px)] [background-size:96px_100%]"
    >
      <CursorTrail />

      <header className="flex flex-wrap items-center justify-between gap-4 border-b border-[#2a2b2c] px-5 py-5 sm:px-16">
        <span className="text-sm font-bold tracking-[0.2em]">STRUMM~</span>
        <span className="hidden items-center gap-2 border border-[#2a2b2c] px-3 py-1 text-[11px] text-[#8a8a86] md:flex">
          <span className="h-1.5 w-1.5 bg-[#f0541e]" />
          <T />
        </span>
        <nav className="flex gap-6 text-xs tracking-[0.2em]">
          <Link href="/login">LOG IN</Link>
          <Link href="/about">ABOUT ↗</Link>
        </nav>
      </header>

      <div className="px-5 pt-20 sm:px-16 sm:pt-28">
        <p className={label}>[ 00 / <T /> ]</p>
        <h1 className="mt-10 !font-[inherit] text-[clamp(2rem,8vw,8rem)] !leading-[1.15]">
          <T />
          <br />
          <T />
        </h1>
        <div className="mt-14 flex flex-col gap-8 border-t border-[#2a2b2c] py-8 md:flex-row md:items-end md:justify-between">
          <p className="max-w-md space-y-2 text-base">
            <T /> <T /> <T />
          </p>
          <div className="flex flex-wrap gap-3">
            <Link href="/login" className={accentButton}><T /></Link>
            <a href="#how" className={quietButton}><T /></a>
          </div>
        </div>
      </div>

      <section className={section}>
        <p className={label}>[ 01 / <T /> ]</p>
        <div className="mt-10 grid gap-px bg-[#2a2b2c] md:grid-cols-3">
          {["A", "B", "C"].map((key) => (
            <article key={key} className="space-y-6 bg-[#101112] p-8">
              <span className="text-[#f0541e]">{key}</span>
              <h2 className="!font-[inherit] text-2xl"><T /></h2>
              <p className="space-y-2 text-sm"><T /> <T /></p>
            </article>
          ))}
        </div>
      </section>

      <section id="how" className={section}>
        <p className={label}>[ 02 / <T /> ]</p>
        <ol className="mt-10">
          {[1, 2, 3].map((n) => (
            <li key={n} className="grid gap-4 border-b border-[#2a2b2c] py-8 md:grid-cols-[6rem_1fr_1fr]">
              <span className="text-[#f0541e]">0{n}</span>
              <h2 className="!font-[inherit] text-2xl"><T /></h2>
              <p className="text-sm"><T /></p>
            </li>
          ))}
        </ol>
      </section>

      <section className={`${section} text-center`}>
        <h2 className="!font-[inherit] text-[clamp(1.5rem,5vw,4rem)]"><T /></h2>
        <Link href="/login" className={`${accentButton} mt-10 inline-block`}><T /></Link>
      </section>
    </main>
  );
}
