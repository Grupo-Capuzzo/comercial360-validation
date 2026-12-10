import type { SavedProposal } from "./proposal";
import { proposalDetails, monthlyPayment } from "./proposal";

const brl = (v: number | null | undefined) => v == null ? "Não informado" : new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(v);
export async function createProposalPdf(proposal: SavedProposal) {
  const [{ jsPDF }, { default: autoTable }] = await Promise.all([import("jspdf"), import("jspdf-autotable")]);
  const doc = new jsPDF();
  doc.setFillColor(36, 51, 45); doc.rect(0, 0, 210, 34, "F");
  doc.setTextColor(255, 255, 255); doc.setFontSize(20); doc.text("CAPUZZO CRED", 14, 16);
  doc.setFontSize(11); doc.text("Proposta de consórcio Servopa", 14, 25);
  doc.setTextColor(35, 35, 35); doc.setFontSize(12);
  doc.text(doc.splitTextToSize(`Cliente: ${proposal.nome_cliente}`, 180), 14, 45);
  doc.setFontSize(9);
  doc.text(`Proposta ${proposal.id} | Versão ${proposal.versao}`, 14, 59);
  doc.text(`Emitida em ${new Date(proposal.criado_em).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" })}`, 14, 65);
  autoTable(doc, {
    startY: 73, head: [["Grupo / categoria", "Crédito", "Prazo", "Parcela inicial", "Taxa adm.", "Flex"]],
    body: proposal.cartas.map(g => [`${g.grupo} / ${g.categ ?? "—"}`, brl(g.vlr_bem), `${g.prz_vda ?? "—"} meses`, brl(monthlyPayment(g, proposal.filtros.seguro)), `${g.pct_adm ?? "—"}%`, `${g.pct_flex_red ?? 0}%`]),
    headStyles: { fillColor: [36, 51, 45] }, styles: { fontSize: 8 },
  });
  const last = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY;
  const totalCredit = proposal.cartas.reduce((s, g) => s + Number(g.vlr_bem ?? 0), 0);
  const totalPayment = proposal.cartas.reduce((s, g) => s + Number(monthlyPayment(g, proposal.filtros.seguro) ?? 0), 0);
  doc.setFontSize(11); doc.text(`Crédito total: ${brl(totalCredit)} | Parcela inicial total: ${brl(totalPayment)}`, 14, last + 10);
  const details = proposalDetails(proposal.cartas, proposal.filtros);
  if (proposal.filtros.lanceProprio > 0 || proposal.filtros.lanceFipe > 0 || proposal.filtros.embutido > 0) {
    autoTable(doc, { startY: last + 18, head: [["Grupo", "Lance próprio", "Lance FIPE", "Lance embutido", "Crédito líquido", "Pós-contemplação (estimativa)"]], body: details.map(d => [d.g.grupo, brl(d.lance.lanceProprioConsiderado), brl(d.lance.lanceFipeConsiderado), brl(d.lance.lanceEmbutidoConsiderado), brl(d.lance.creditoLiquidoLiberado), brl(d.after)]), headStyles: { fillColor: [36, 51, 45] }, styles: { fontSize: 8 } });
  }
  doc.addPage(); doc.setFontSize(14); doc.text("Condições e fontes da proposta", 14, 18); doc.setFontSize(10);
  const notes = [
    "Parcelas iniciais, taxas, prazos e seguro são os valores da oferta operacional Servopa. O seguro obrigatório por disponibilidade do grupo é incluído automaticamente.",
    "Parcelas reduzidas/Flex são iniciais. Não representam parcela fixa durante todo o contrato. Crédito e parcelas podem sofrer atualização conforme índice e periodicidade do grupo.",
    "A contemplação depende das regras de sorteio e lance da administradora. Esta simulação não garante data de contemplação.",
    "Estimativa pós-contemplação: próxima assembleia, lance destinado à redução da parcela; saldo (crédito + taxa administrativa) menos primeira parcela e lance dividido pelo prazo remanescente. Validar com a administradora.",
    "Esta proposta comercial não é contrato e não reserva vaga/cota. O especialista conclui o cadastro e o contrato no sistema oficial de vendas da Servopa.",
    ...proposal.cartas.map(g => `Grupo ${g.grupo}, categoria ${g.categ ?? "—"}: seguro ${g.seguro ?? "não informado"}; índice ${g.indice_correcao ?? "não informado"}; periodicidade ${g.periodo_correcao ?? "não informada"}; próxima assembleia ${g.prox_ass ?? "não informada"}; snapshot ${g.dt_snapshot ?? g.dt_geracao ?? "não informado"}.`),
  ];
  let y = 28;
  for (const note of notes) {
    const lines = doc.splitTextToSize(note, 180); if (y + lines.length * 5 > 275) { doc.addPage(); y = 20; }
    doc.text(lines, 14, y); y += lines.length * 5 + 6;
  }
  return doc;
}
export async function downloadProposalPdf(proposal: SavedProposal) {
  const doc = await createProposalPdf(proposal);
  doc.save(`proposta-capuzzo-${proposal.id}-v${proposal.versao}.pdf`);
}
