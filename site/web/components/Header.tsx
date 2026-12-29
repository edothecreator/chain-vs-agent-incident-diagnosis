"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useBackend } from "./BackendProvider";

const LINKS = [
  { href: "/", label: "Arena" },
  { href: "/lab", label: "Ablation lab" },
  { href: "/evidence", label: "Evidence" },
  { href: "/limits", label: "Limits" },
];

export default function Header() {
  const path = usePathname();
  const { backend, model, status, statusError, ollamaReady } = useBackend();
  const real = backend === "ollama";
  const dot = !real ? "bg-blue" : ollamaReady ? "bg-teal" : "bg-red";
  const title = !real ? "Arena runs use the seeded LLM simulator."
    : ollamaReady ? `Arena runs call Ollama at ${status?.ollama.host} (v${status?.ollama.version}).`
    : `Ollama is selected but not usable: ${status?.ollama.error ?? statusError ?? "checking…"}`;
  return (
    <header className="sticky top-0 z-40 h-12 border-b border-line bg-bg/95 backdrop-blur">
      <div className="mx-auto flex h-full max-w-[1440px] items-center gap-3 px-3 sm:gap-6 sm:px-6">
        <Link href="/" className="flex items-baseline gap-2 whitespace-nowrap">
          <span className="text-[13.5px] font-semibold tracking-tight text-fg">Chain vs Agent</span>
          <span className="hidden text-[11.5px] text-muted md:inline">incident-diagnosis experiment console</span>
        </Link>
        <nav className="flex min-w-0 items-center gap-0.5 overflow-x-auto text-[12.5px]">
          {LINKS.map((l) => {
            const on = l.href === "/" ? path === "/" : path.startsWith(l.href);
            return (
              <Link key={l.href} href={l.href} aria-current={on ? "page" : undefined}
                className={`rounded-md px-2.5 py-1.5 whitespace-nowrap ${on ? "bg-surface-3 text-fg" : "text-muted hover:text-fg"}`}>{l.label}</Link>
            );
          })}
        </nav>
        <div title={title} data-testid="backend-badge"
          className="ml-auto inline-flex h-6 items-center gap-1.5 rounded-md border border-line-strong bg-surface-2 px-2 text-[11.5px] whitespace-nowrap text-fg-2">
          <span className={`h-1.5 w-1.5 rounded-full ${dot}`} />
          <span className="hidden text-muted sm:inline">Arena backend</span>
          <span className="font-medium text-fg"><span className="sm:hidden">{real ? "Ollama" : "Sim"}</span><span className="hidden sm:inline">{real ? `Ollama · ${model}` : "Simulated LLM"}</span></span>
        </div>
      </div>
    </header>
  );
}
