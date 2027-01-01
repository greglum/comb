import type { SVGProps } from "react";

export function CombIcon({ width = 24, height = 24, ...props }: SVGProps<SVGSVGElement>) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={width}
      height={height}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      data-comb-icon=""
      {...props}
    >
      {/* Dimmed as one group, so the strokes do not darken where they cross. */}
      <g opacity="0.75">
        <path d="M6 8.25H19M6 15.75H19" strokeWidth="1.5" />
        <path d="M19 4.5H11.5C7 4.5 5 8 5 12s2 7.5 6.5 7.5H19" strokeWidth="2.6" />
      </g>
      <path d="M6 12H19" strokeWidth="2.2" />
    </svg>
  );
}
