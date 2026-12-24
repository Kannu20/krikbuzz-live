import type { KeyboardEvent, ReactNode } from 'react';

interface Props { name: string; tabs: { id: string; label: string }[]; value: string; onChange: (id: string) => void; bottom?: boolean; children: ReactNode }

/** Accessible tabs: arrow keys, Home and End move between them, as screen-reader users expect. */
export function Tabs({ name, tabs, value, onChange, bottom, children }: Props) {
  function onKey(e: KeyboardEvent<HTMLDivElement>) {
    const at = tabs.findIndex((t) => t.id === value);
    const to = { ArrowRight: (at + 1) % tabs.length, ArrowLeft: (at - 1 + tabs.length) % tabs.length, Home: 0, End: tabs.length - 1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    onChange(tabs[to]!.id);
    e.currentTarget.querySelectorAll<HTMLButtonElement>('[role=tab]')[to]!.focus();
  }
  return (
    <>
      <div className={bottom ? 'tabs bottom' : 'tabs'} role="tablist" aria-label={name} onKeyDown={onKey}>
        {tabs.map((t) => (
          <button key={t.id} id={`tab-${t.id}`} role="tab" aria-selected={t.id === value} aria-controls={`panel-${t.id}`} tabIndex={t.id === value ? 0 : -1}
            onClick={() => { onChange(t.id); if (bottom) scrollTo(0, 0); }}>{t.label}</button>
        ))}
      </div>
      <section key={value} id={`panel-${value}`} role="tabpanel" aria-labelledby={`tab-${value}`} className="panel">{children}</section>
    </>
  );
}
