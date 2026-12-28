export type LocationEvidence = {
  state: "coletada" | "indisponivel" | "negada";
  latitude?: number;
  longitude?: number;
  accuracyMeters?: number;
};

export type LocationResult = { location: LocationEvidence; text: string };
export type LocationCapture = { promise: Promise<LocationResult>; cancel: () => void };

export function captureLocation(
  geolocation: Pick<Geolocation, "watchPosition" | "clearWatch"> | null | undefined,
  onUpdate?: (result: LocationResult) => void,
  maxWaitMs?: number,
): LocationCapture;

