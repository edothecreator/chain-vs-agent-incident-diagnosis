import type { ReactNode } from "react";

export type Tone = "neutral" | "teal" | "blue" | "amber" | "red" | "muted";
const TONE: Record<Tone, string> = {
  neutral: "border-line-strong bg-surface-3 text-fg-2",
  teal: "border-teal/40 bg-teal-dim/50 text-teal",
  blue: "border-blue/40 bg-blue-dim/50 text-blue",
  amber: "border-amber/40 bg-amber-dim/50 text-amber",
  red: "border-red/40 bg-red-dim/50 text-red",
  muted: "border-line bg-transparent text-muted",
};

export function Pill({ tone = "neutral", children, title, mono }: { tone?: Tone; children: ReactNode; title?: string; mono?: boolean }) {
  return (
    <span title={title} className={`inline-flex h-5 shrink-0 items-center gap-1 rounded border px-1.5 text-[11px] font-medium leading-none whitespace-nowrap ${mono ? "font-mono" : ""} ${TONE[tone]}`}>
      {children}
    </span>
  );
}

export function Spinner({ className = "" }: { className?: string }) {
  return <span aria-hidden className={`spin inline-block h-3 w-3 rounded-full border-[1.5px] border-current border-t-transparent ${className}`} />;
}

export function Panel({ title, aside, children, className = "", pad = true }: {
  title?: ReactNode; aside?: ReactNode; children: ReactNode; className?: string; pad?: boolean;
}) {
  return (
    <section className={`min-w-0 rounded-lg border border-line bg-surface ${className}`}>
      {(title || aside) && (
        <header className="flex min-h-9 items-center justify-between gap-3 border-b border-line px-3.5 py-2">
          <h3 className="text-[12px] font-semibold tracking-wide text-fg-2">{title}</h3>
          {aside && <div className="flex items-center gap-2 text-[11px] text-muted">{aside}</div>}
        </header>
      )}
      <div className={pad ? "p-3.5" : ""}>{children}</div>
    </section>
  );
}

export function Meter({ label, value, max, hint, marker, tone = "teal", format = (x: number) => String(x) }: {
  label: ReactNode; value: number; max: number; hint?: ReactNode; marker?: number; tone?: "teal" | "amber" | "red" | "blue"; format?: (x: number) => string;
}) {
  const pct = max > 0 ? Math.min(100, (value / max) * 100) : 0;
  const bar = { teal: "bg-teal", amber: "bg-amber", red: "bg-red", blue: "bg-blue" }[tone];
  return (
    <div>
      <div className="mb-1 flex items-baseline justify-between gap-3 text-[12px]">
        <span className="text-fg-2">{label}</span>
        <span className="font-mono tabular text-fg">{format(value)}<span className="text-muted"> / {format(max)}</span></span>
      </div>
      <div className="relative h-1.5 rounded-full bg-surface-3">
        <div className={`h-full rounded-full ${bar}`} style={{ width: `${pct}%` }} />
        {marker !== undefined && <div className="absolute -top-1 h-3.5 w-px bg-fg" style={{ left: `${(marker / max) * 100}%` }} title={`threshold ${marker}`} />}
      </div>
      {hint && <div className="mt-1 text-[11px] text-muted">{hint}</div>}
    </div>
  );
}

export function Stat({ label, value, hint }: { label: ReactNode; value: ReactNode; hint?: ReactNode }) {
  return (
    <div className="min-w-0">
      <div className="text-[11px] text-muted">{label}</div>
      <div className="truncate font-mono text-[13px] tabular text-fg">{value}</div>
      {hint && <div className="text-[10.5px] text-faint">{hint}</div>}
    </div>
  );
}

export function Notice({ tone = "neutral", title, children }: { tone?: Tone; title?: ReactNode; children?: ReactNode }) {
  const t = { neutral: "border-line bg-surface-2 text-fg-2", teal: "border-teal/30 bg-teal-dim/30 text-fg", blue: "border-blue/30 bg-blue-dim/30 text-fg",
    amber: "border-amber/35 bg-amber-dim/40 text-fg", red: "border-red/35 bg-red-dim/40 text-fg", muted: "border-line text-muted" }[tone];
  return (
    <div className={`rounded-md border px-3 py-2 text-[12.5px] leading-relaxed ${t}`} role={tone === "red" ? "alert" : undefined}>
      {title && <div className="font-semibold">{title}</div>}
      {children}
    </div>
  );
}

export function Loading({ label = "Loading…" }: { label?: string }) {
  return <div className="flex items-center gap-2 py-6 text-[12.5px] text-muted"><Spinner /> {label}</div>;
}

export function Details({ summary, aside, children, open }: { summary: ReactNode; aside?: ReactNode; children: ReactNode; open?: boolean }) {
  return (
    <details open={open} className="group min-w-0 rounded-lg border border-line bg-surface">
      <summary className="flex min-h-9 items-center justify-between gap-3 px-3.5 py-2 hover:bg-surface-2">
        <span className="flex items-center gap-2 text-[12px] font-semibold tracking-wide text-fg-2">
          <svg className="chev h-3 w-3 text-muted transition-transform" viewBox="0 0 12 12" aria-hidden><path d="M4 2l4 4-4 4" fill="none" stroke="currentColor" strokeWidth="1.5" /></svg>
          {summary}
        </span>
        {aside && <span className="text-[11px] text-muted">{aside}</span>}
      </summary>
      <div className="border-t border-line p-3.5">{children}</div>
    </details>
  );
}

export function Btn({ children, onClick, disabled, kind = "ghost", title, type = "button", className = "" }: {
  children: ReactNode; onClick?: () => void; disabled?: boolean; kind?: "primary" | "ghost" | "danger"; title?: string; type?: "button" | "submit"; className?: string;
}) {
  const k = {
    primary: "border-teal/60 bg-teal text-[#062320] hover:bg-teal/90 font-semibold",
    ghost: "border-line-strong bg-surface-2 text-fg-2 hover:bg-surface-3 hover:text-fg",
    danger: "border-red/50 bg-red-dim/40 text-red hover:bg-red-dim/70",
  }[kind];
  return (
    <button type={type} title={title} aria-label={title} onClick={onClick} disabled={disabled}
      className={`inline-flex h-8 items-center justify-center gap-1.5 rounded-md border px-3 text-[12.5px] transition-colors disabled:cursor-not-allowed disabled:opacity-45 ${k} ${className}`}>
      {children}
    </button>
  );
}

export const Field = ({ label, children, className = "" }: { label: string; children: ReactNode; className?: string }) => (
  <label className={`flex flex-col gap-1 text-[11px] font-medium text-muted ${className}`}>{label}{children}</label>
);

export const inputCls = "h-8 rounded-md border border-line-strong bg-surface-2 px-2 text-[12.5px] text-fg outline-none focus:border-teal/70 disabled:opacity-50";
