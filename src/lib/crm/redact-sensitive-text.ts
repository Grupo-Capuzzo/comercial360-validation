const textFields = new Set([
  "conteudo",
  "descricao",
  "interesse_simulacao",
  "objetivo",
  "observacao",
  "proxima_acao",
  "resumo",
  "titulo",
]);

const hidden = "[dado oculto]";

function redactDocuments(value: string) {
  return value
    .replace(/(?<!\d)\d{2}\.?\d{3}\.?\d{3}\/?\d{4}-?\d{2}(?!\d)/g, hidden)
    .replace(/(?<!\d)\d{3}\.?\d{3}\.?\d{3}-?\d{2}(?!\d)/g, hidden)
    .replace(/\b(?:cpf|cnpj)\s*[:#=-]?\s*[\d./-]{8,18}\b/gi, hidden)
    .replace(/\b(?:rg|cnh|cin|passaporte|documento(?: de identidade)?)\s*(?:n[.ºo]*\s*)?[:#=-]\s*[a-z0-9./-]{4,24}\b/gi, hidden);
}

export function redactSensitiveCrmText(value: string) {
  let result = redactDocuments(value);

  result = result.replace(
    /\b(?:renda\s+(?:pessoal|atual)|sal[aá]rio|remunera[cç][aã]o)(?:\s+mensal)?\s*(?:[:=,-]|\bé\b|\bde\b)?\s*(?:r\$\s*)?\d[\d.,]*(?:\s*(?:mil|milh(?:ã|a)o(?:es)?))?/gi,
    hidden,
  );
  result = result.replace(/\bcep\s*[:#=-]?\s*\d{5}-?\d{3}\b/gi, hidden);
  result = result.replace(
    /\b(?:data de nascimento|nascimento|nascido(?:a)? em)\s*[:#=-]?\s*\d{1,2}[/. -]\d{1,2}[/. -]\d{2,4}\b/gi,
    hidden,
  );
  result = result.replace(
    /\b(?:endereço|logradouro|reside em|mora em)\s*[:#=-]?\s*[^;\n.]+/gi,
    hidden,
  );
  result = result.replace(
    /\b(?:rua|avenida|av\.|travessa|alameda|rodovia)\s+[^;\n.]+/gi,
    hidden,
  );
  result = result.replace(
    /\b(?:dados banc[aá]rios|ag[eê]ncia(?: banc[aá]ria)?|conta banc[aá]ria|conta corrente|chave pix|banco)\s*[:#=-]\s*[^;\n.]+/gi,
    hidden,
  );

  return result;
}

export function redactCrmTextPayload(payload: Record<string, unknown>) {
  return Object.fromEntries(
    Object.entries(payload).map(([key, value]) => [
      key,
      typeof value === "string" && textFields.has(key)
        ? redactSensitiveCrmText(value)
        : value,
    ]),
  );
}
