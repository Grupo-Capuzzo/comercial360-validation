"use client";

import { useState } from "react";
import { MeuPonto } from "@/components/ponto/meu-ponto";
import { EquipePonto } from "@/components/ponto/equipe-ponto";
import styles from "./ponto.module.css";

type Mode = "real" | "teste";

export function PontoWorkspace({ empresa }: { empresa: string }) {
  const [tab, setTab] = useState<"meu" | "equipe">("meu");
  const [gestao, setGestao] = useState(false);
  const [mode, setMode] = useState<Mode>("real");
  const [testSessionId, setTestSessionId] = useState<string | null>(null);

  const activeTab = tab === "equipe" && (gestao || mode === "teste") ? "equipe" : "meu";

  return (
    <div className={styles.app}>
      <nav aria-label="Ponto" className="mb-6 flex gap-2 border-b border-slate-200">
        <button
          type="button"
          onClick={() => setTab("meu")}
          aria-current={activeTab === "meu" ? "page" : undefined}
          className={`border-b-2 px-4 py-3 text-sm font-semibold transition-colors ${activeTab === "meu" ? "border-[var(--gold-dark)] text-[var(--navy)]" : "border-transparent text-slate-500 hover:text-[var(--navy)]"}`}
        >Meu ponto</button>
        {(gestao || mode === "teste") && (
          <button
            type="button"
            onClick={() => setTab("equipe")}
            aria-current={activeTab === "equipe" ? "page" : undefined}
            className={`border-b-2 px-4 py-3 text-sm font-semibold transition-colors ${activeTab === "equipe" ? "border-[var(--gold-dark)] text-[var(--navy)]" : "border-transparent text-slate-500 hover:text-[var(--navy)]"}`}
          >{mode === "teste" ? "Equipe · teste" : "Equipe"}</button>
        )}
      </nav>

      {mode === "teste" && (
        <div role="status" className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--gold-dark)]/25 bg-sky-50 px-4 py-3 text-sm text-[var(--navy)]">
          <strong>MODO DE TESTE — As marcações realizadas aqui não afetam sua jornada real.</strong>
          <button type="button" onClick={() => setMode("real")} className="rounded-lg border border-[var(--navy)] px-3 py-2 text-xs font-semibold hover:bg-white">
            Sair do modo de teste
          </button>
        </div>
      )}

      {activeTab === "meu" ? (
        <MeuPonto
          empresa={empresa}
          mode={mode}
          testSessionId={testSessionId}
          onTestSessionChange={setTestSessionId}
          onModeChange={setMode}
          onGestao={setGestao}
        />
      ) : (
        <EquipePonto empresa={empresa} mode={mode} testSessionId={testSessionId} />
      )}
    </div>
  );
}
