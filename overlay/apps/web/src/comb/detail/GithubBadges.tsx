/* oxlint-disable t3code/no-untranslated-copy -- a personal overlay, in English only */
import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import { cn } from "../../lib/utils";
import {
  formatCount,
  type GithubBadgeId,
  type GithubBadgeProgress,
  type GithubProfileStats,
  isStreakCapped,
  resolveGithubBadges,
} from "./githubProfile";

const TIER_TICKS = [1, 2, 3, 4] as const;

/** Line art on a 20 by 20 grid. */
const GLYPHS: Readonly<Record<GithubBadgeId, string>> = {
  // Three rising strokes.
  "streak-flame": "M4 16.5V12M10 16.5V8M16 16.5V3.5",
  // Two offset open rectangles.
  "multi-repo-voyager": "M12.5 3.5H3.5V12.5M7.5 16.5H16.5V7.5H7.5V12.5",
  // Branches converging into one stroke.
  "pr-shipper": "M4 3.5V6.5L10 11.5L16 6.5V3.5M10 3.5V17",
  // A check inside two corner brackets.
  "code-reviewer": "M7 3.5H3.5V7M13 16.5H16.5V13M6.5 10.5L9 13L13.5 7.5",
  // An outward diagonal crossing a boundary.
  "open-source-crafter": "M9 3.5H3.5V16.5H16.5V11M9 11L16.5 3.5M12 3.5H16.5V8",
  // A flag on a short baseline.
  "first-merge": "M6.5 16.5V3.5H15L12.5 7L15 10.5H6.5M3.5 16.5H9.5",
};

const glyphInk = ({ tier, next }: GithubBadgeProgress) =>
  tier === null
    ? "text-muted-foreground"
    : next === null
      ? "text-foreground"
      : "text-(--comb-action-ink)";

function CraftMark({ badge }: { readonly badge: GithubBadgeProgress }) {
  const heading = `${badge.name} · ${badge.tierLabel}`;
  const context = badge.context === null ? [] : [badge.context];
  return (
    <li className="flex">
      <SharedTooltipTrigger
        side="top"
        label={
          <span className="flex flex-col">
            <span className="font-medium">{heading}</span>
            {[...badge.details, ...context].map((line) => (
              <span key={line} className="tabular-nums">
                {line}
              </span>
            ))}
          </span>
        }
        render={
          <span
            role="img"
            aria-label={[heading, ...badge.spokenDetails, ...context].join(". ")}
            tabIndex={0}
            data-level={badge.level}
            className="flex flex-col items-center gap-0.5 rounded-sm px-1 pb-px outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
          />
        }
      >
        <svg
          aria-hidden
          viewBox="0 0 20 20"
          fill="none"
          stroke="currentColor"
          strokeWidth={1.5}
          strokeLinecap="square"
          className={cn("size-3.5", glyphInk(badge))}
        >
          <path d={GLYPHS[badge.id]} />
        </svg>
        <span aria-hidden className="flex gap-px">
          {TIER_TICKS.map((tick) => (
            <span
              key={tick}
              className={cn(
                "size-[3px]",
                tick <= badge.level ? "bg-(--comb-action-ink)" : "bg-foreground/15",
              )}
            />
          ))}
        </span>
      </SharedTooltipTrigger>
    </li>
  );
}

/** The current streak and the six craft marks, in one row. */
export function GithubCraftRow({ stats }: { readonly stats: GithubProfileStats }) {
  const { currentStreak } = stats;
  return (
    <div className="flex h-6 items-center justify-between gap-3">
      <p className="shrink-0 text-xs text-muted-foreground tabular-nums">
        {formatCount(currentStreak)}
        {isStreakCapped(currentStreak) ? "+" : ""}d streak
      </p>
      <ul aria-label="Badges" className="flex items-center gap-1.5 @[320px]:gap-2">
        {resolveGithubBadges(stats).map((badge) => (
          <CraftMark key={badge.id} badge={badge} />
        ))}
      </ul>
    </div>
  );
}
