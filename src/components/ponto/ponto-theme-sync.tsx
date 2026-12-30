"use client";

import { useEffect } from "react";

export function PontoThemeSync() {
  useEffect(() => {
    const dark = window.localStorage.getItem("tema") === "escuro";
    if (dark) document.documentElement.setAttribute("data-tema", "escuro");
    else document.documentElement.removeAttribute("data-tema");
  }, []);

  return null;
}
