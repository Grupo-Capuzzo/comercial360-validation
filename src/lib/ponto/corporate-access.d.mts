export type CorporatePointIdentity = {
  state: "vinculado" | "sem_vinculo" | "vinculo_ambiguo" | "indisponivel";
  companyId: string | null;
};

export function resolveCorporatePointIdentity(value: unknown): CorporatePointIdentity;
