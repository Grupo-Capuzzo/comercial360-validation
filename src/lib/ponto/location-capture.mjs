const unavailable = (text) => ({ location: { state: "indisponivel" }, text });

function isValidCoordinates(position) {
  const { latitude, longitude, accuracy } = position.coords;
  return Number.isFinite(latitude) && latitude >= -90 && latitude <= 90
    && Number.isFinite(longitude) && longitude >= -180 && longitude <= 180
    && Number.isFinite(accuracy) && accuracy > 0;
}

function resultFor(position, final) {
  const { latitude, longitude, accuracy } = position.coords;
  const meters = Math.round(accuracy).toLocaleString("pt-BR");
  let text;
  if (accuracy <= 100) text = `Localização coletada com boa precisão (aprox. ${meters} m).`;
  else if (accuracy <= 300) text = `Localização aproximada (aprox. ${meters} m).`;
  else if (final) text = `Baixa precisão (aprox. ${meters} m). Essa localização não comprova presença física; você pode prosseguir.`;
  else text = `Precisão baixa (aprox. ${meters} m). Tentando obter uma leitura melhor…`;

  return {
    location: { state: "coletada", latitude, longitude, accuracyMeters: accuracy },
    text,
  };
}

export function captureLocation(geolocation, onUpdate = () => {}, maxWaitMs = 10_000) {
  let watchId;
  let timer;
  let settled = false;
  let best = null;
  let resolvePromise;

  const promise = new Promise(resolve => { resolvePromise = resolve; });
  const stopWatch = () => {
    if (timer !== undefined) clearTimeout(timer);
    if (watchId !== undefined) {
      try { geolocation?.clearWatch(watchId); } catch { /* cleanup is best effort */ }
      watchId = undefined;
    }
  };
  const finish = result => {
    if (settled) return;
    settled = true;
    stopWatch();
    resolvePromise(result);
  };

  if (!geolocation || typeof geolocation.watchPosition !== "function") {
    finish(unavailable("Este navegador não oferece localização. Você pode continuar sem ela."));
  } else {
    const boundedWait = Math.min(Math.max(maxWaitMs, 1), 10_000);
    timer = setTimeout(() => {
      finish(best
        ? resultFor(best, true)
        : unavailable("A localização demorou demais. Você pode continuar sem ela."));
    }, boundedWait);

    try {
      const nextWatchId = geolocation.watchPosition(
        position => {
          if (settled || !isValidCoordinates(position)) return;
          if (!best || position.coords.accuracy < best.coords.accuracy) {
            best = position;
            const result = resultFor(position, position.coords.accuracy <= 300);
            if (position.coords.accuracy <= 300) finish(result);
            else onUpdate(result);
          }
        },
        error => {
          if (error?.code === 1) {
            finish({ location: { state: "negada" }, text: "Permissão de localização negada. Você pode continuar sem ela." });
          } else if (best) {
            finish(resultFor(best, true));
          } else if (error?.code === 3) {
            finish(unavailable("A localização demorou demais. Você pode continuar sem ela."));
          } else {
            finish(unavailable("O dispositivo não conseguiu obter a localização. Você pode continuar sem ela."));
          }
        },
        { enableHighAccuracy: true, timeout: boundedWait, maximumAge: 0 },
      );
      watchId = nextWatchId;
      if (settled) stopWatch();
    } catch {
      finish(unavailable("O dispositivo não conseguiu obter a localização. Você pode continuar sem ela."));
    }
  }

  return {
    promise,
    cancel() {
      finish(unavailable("Captura de localização cancelada."));
    },
  };
}

