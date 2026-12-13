import React, { useEffect } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";

export function Dot({ on }: { on: boolean }) {
  return (
    <span
      className={`inline-block h-2.5 w-2.5 rounded-full ${
        on ? "bg-emerald-400 shadow-[0_0_8px] shadow-emerald-400/60" : "bg-slate-600"
      }`}
    />
  );
}

export function Card({ children, className = "" }: { children: React.ReactNode; className?: string }) {
  return <div className={`rounded-xl border border-[var(--line)] bg-[var(--card)] p-4 ${className}`}>{children}</div>;
}

export function Btn({
  children,
  onClick,
  disabled,
  tone = "default",
  className = "",
}: {
  children: React.ReactNode;
  onClick?: () => void;
  disabled?: boolean;
  tone?: "default" | "primary" | "danger" | "ghost" | "load";
  className?: string;
}) {
  const tones: Record<string, string> = {
    default: "bg-white/8 hover:bg-white/14 text-slate-100 border-white/10",
    primary: "bg-emerald-500/90 hover:bg-emerald-500 text-black border-emerald-400/40 font-semibold",
    danger: "bg-rose-500/85 hover:bg-rose-500 text-white border-rose-400/40",
    ghost: "bg-transparent hover:bg-white/8 text-slate-300 border-white/10",
    load: "bg-sky-500/20 hover:bg-sky-500/30 text-sky-200 border-sky-400/40 font-medium",
  };
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      className={`rounded-lg border px-3.5 py-2 text-sm transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${tones[tone]} ${className}`}
    >
      {children}
    </button>
  );
}

export function Chip({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      onClick={onClick}
      className={`whitespace-nowrap rounded-full border px-2.5 py-1 text-[11px] transition-colors ${
        active ? "border-emerald-400/50 bg-emerald-500/15 text-emerald-300" : "border-white/10 text-slate-400 hover:text-slate-200"
      }`}
    >
      {children}
    </button>
  );
}

export function Badge({ text }: { text: string }) {
  return <span className="rounded bg-white/8 px-1.5 py-0.5 text-[10px] text-slate-400">{text}</span>;
}

export function Stars({ rare }: { rare: string | number }) {
  const n = Math.max(0, Math.min(6, Number(rare) || 0));
  return <span className="text-[10px] tracking-tight text-amber-400/90">{"★".repeat(n)}</span>;
}

export function Modal({ children, onClose }: { children: React.ReactNode; onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-6" onClick={onClose}>
      <div
        className="max-h-full w-full max-w-2xl overflow-auto rounded-2xl border border-white/12 bg-[var(--card)]"
        onClick={(e) => e.stopPropagation()}
      >
        {children}
      </div>
    </div>
  );
}

export function rareTopCls(rare: string | number): string {
  const n = Number(rare) || 0;
  if (n >= 6) return "border-t-2 border-t-amber-400/80";
  if (n === 5) return "border-t-2 border-t-fuchsia-400/70";
  if (n === 4) return "border-t-2 border-t-sky-400/60";
  return "";
}

export const inputCls =
  "w-full rounded-lg border border-white/10 bg-black/35 px-2.5 py-1.5 text-xs text-slate-200 outline-none focus:border-emerald-400/50";
export const numCls =
  "w-16 rounded-md border border-white/10 bg-black/40 px-1.5 py-1 text-center text-xs text-slate-100 outline-none focus:border-emerald-400/50";

export const img = (p: string) => (p ? convertFileSrc(p) : "");
