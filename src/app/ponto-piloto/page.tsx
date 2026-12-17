import { PontoPilotoPreview } from "@/components/ponto/ponto-piloto-preview";
import { PortalShell } from "@/components/portal/portal-shell";

/**
 * Prévia visual isolada do piloto. Não grava dados, não solicita câmera/GPS e
 * não representa registro de jornada até a integração segura ser aprovada.
 */
export default function PontoPilotoPage() {
  return <PortalShell><PontoPilotoPreview /></PortalShell>;
}

