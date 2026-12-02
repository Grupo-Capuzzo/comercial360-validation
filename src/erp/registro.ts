// Registra todos os módulos do ERP (uma vez por processo), na mesma ordem do Flask.
import { despachar } from "./core/app";
import * as portal from "./modulos/portal";
import * as inicio from "./modulos/inicio";
import * as flaskApp from "./base/flask_app";
import * as central from "./base/central_grupo";
import * as financas from "./modulos/financas/index";
import * as contratos from "./modulos/contratos/index";
import * as operacao from "./modulos/operacao/index";
import * as juridico from "./modulos/juridico/index";
import * as titulos from "./modulos/titulos/index";
import * as orcamentos from "./modulos/orcamentos/index";
import * as orcamentosPublicos from "./modulos/orcamentos/publicos";

const g = globalThis as unknown as { __erpRegistrado?: boolean };

export function registrarTudo() {
  if (g.__erpRegistrado) return;
  g.__erpRegistrado = true;
  flaskApp.registrar();   // rotas do app de Condomínios (flask_app.py)
  central.registrar();    // Plano de ação (central_grupo.py)
  portal.registrar();     // portal_grupo.py (login, empresas)
  inicio.registrar();     // área inicial e treinamentos (novo)
  contratos.registrar();  // modulos/contratos
  financas.registrar();   // modulos/financas
  operacao.registrar();   // modulos/operacao
  juridico.registrar();
  titulos.registrar();    // Títulos Privados (nova versão)
  orcamentos.registrar(); // Orçamentos (Grão e Ether Nexus)
  orcamentosPublicos.registrar(); // Solicitações públicas e acompanhamento
}

export async function atender(req: Request): Promise<Response> {
  registrarTudo();
  return despachar(req);
}
