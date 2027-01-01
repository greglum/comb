import type { ReactNode } from "react";

import { cn } from "../../lib/utils";

/**
 * One panel of the home cockpit, on the bare canvas: the deck around it draws the hairlines. Its
 * header and footer stay put while its list scrolls. It is a container of its own, so rows size to
 * the panel and name `/cockpit` to follow the whole pane.
 */
export function BentoCard({
  title,
  lead,
  count,
  aside,
  footer,
  className,
  children,
}: {
  readonly title: string;
  readonly lead?: ReactNode;
  readonly count?: ReactNode;
  readonly aside?: ReactNode;
  readonly footer?: ReactNode;
  readonly className?: string | undefined;
  readonly children: ReactNode;
}) {
  return (
    <section
      aria-label={title}
      data-comb-panel=""
      className={cn("@container flex min-h-0 min-w-0 flex-col overflow-hidden", className)}
    >
      <div className="flex min-h-8 shrink-0 items-center justify-between gap-2 px-2 pb-2">
        <div className="flex min-w-0 items-center gap-2">
          {lead}
          <h2 className="text-sm font-medium whitespace-nowrap text-foreground">{title}</h2>
          {count}
        </div>
        {aside}
      </div>
      {/* Positioned, or the screen reader text in rows out of sight would stretch the page. */}
      <div className="relative max-h-[340px] min-h-0 flex-1 overflow-y-auto overscroll-contain pt-1 pb-2 @[700px]/cockpit:max-h-none">
        {children}
      </div>
      {footer === undefined ? null : (
        <div className="flex shrink-0 items-center justify-end px-2 pt-2">{footer}</div>
      )}
    </section>
  );
}
