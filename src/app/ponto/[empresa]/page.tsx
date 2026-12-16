import { PortalShell } from "@/components/portal/portal-shell";
import { PontoWorkspace } from "@/components/ponto/ponto-workspace";
export default async function Ponto({params}:{params:Promise<{empresa:string}>}) { const {empresa}=await params; return <PortalShell><PontoWorkspace empresa={empresa}/></PortalShell>; }

