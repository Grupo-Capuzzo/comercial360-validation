"use client";

import {
  useEffect,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type ReactNode,
} from "react";
import Link from "next/link";
import Image from "next/image";

import { Icon, type IconName } from "@/components/ui/icon";
import { EMPRESAS, TEMA_GRUPO } from "@/components/portal-grupo/portal-data";
import type { CrmScopeContext } from "@/lib/crm/scope";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";

type BrandStyle = CSSProperties & {
  "--brand-primary": string;
  "--brand-secondary": string;
  "--brand-accent": string;
  "--brand-accent-dark": string;
  "--brand-on-primary": string;
  "--brand-on-accent": string;
  "--brand-bg": string;
  "--brand-surface": string;
  "--brand-text": string;
  "--brand-muted": string;
  "--brand-font-head": string;
};

type NavItem = {
  label: string;
  href: string;
  icon: IconName;
  external?: boolean;
  active?: boolean;
};

type Account = { name: string; email: string };
const PORTAL_THEME_EVENT = "portal-theme-change";

function readPortalTheme() {
  try {
    return localStorage.getItem("tema") === "escuro";
  } catch {
    return false;
  }
}

function subscribeToPortalTheme(onChange: () => void) {
  window.addEventListener(PORTAL_THEME_EVENT, onChange);
  window.addEventListener("storage", onChange);
  return () => {
    window.removeEventListener(PORTAL_THEME_EVENT, onChange);
    window.removeEventListener("storage", onChange);
  };
}

function getServerPortalTheme() {
  return false;
}

function PortalNavLink({
  item,
  onNavigate,
}: {
  item: NavItem;
  onNavigate: () => void;
}) {
  const className = "crm-portal-nav__link" + (item.active ? " is-active" : "");
  const content = (
    <>
      <Icon className="crm-portal-icon" name={item.icon} />
      <span>{item.label}</span>
    </>
  );

  if (item.external) {
    return (
      <a
        aria-current={item.active ? "page" : undefined}
        className={className}
        href={item.href}
        onClick={onNavigate}
      >
        {content}
      </a>
    );
  }

  return (
    <Link
      aria-current={item.active ? "page" : undefined}
      className={className}
      href={item.href}
      onClick={onNavigate}
    >
      {content}
    </Link>
  );
}

export function PortalCrmShell({
  children,
  context,
}: {
  children: ReactNode;
  context?: CrmScopeContext;
}) {
  const general = context?.general ?? true;
  const company = general
    ? undefined
    : EMPRESAS.find((item) => item.slug === context?.scope);
  const theme = { ...TEMA_GRUPO, ...(company?.tema ?? {}) };
  const name = general
    ? "Grupo Capuzzo"
    : context?.nome || company?.nome || "Comercial";
  const brandHref = general
    ? "/erp/inicio"
    : company
      ? "/erp/grupo/empresa/" + company.slug
      : "/erp/grupo";
  const brandImage = general
    ? "/portal/logos/grupo_word_light.png"
    : company
      ? "/portal/logos/" + company.logo
      : null;
  const darkTheme = useSyncExternalStore(
    subscribeToPortalTheme,
    readPortalTheme,
    getServerPortalTheme,
  );
  const themeStyle: BrandStyle = {
    "--brand-primary": darkTheme ? "#111318" : theme.primary,
    "--brand-secondary": darkTheme ? "#181b21" : theme.secondary,
    "--brand-accent": theme.accent,
    "--brand-accent-dark": darkTheme ? theme.accent : theme.accent_dark,
    "--brand-on-primary": darkTheme ? "#f4f0e8" : theme.on_primary,
    "--brand-on-accent": theme.on_accent,
    "--brand-bg": darkTheme ? "#0f1115" : theme.bg,
    "--brand-surface": darkTheme ? "#181b21" : theme.surface,
    "--brand-text": darkTheme ? "#e8e6e1" : theme.text,
    "--brand-muted": darkTheme ? "#aaa59b" : theme.muted,
    "--brand-font-head":
      (theme.font_head === "Nunito"
        ? "var(--font-nunito)"
        : theme.font_head === "Montserrat"
          ? "var(--font-montserrat)"
          : "var(--font-poppins)") + ", 'Segoe UI', sans-serif",
  };
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [account, setAccount] = useState<Account | null>(null);

  useEffect(() => {
    if (darkTheme) {
      document.documentElement.setAttribute("data-tema", "escuro");
    } else {
      document.documentElement.removeAttribute("data-tema");
    }
  }, [darkTheme]);

  useEffect(() => {
    let active = true;

    try {
      void getSupabaseBrowserClient()
        .auth.getUser()
        .then(({ data }) => {
          if (!active || !data.user) return;
          const metadata = data.user.user_metadata ?? {};
          const nameValue = [metadata.nome, metadata.full_name, metadata.name].find(
            (value) => typeof value === "string" && value.trim().length > 0,
          );
          setAccount({
            name:
              (typeof nameValue === "string" ? nameValue.trim() : "") ||
              data.user.email?.split("@")[0] ||
              "Usuário",
            email: data.user.email ?? "",
          });
        })
        .catch(() => undefined);
    } catch {
      // The portal header remains usable if account details are unavailable.
    }

    return () => {
      active = false;
    };
  }, []);

  const navItems: NavItem[] = general
    ? [
        { label: "Início", href: "/erp/inicio", icon: "home", external: true },
        { label: "Empresas", href: "/erp/grupo", icon: "apps", external: true },
        {
          label: "Treinamentos",
          href: "/erp/treinamentos",
          icon: "school",
          external: true,
        },
        { label: "CRM Geral", href: "/crm", icon: "briefcase", active: true },
      ]
    : [
        {
          label: "Voltar à empresa",
          href: brandHref,
          icon: "arrowLeft",
          external: true,
        },
        { label: "Empresas", href: "/erp/grupo", icon: "apps", external: true },
        ...(company
          ? [
              {
                label: "Demandas",
                href: "/erp/operacao/" + company.slug + "/demandas",
                icon: "dashboard" as const,
                external: true,
              },
              {
                label: "Chamados",
                href: "/erp/operacao/" + company.slug + "/chamados",
                icon: "briefcase" as const,
                external: true,
              },
            ]
          : []),
        ...(context?.can_general
          ? [
              {
                label: "CRM Geral",
                href: "/crm",
                icon: "briefcase" as const,
              },
            ]
          : []),
      ];

  function changeTheme() {
    const nextDarkTheme = !darkTheme;

    try {
      localStorage.setItem("tema", nextDarkTheme ? "escuro" : "claro");
    } catch {
      // The visual preference still applies for this page.
    }

    if (nextDarkTheme) {
      document.documentElement.setAttribute("data-tema", "escuro");
    } else {
      document.documentElement.removeAttribute("data-tema");
    }

    window.dispatchEvent(new Event(PORTAL_THEME_EVENT));
  }

  function closeMobileMenu() {
    setMobileMenuOpen(false);
  }

  const initial = account?.name.trim().charAt(0).toLocaleUpperCase("pt-BR") || "U";

  return (
    <div
      className="crm-portal-shell"
      data-brand={company?.slug ?? "grupo"}
      data-theme={darkTheme ? "dark" : "light"}
      style={themeStyle}
    >
      <a className="crm-skip-link" href="#crm-main">
        Pular para o conteúdo
      </a>

      <header className="crm-portal-header">
        <div className="crm-portal-header__inner">
          <a
            aria-label={name + " — Portal Grupo Capuzzo"}
            className="crm-portal-brand"
            href={brandHref}
          >
            {brandImage ? (
              company ? (
                <span className="crm-portal-brand__logo">
                  <Image alt="" height={38} src={brandImage} width={38} />
                </span>
              ) : (
                <Image
                  alt="Grupo Capuzzo"
                  className="crm-portal-brand__wordmark"
                  height={40}
                  src={brandImage}
                  width={190}
                />
              )
            ) : (
              <span aria-hidden="true" className="crm-portal-brand__mark">
                {name.charAt(0).toLocaleUpperCase("pt-BR")}
              </span>
            )}
            {company || !general ? (
              <span className="crm-portal-brand__copy">
                <strong className="crm-portal-brand__title">{name}</strong>
                <small>Grupo Capuzzo</small>
              </span>
            ) : null}
          </a>

          <button
            aria-controls="crm-portal-navigation"
            aria-expanded={mobileMenuOpen}
            aria-label={
              mobileMenuOpen ? "Fechar navegação" : "Abrir navegação"
            }
            className="crm-portal-menu-button"
            id="crm-portal-menu-button"
            onClick={() => setMobileMenuOpen((open) => !open)}
            onKeyDown={(event) => {
              if (event.key === "Escape" && mobileMenuOpen) closeMobileMenu();
            }}
            type="button"
          >
            <Icon
              className="crm-portal-icon"
              name={mobileMenuOpen ? "close" : "menu"}
            />
            <span>{mobileMenuOpen ? "Fechar menu" : "Menu"}</span>
          </button>

          <nav
            aria-label="Navegação do portal"
            className="crm-portal-nav"
            data-open={mobileMenuOpen}
            id="crm-portal-navigation"
            onKeyDown={(event) => {
              if (event.key === "Escape" && mobileMenuOpen) {
                closeMobileMenu();
                document.getElementById("crm-portal-menu-button")?.focus();
              }
            }}
          >
            {navItems.map((item) => (
              <PortalNavLink
                item={item}
                key={item.label}
                onNavigate={closeMobileMenu}
              />
            ))}

            <button
              aria-label={
                darkTheme ? "Ativar tema claro" : "Ativar tema escuro"
              }
              className="crm-portal-theme"
              onClick={changeTheme}
              title={darkTheme ? "Tema claro" : "Tema escuro"}
              type="button"
            >
              <Icon
                className="crm-portal-icon"
                name={darkTheme ? "sun" : "moon"}
              />
              <span>Tema</span>
            </button>

            <details className="crm-portal-user">
              <summary aria-label="Abrir opções da conta">
                <span className="crm-portal-user__who">
                  <strong>{account?.name ?? "Minha conta"}</strong>
                  <small>Conta do portal</small>
                </span>
                <span aria-hidden="true" className="crm-portal-user__avatar">
                  {initial}
                </span>
                <Icon className="crm-portal-user__expand" name="expand" />
              </summary>
              <div className="crm-portal-user__menu">
                {account?.email ? (
                  <p className="crm-portal-user__email">{account.email}</p>
                ) : null}
                <form action="/auth/signout" method="post">
                  <button type="submit">
                    <Icon className="crm-portal-icon" name="user" />
                    Sair do portal
                  </button>
                </form>
              </div>
            </details>
          </nav>
        </div>
      </header>

      <main className="crm-portal-main" id="crm-main">
        {children}
      </main>
    </div>
  );
}
