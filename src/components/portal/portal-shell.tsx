import Link from "next/link";
import Image from "next/image";
export function PortalShell({ children, homeHref = "/portal", homeLabel = "Empresas" }: { children: React.ReactNode; homeHref?: string; homeLabel?: string }) {
  const isPonto = homeHref === "/erp/inicio";
  return <main data-ponto-shell={isPonto ? "true" : undefined} className="min-h-screen bg-[var(--surface-muted)] text-[var(--ink)]"><header className="flex items-center justify-between border-b border-slate-200 bg-white px-8 py-5"><Link href={homeHref} className={isPonto ? "inline-flex items-center" : "font-serif text-xl"}>{isPonto ? <><Image src="/portal/logos/grupo_word_dark.png" alt="Grupo Capuzzo" width={168} height={44} className="ponto-shell-logo-dark h-9 w-auto object-contain" /><Image src="/portal/logos/grupo_word_light.png" alt="" aria-hidden="true" width={168} height={44} className="ponto-shell-logo-light h-9 w-auto object-contain" /></> : <>Grupo <strong>Capuzzo</strong></>}</Link><div className="flex gap-5"><Link href={homeHref}>{homeLabel}</Link><form action="/auth/signout" method="post"><button>Sair</button></form></div></header><div className="mx-auto max-w-6xl px-6 py-10">{children}</div></main>;
}
