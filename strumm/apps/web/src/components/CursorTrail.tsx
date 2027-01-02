"use client";

import { useEffect, useRef } from "react";
import { useThemeStore } from "web/store/useThemeStore";

/** White trail on a `difference` layer, so whatever it passes over is colour-inverted. */
export default function CursorTrail() {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    // No trail on touch screens or when the user turned motion off.
    if (
      !useThemeStore.getState().isAnimated ||
      !window.matchMedia("(pointer: fine)").matches ||
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    )
      return;

    let frame = 0;
    let points: { x: number; y: number }[] = [];
    const target = { x: 0, y: 0 };

    const resize = () => {
      canvas.width = window.innerWidth;
      canvas.height = window.innerHeight;
    };
    const move = (e: PointerEvent) => {
      target.x = e.clientX;
      target.y = e.clientY;
      if (!points.length) points = Array.from({ length: 18 }, () => ({ ...target }));
    };
    const draw = () => {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.strokeStyle = "#fff";
      ctx.lineCap = "round";
      let lead = target;
      points.forEach((p, i) => {
        p.x += (lead.x - p.x) * 0.45;
        p.y += (lead.y - p.y) * 0.45;
        ctx.lineWidth = 36 * (1 - i / points.length);
        ctx.beginPath();
        ctx.moveTo(lead.x, lead.y);
        ctx.lineTo(p.x, p.y);
        ctx.stroke();
        lead = p;
      });
      frame = requestAnimationFrame(draw);
    };

    resize();
    window.addEventListener("resize", resize);
    window.addEventListener("pointermove", move);
    draw();
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("resize", resize);
      window.removeEventListener("pointermove", move);
    };
  }, []);

  return <canvas ref={ref} aria-hidden="true" className="pointer-events-none fixed inset-0 z-50 mix-blend-difference" />;
}
