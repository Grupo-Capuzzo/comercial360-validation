"use client";
import { useState } from "react";
import { MeuPonto } from "@/components/ponto/meu-ponto";
import { EquipePonto } from "@/components/ponto/equipe-ponto";

export function PontoWorkspace({ empresa }: { empresa: string }) {
  const [tab, setTab] = useState<"meu" | "equipe">("meu");
  const [gestao, setGestao] = useState(false);
  return <><nav aria-label="Ponto" className="mx-auto mb-7 flex max-w-5xl gap-2 border-b"><button onClick={() => setTab("meu")} className={`px-4 py-3 text-sm font-bold ${tab === "meu" ? "border-b-2 border-[var(--gold-dark)] text-[var(--navy)]" : "text-slate-500"}`}>Meu ponto</button>{gestao && <button onClick={() => setTab("equipe")} className={`px-4 py-3 text-sm font-bold ${tab === "equipe" ? "border-b-2 border-[var(--gold-dark)] text-[var(--navy)]" : "text-slate-500"}`}>Equipe</button>}</nav>{tab === "meu" ? <MeuPonto empresa={empresa} onGestao={setGestao}/> : <EquipePonto empresa={empresa}/>}</>;
}

