import assert from "node:assert/strict";
import test from "node:test";
import { captureLocation } from "../src/lib/ponto/location-capture.mjs";
import { classifyLocation } from "../src/lib/ponto/location-quality.mjs";

function position(latitude, longitude, accuracy) {
  return { coords: { latitude, longitude, accuracy } };
}

function provider(run) {
  let success;
  let failure;
  let options;
  const cleared = [];
  return {
    cleared,
    get options() { return options; },
    watchPosition(onSuccess, onError, nextOptions) {
      success = onSuccess;
      failure = onError;
      options = nextOptions;
      queueMicrotask(() => run({ success, failure }));
      return 41;
    },
    clearWatch(id) { cleared.push(id); },
  };
}

test("location capture requests a fresh high-accuracy fix and accepts a good fix promptly", async () => {
  const geo = provider(({ success }) => success(position(-15.793889, -47.882778, 42)));
  const result = await captureLocation(geo, undefined, 500).promise;

  assert.equal(geo.options.enableHighAccuracy, true);
  assert.equal(geo.options.maximumAge, 0);
  assert.equal(result.location.latitude, -15.793889);
  assert.equal(result.location.longitude, -47.882778);
  assert.equal(result.location.accuracyMeters, 42);
  assert.match(result.text, /boa precisão/);
  assert.deepEqual(geo.cleared, [41]);
});

test("low accuracy stays pending briefly and improves when the device returns a better fix", async () => {
  const updates = [];
  const geo = provider(({ success }) => {
    success(position(-15.79, -47.88, 5_000));
    setTimeout(() => success(position(-15.793889, -47.882778, 115)), 5);
  });
  const result = await captureLocation(geo, update => updates.push(update), 500).promise;

  assert.equal(updates.length, 1);
  assert.match(updates[0].text, /tentando obter uma leitura melhor/i);
  assert.equal(result.location.accuracyMeters, 115);
  assert.match(result.text, /Localização aproximada/);
});

test("low accuracy returns the best actual fix after the bounded wait", async () => {
  const geo = provider(({ success }) => success(position(-15.79, -47.88, 5_000)));
  const started = Date.now();
  const result = await captureLocation(geo, undefined, 20).promise;

  assert.ok(Date.now() - started < 500);
  assert.equal(result.location.accuracyMeters, 5_000);
  assert.match(result.text, /não comprova presença física/);
});

test("permission denial returns an unavailable evidence state without inventing coordinates", async () => {
  const geo = provider(({ failure }) => failure({ code: 1 }));
  const result = await captureLocation(geo, undefined, 500).promise;

  assert.equal(result.location.state, "negada");
  assert.equal(result.location.latitude, undefined);
  assert.equal(result.location.longitude, undefined);
  assert.match(result.text, /permissão.*negada/i);
});

test("quality classification follows the 100 m and 300 m boundaries", () => {
  const evidence = accuracy => ({ localizacao: "coletada", latitude: -15.793889, longitude: -47.882778, precisao_metros: accuracy });

  assert.equal(classifyLocation(evidence(100)).level, "boa");
  assert.equal(classifyLocation(evidence(101)).level, "aproximada");
  assert.equal(classifyLocation(evidence(300)).level, "aproximada");
  const low = classifyLocation(evidence(301));
  assert.equal(low.level, "baixa");
  assert.equal(low.reason, "Essa localização não comprova presença física.");
});

test("map link uses stored latitude,longitude exactly and missing coordinates stay unavailable", () => {
  const quality = classifyLocation({ localizacao: "coletada", latitude: -15.793889, longitude: -47.882778, precisao_metros: 42 });
  assert.equal(quality.mapUrl, "https://www.google.com/maps?q=-15.793889,-47.882778");

  const missing = classifyLocation({ localizacao: "coletada", precisao_metros: 42 });
  assert.equal(missing.level, "indisponivel");
  assert.equal(missing.mapUrl, null);
});

