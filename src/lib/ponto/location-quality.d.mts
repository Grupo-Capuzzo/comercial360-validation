export type LocationQuality = {
  level: "boa" | "aproximada" | "baixa" | "indisponivel";
  label: string;
  reason: string | null;
  mapUrl: string | null;
};

export function classifyLocation(evidence: {
  localizacao?: string;
  latitude?: number;
  longitude?: number;
  precisao_metros?: number;
} | null | undefined): LocationQuality;

