import Link from "next/link";
import { PortalShell } from "@/components/portal/portal-shell";
import { AccessResult } from "@/components/portal/access-result";
import { requireCompany, attempt } from "@/services/portal.service";
export default async function Company({ params }: { params: Promise<{ empresa: string }> }) {
    const { empresa } = await params;
    const result = await attempt(() => requireCompany(empresa));
    if (!result.ok) return <PortalShell><AccessResult error={result.error} /></PortalShell>;
    const { modules } = result.data;
    const ponto = empresa === "eedb1f91-0f95-4072-a80c-ff216f97e8de"
      ? await (result.data.db as unknown as { schema(name: string): { rpc(name: string, args: Record<string, unknown>): Promise<{ data: boolean | null; error: unknown }> } }).schema("ponto").rpc("pode_acessar", { p_empresa: empresa, p_gestao: false })
      : null;
    const cards = [
      ...["comercial", "financeiro"].filter(m => modules.includes(m)).map(m => ({ key: m, title: m === "financeiro" ? "Financeiro" : "Comercial", href: m === "financeiro" ? `/financeiro/${empresa}` : `/comercial/${empresa}`, pilot: false })),
      ...(ponto?.data === true ? [{ key: "ponto", title: "Ponto", href: `/ponto/${empresa}`, pilot: true }] : []),
    ];
    return <PortalShell><h1 className="font-serif text-3xl">Módulos da empresa</h1><div className="mt-8 grid gap-6 sm:grid-cols-2">{cards.map(m => <article key={m.key} className="rounded-[22px] border bg-white p-8"><p className="text-xs font-semibold tracking-[.16em] text-[var(--gold-dark)]">{m.pilot ? "PILOTO" : "MÓDULO"}</p><h2 className="mb-5 mt-2 text-2xl capitalize">{m.title}</h2><Link href={m.href} className="rounded-full bg-[var(--navy)] px-8 py-3 text-white">Acessar {m.title}</Link></article>)}</div></PortalShell>;
}

