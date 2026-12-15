/** Material interno entregue pela gestão. A leitura sempre passa pela autenticação do ERP. */
export const MANUAIS = [
  { id: "grupo", empresa_slug: "", titulo: "Comece aqui · Onboarding do Grupo Capuzzo", descricao: "História, liderança, empresas, cultura, postura profissional e primeiros passos no Grupo.", cliente: "Grupo Capuzzo" },
  { id: "formula-patrimonial", empresa_slug: "cred", titulo: "Fórmula Patrimonial · Formação comercial Capuzzo Cred", descricao: "Curso interativo com nove módulos, laboratório de vendas, testes e consulta às fontes para praticar o atendimento.", cliente: "Capuzzo Cred" },
  { id: "ether-nexus", empresa_slug: "ethernexus", titulo: "Ether Nexus · Onboarding e operações financeiras", descricao: "13 procedimentos: conciliação, contas, cobranças, compras, relatórios e fechamento.", cliente: "Ether Nexus" },
  { id: "hortstufas", empresa_slug: "hortstufas", titulo: "Hortstufas · Do campo ao controle financeiro", descricao: "Vendas, recebimentos, documentos, folha, caixa e a comunicação entre campo, financeiro e sócios.", cliente: "Hortstufas" },
  { id: "terceiriza-facil", empresa_slug: "terceiriza", titulo: "Terceiriza Fácil · Manual de equipe e operações", descricao: "Pessoas, ferramentas, rotina e 14 processos do BPO e do financeiro interno.", cliente: "Equipe e operação interna" },
  { id: "amyna-bp-engenharia", empresa_slug: "terceiriza", titulo: "Ámyna e BP Engenharia · Operação do BPO", descricao: "Rotinas separadas por empresa: contratos, ponto, faturamento, notas, bancos e análise por obra.", cliente: "Cliente BPO · Ámyna e BP Engenharia" },
  { id: "quattro-odontologia", empresa_slug: "terceiriza", titulo: "Quattro Odontologia · Operação do BPO", descricao: "Financeiro da clínica, recebimentos, cartões, repasses aos dentistas, relatórios e fechamento.", cliente: "Cliente BPO · Quattro Odontologia" },
  { id: "061-mktg", empresa_slug: "terceiriza", titulo: "061 Eventos e MKTG · Operação do BPO", descricao: "Eventos, profissionais, CNAB, faturamento, cobrança e conciliação de cada empresa.", cliente: "Cliente BPO · 061 Eventos e MKTG" },
] as const;

const FERRAMENTAS = [
  { id: "drive", empresas: [], titulo: "Google Drive · treinamento e ajuda", descricao: "Organizar, localizar e compartilhar arquivos e pastas. Fonte: Google Workspace.", link: "https://support.google.com/a/users/answer/9282958?hl=pt-BR" },
  { id: "excel", empresas: [], titulo: "Excel · auxílio e aprendizado", descricao: "Planilhas, fórmulas, importação e análise de dados. Fonte: Microsoft.", link: "https://support.microsoft.com/pt-br/excel/" },
  { id: "claude", empresas: [], titulo: "Claude · criar e gerenciar projetos", descricao: "Aprender a organizar os materiais de trabalho em projetos. Utilize o modelo e o ambiente liberados pela gestão. Fonte: Anthropic.", link: "https://support.claude.com/pt/articles/9519177-como-posso-criar-e-gerenciar-projetos" },
  { id: "omie", empresas: ["ethernexus", "hortstufas", "terceiriza"], titulo: "Omie · checklist do módulo de Finanças", descricao: "Primeiros passos com contas a pagar e receber, extrato e conciliação. Fonte: Ajuda Omie.", link: "https://ajuda.omie.com.br/pt-BR/articles/499120-checklist-do-modulo-de-financas" },
  { id: "d4sign", empresas: ["terceiriza", "assessoria", "cred"], titulo: "D4Sign · primeiros passos", descricao: "Documentos, signatários, envio para assinatura e download. Fonte: D4Sign.", link: "https://ajuda.d4sign.com.br/primeiros-passos" },
  { id: "conta-azul", empresas: ["terceiriza"], titulo: "Conta Azul · capacitação e treinamentos", descricao: "Configurações iniciais, financeiro, conciliação e faturamento usados na operação 061/MKTG. Fonte: Conta Azul.", link: "https://ajuda.contaazul.com/hc/pt-br/articles/50201270004109" },
  { id: "simples-dental", empresas: ["terceiriza"], titulo: "Simples Dental · treinamentos para clientes", descricao: "Primeiros passos e financeiro da clínica, para apoiar a operação Quattro. Fonte: Simples Dental.", link: "https://ajuda.simplesdental.com/pt-BR/articles/11010764-treinamentos-para-clientes-simples-dental" },
  { id: "asana", empresas: ["terceiriza"], titulo: "Asana · guia rápido de introdução", descricao: "Tarefas, responsáveis, prazos e acompanhamento usados na operação 061/MKTG. Fonte: Asana.", link: "https://help.asana.com/s/article/quick-start-guide-to-asana?language=pt_BR" },
];

export function catalogoTreinamentos(slugs: string[], admin = false) {
  const base = { catalogo: true, criado_em: "2026-12-10", ativo: 1, arquivo_nome: "", arquivo_tamanho: 0 };
  return [
    ...MANUAIS.filter((m) => !m.empresa_slug || admin || slugs.includes(m.empresa_slug)).map((m) => ({ ...base, ...m, id: `manual-${m.id}`, manual_id: m.id, categoria: "pop", link: `/erp/treinamentos/manuais/${m.id}` })),
    ...FERRAMENTAS.filter((f) => !f.empresas.length || f.empresas.some((s) => slugs.includes(s))).map((f) => ({ ...base, ...f, id: `ferramenta-${f.id}`, empresa_slug: "", categoria: "ferramenta", cliente: "Treinamento oficial", manual_id: "" })),
  ];
}
