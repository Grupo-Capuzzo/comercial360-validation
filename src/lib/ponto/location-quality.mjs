const unavailable = (reason, mapUrl = null) => ({
  level: "indisponivel",
  label: "Localização indisponível",
  reason,
  mapUrl,
});

export function classifyLocation(evidence) {
  if (evidence?.localizacao !== "coletada") {
    return unavailable(evidence?.localizacao === "negada"
      ? "A permissão de localização foi negada no dispositivo."
      : "O dispositivo não forneceu coordenadas para esta marcação.");
  }

  const latitude = evidence.latitude;
  const longitude = evidence.longitude;
  if (typeof latitude !== "number" || !Number.isFinite(latitude) || latitude < -90 || latitude > 90
    || typeof longitude !== "number" || !Number.isFinite(longitude) || longitude < -180 || longitude > 180) {
    return unavailable("As coordenadas não foram recebidas corretamente.");
  }

  const mapUrl = `https://www.google.com/maps?q=${latitude},${longitude}`;
  const accuracy = evidence.precisao_metros;
  if (typeof accuracy !== "number" || !Number.isFinite(accuracy) || accuracy <= 0) {
    return unavailable("A precisão não foi informada pelo dispositivo.", mapUrl);
  }

  const meters = Math.round(accuracy).toLocaleString("pt-BR");
  if (accuracy <= 100) {
    return { level: "boa", label: `Boa precisão (aprox. ${meters} m)`, reason: null, mapUrl };
  }
  if (accuracy <= 300) {
    return { level: "aproximada", label: `Localização aproximada (aprox. ${meters} m)`, reason: null, mapUrl };
  }
  return {
    level: "baixa",
    label: `Baixa precisão (aprox. ${meters} m)`,
    reason: "Essa localização não comprova presença física.",
    mapUrl,
  };
}

