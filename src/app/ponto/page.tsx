import Link from "next/link";
import { PortalShell } from "@/components/portal/portal-shell";
import { AccessResult } from "@/components/portal/access-result";
import { PontoWorkspace } from "@/components/ponto/ponto-workspace";
import { resolveCorporatePointIdentity } from "@/lib/ponto/corporate-access.mjs";
import { PortalError, attempt, portalClient } from "@/services/portal.service";

type CorporatePointClient = {
  schema(name: string): {
    rpc(name: string): Promise<{ data: unknown; error: unknown }>;
  };
};

export default async function PontoCorporativo() {
  const session = await attempt(() => portalClient());
  if (!session.ok) return <PortalShell homeHref="/erp/inicio" homeLabel="Início"><AccessResult error={session.error} /></PortalShell>;

  const result = await (session.data as unknown as CorporatePointClient)
    .schema("ponto")
    .rpc("identidade_corporativa");
  if (result.error) {
    return <PortalShell homeHref="/erp/inicio" homeLabel="Início"><AccessResult error={new PortalError(503, "ponto_identity_unavailable")} /></PortalShell>;
  }

  const identity = resolveCorporatePointIdentity(result.data);
  if (identity.state === "vinculado" && identity.companyId) {
    return <PortalShell homeHref="/erp/inicio" homeLabel="Início"><PontoWorkspace empresa={identity.companyId} /></PortalShell>;
  }

  const copy = identity.state === "sem_vinculo"
    ? {
        title: "Seu cadastro de ponto precisa ser regularizado",
        body: "Seu acesso ao Portal está ativo, mas ainda não encontramos um vínculo funcional ativo para registrar sua jornada. Fale com o RH ou com o administrador do Portal para revisar seu cadastro.",
      }
    : identity.state === "vinculo_ambiguo"
      ? {
          title: "Há mais de um vínculo funcional ativo",
          body: "Para proteger suas marcações, o sistema não escolheu uma empresa automaticamente. Peça ao RH ou ao administrador do Portal para revisar os vínculos ativos do seu cadastro.",
        }
      : {
          title: "Não foi possível carregar seu vínculo de ponto",
          body: "Tente novamente em instantes. Se o problema continuar, avise o administrador do Portal.",
        };

  return (
    <PortalShell homeHref="/erp/inicio" homeLabel="Início">
      <section className="mx-auto max-w-2xl rounded-2xl border border-slate-200 bg-white p-6 shadow-sm sm:p-8">
        <p className="text-xs font-bold tracking-[.16em] text-[#9E7C34]">PONTO CORPORATIVO · PILOTO</p>
        <h1 className="mt-2 text-2xl font-bold text-[#11100E]">{copy.title}</h1>
        <p className="mt-3 text-sm leading-6 text-slate-600">{copy.body}</p>
        <Link href="/erp/inicio" className="mt-6 inline-flex rounded-lg bg-[#C6A348] px-4 py-2.5 text-sm font-bold text-[#11100E]">Voltar ao início</Link>
      </section>
    </PortalShell>
  );
}
