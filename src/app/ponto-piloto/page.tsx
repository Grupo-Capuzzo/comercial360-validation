import { redirect } from "next/navigation";

/**
 * Prévia visual isolada do piloto. Não grava dados, não solicita câmera/GPS e
 * não representa registro de jornada até a integração segura ser aprovada.
 */
export default function PontoPilotoPage() {
  redirect("/ponto");
}

