import { PortalShell } from "@/components/portal/portal-shell";
import { PontoWorkspace } from "@/components/ponto/ponto-workspace";
import { AccessResult } from "@/components/portal/access-result";
import { PortalError, attempt, requireCompany } from "@/services/portal.service";

export default async function Ponto({params}:{params:Promise<{empresa:string}>}) {
  const {empresa}=await params;
  const company=await attempt(()=>requireCompany(empresa));
  if(!company.ok) return <PortalShell><AccessResult error={company.error}/></PortalShell>;
  const access=await (company.data.db as unknown as { schema(name:string): { rpc(name:string,args:Record<string,unknown>): Promise<{data:boolean|null;error:unknown}> } }).schema("ponto").rpc("pode_acessar",{p_empresa:empresa,p_gestao:false});
  if(access.error || access.data!==true) return <PortalShell><AccessResult error={new PortalError(403,"module_forbidden")}/></PortalShell>;
  return <PortalShell><PontoWorkspace empresa={empresa}/></PortalShell>;
}

