export function RouteLoading({ label = "Carregando sua área de trabalho…" }: { label?: string }) {
  return (
    <main aria-busy="true" className="route-loading">
      <div className="route-loading__inner">
        <p className="route-loading__status" role="status">
          <span aria-hidden="true" className="route-loading__spinner" />
          {label}
        </p>
        <section aria-hidden="true" className="route-loading__panel">
          <span className="route-loading__line route-loading__line--short" />
          <span className="route-loading__line" />
          <div className="route-loading__grid">
            <span className="route-loading__block" />
            <span className="route-loading__block" />
            <span className="route-loading__block" />
            <span className="route-loading__block" />
            <span className="route-loading__block route-loading__block--wide" />
          </div>
        </section>
      </div>
    </main>
  );
}
