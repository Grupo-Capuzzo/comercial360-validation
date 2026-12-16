"use client";

import { useState, type ReactNode } from "react";

export function PortalNav({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);

  return (
    <div className="tb-menu" data-open={open}>
      <button
        aria-controls="portal-navigation-links"
        aria-expanded={open}
        className="tb-menu__trigger"
        id="portal-navigation-menu-button"
        onClick={() => setOpen((value) => !value)}
        onKeyDown={(event) => {
          if (event.key === "Escape" && open) setOpen(false);
        }}
        type="button"
      >
        <span aria-hidden="true">{open ? "×" : "☰"}</span>
        <span>{open ? "Fechar menu" : "Menu"}</span>
      </button>
      <div className="tb-nav-panel" id="portal-navigation-links">
        <nav
          aria-label="Navegação principal"
          className="tb-nav"
          onKeyDown={(event) => {
            if (event.key === "Escape" && open) {
              setOpen(false);
              document.getElementById("portal-navigation-menu-button")?.focus();
            }
          }}
          onClick={(event) => {
            if (event.target instanceof Element && event.target.closest("a")) {
              setOpen(false);
            }
          }}
        >
          {children}
        </nav>
      </div>
    </div>
  );
}
