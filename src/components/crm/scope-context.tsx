"use client";
import { createContext, useContext, type ReactNode } from "react";
const Scope = createContext("geral");
const Permissions = createContext({ can_write: false, can_delete: false });
export function CrmScopeContextProvider({
  value,
  children,
}: {
  value: { scope: string; can_write: boolean; can_delete: boolean };
  children: ReactNode;
}) {
  return (
    <Scope.Provider value={value.scope}>
      <Permissions.Provider value={{ can_write: value.can_write, can_delete: value.can_delete }}>
        {children}
      </Permissions.Provider>
    </Scope.Provider>
  );
}
export function useCrmScope() { return useContext(Scope); }
export function useCrmPermissions() { return useContext(Permissions); }
