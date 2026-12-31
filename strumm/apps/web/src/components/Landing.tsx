"use client";

import Link from "next/link";
import CursorTrail from "web/components/CursorTrail";

const features = [
  {
    key: "A",
    title: "Lyrics theatre",
    text: "A fullscreen lyrics view that highlights each line in time when synced lyrics are available. When they aren't, it tells you.",
  },
  {
    key: "B",
    title: "Flow and Discovery",
    text: "Mood-based, AI-assisted picks to help when you don't know what to play.",
  },
  {
    key: "C",
    title: "Playlist import",
    text: "Bring track lists from CSV, public Spotify playlists and albums, or YouTube Music. Matching is best-effort.",
  },
];

const steps = [
  {
    title: "Log in",
    text: "No subscription tier is required for the features available today.",
  },
  {
    title: "Bring or find music",
    text: "Import a playlist, or let Flow and Discovery suggest something.",
  },
  {
    title: "Press play",
    text: "The player stays with you as you move around the app. Playback needs an internet connection.",
  },
];

const APK_URL = "https://github.com/Agnibha007/Strumm/releases";

const apkFeatures = [
  { title: "Screen-off playback", text: "Music is built to keep playing when you lock your phone." },
  { title: "Background listening", text: "Switch to another app without leaving your music behind." },
  { title: "Ongoing notification", text: "A Strumm notification stays in your tray. Tap it to jump back into the app." },
];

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
          FREE TO USE
        </span>
        <nav className="flex gap-6 text-xs tracking-[0.2em]">
          <Link href="/login">LOG IN</Link>
          <Link href="/about">ABOUT ↗</Link>
        </nav>
      </header>

      <div className="px-5 pt-20 sm:px-16 sm:pt-28">
        <p className={label}>[ 00 / MUSIC DISCOVERY AND LISTENING ]</p>
        <h1 className="mt-10 !font-[inherit] text-[clamp(2rem,8vw,8rem)] !leading-[1.15]">
          Music is
          <br />
          priceless.
        </h1>
        <div className="mt-14 flex flex-col gap-8 border-t border-[#2a2b2c] py-8 md:flex-row md:items-end md:justify-between">
          <p className="max-w-md text-base">
            Playlists, lyrics, podcasts, listening stats and social listening in one place. Free to use, with no
            Strumm-served ads.
          </p>
          <div className="flex flex-wrap gap-3">
            <Link href="/login" className={accentButton}>START LISTENING</Link>
            <a href="#how" className={quietButton}>HOW IT WORKS</a>
          </div>
        </div>
      </div>

      <section className={section}>
        <p className={label}>[ 01 / FEATURES ]</p>
        <div className="mt-10 grid gap-px bg-[#2a2b2c] md:grid-cols-3">
          {features.map(({ key, title, text }) => (
            <article key={key} className="space-y-6 bg-[#101112] p-8">
              <span className="text-[#f0541e]">{key}</span>
              <h2 className="!font-[inherit] text-2xl">{title}</h2>
              <p className="text-sm">{text}</p>
            </article>
          ))}
        </div>
      </section>

      <section id="how" className={section}>
        <p className={label}>[ 02 / HOW IT WORKS ]</p>
        <ol className="mt-10">
          {steps.map(({ title, text }, i) => (
            <li key={title} className="grid gap-4 border-b border-[#2a2b2c] py-8 md:grid-cols-[6rem_1fr_1fr]">
              <span className="text-[#f0541e]">0{i + 1}</span>
              <h2 className="!font-[inherit] text-2xl">{title}</h2>
              <p className="text-sm">{text}</p>
            </li>
          ))}
        </ol>
      </section>

      <section className={section}>
        <p className={label}>[ 03 / ANDROID APP ]</p>
        <div className="mt-10 grid gap-px bg-[#2a2b2c] md:grid-cols-3">
          {apkFeatures.map(({ title, text }) => (
            <article key={title} className="space-y-6 bg-[#101112] p-8">
              <h2 className="!font-[inherit] text-2xl">{title}</h2>
              <p className="text-sm">{text}</p>
            </article>
          ))}
        </div>
        <a href={APK_URL} target="_blank" rel="noopener noreferrer" className={`${accentButton} mt-10 inline-block`}>
          DOWNLOAD APK
        </a>
        <p className="mt-4 text-xs text-[#8a8a86]">Android only.</p>
      </section>

      <section className={`${section} text-center`}>
        <h2 className="!font-[inherit] text-[clamp(1.5rem,5vw,4rem)]">Explore and listen.</h2>
        <Link href="/login" className={`${accentButton} mt-10 inline-block`}>START LISTENING</Link>
        <p className="mx-auto mt-8 max-w-xl text-xs text-[#8a8a86]">
          Music plays from third-party sources, so availability varies and those providers may show their own ads.
        </p>
      </section>
    </main>
  );
}
