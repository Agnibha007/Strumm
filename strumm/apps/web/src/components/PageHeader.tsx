/** Slim page title: a mono `[ 01 / SEARCH ]` marker, one line of heading, optional action. */
export default function PageHeader({
  index,
  label,
  title,
  children,
}: {
  index: string;
  label: string;
  title: React.ReactNode;
  children?: React.ReactNode;
}) {
  return (
    <header className="flex flex-wrap items-end justify-between gap-4 border-b border-border pb-5">
      <div>
        <p aria-hidden="true" className="text-[11px] uppercase tracking-[0.25em] text-muted [font-family:var(--font-display)]">
          [ {index} / {label} ]
        </p>
        <h1 className="reform-heading-xl text-text mt-3">{title}</h1>
      </div>
      {children}
    </header>
  );
}
