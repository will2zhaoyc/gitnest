import type { CSSProperties, ReactElement } from "react";

interface IconProps {
  name: IconName;
  size?: number;
  className?: string;
  style?: CSSProperties;
}

export type IconName =
  | "commit"
  | "log"
  | "branch"
  | "stash"
  | "terminal"
  | "refresh"
  | "fetch"
  | "pull"
  | "push"
  | "chevron-down"
  | "chevron-right"
  | "close"
  | "check"
  | "folder"
  | "warning"
  | "dot";

const paths: Record<IconName, ReactElement> = {
  commit: (
    <>
      <circle cx="12" cy="12" r="3.2" />
      <path d="M12 2.5v6.3M12 15.2v6.3" />
    </>
  ),
  log: (
    <>
      <circle cx="6.5" cy="5" r="2.2" />
      <circle cx="6.5" cy="19" r="2.2" />
      <circle cx="17.5" cy="12" r="2.2" />
      <path d="M6.5 7.2v9.6M6.5 12h3.2a4 4 0 0 0 4-4V7c0-1.1.9-2 2-2h.3" />
      <path d="M13.5 14.3c.5 1.4 1.8 2.4 3.4 2.4h.3" />
    </>
  ),
  branch: (
    <>
      <circle cx="6.5" cy="5" r="2.2" />
      <circle cx="6.5" cy="19" r="2.2" />
      <circle cx="17.5" cy="8" r="2.2" />
      <path d="M6.5 7.2v9.6M17.5 10.2v1.3c0 2.1-1.7 3.8-3.8 3.8H6.5" />
    </>
  ),
  stash: (
    <>
      <path d="M3.5 8.5h17v10.5a1.5 1.5 0 0 1-1.5 1.5H5a1.5 1.5 0 0 1-1.5-1.5V8.5Z" />
      <path d="M2.5 4.5h19v4h-19zM9 12.5h6" />
    </>
  ),
  terminal: (
    <>
      <rect x="2.5" y="4" width="19" height="16" rx="2.4" />
      <path d="m7 9.5 3.2 2.8L7 15.1M12.8 15.2h4.2" />
    </>
  ),
  refresh: (
    <>
      <path d="M20 12a8 8 0 1 1-2.4-5.7" />
      <path d="M20 4.5V9h-4.5" />
    </>
  ),
  fetch: (
    <>
      <path d="M12 3.5v11M7.5 10.5 12 15l4.5-4.5" />
      <path d="M4 17.5v1.2A1.8 1.8 0 0 0 5.8 20.5h12.4A1.8 1.8 0 0 0 20 18.7v-1.2" />
    </>
  ),
  pull: (
    <>
      <path d="M12 3.5v11M7.5 10.5 12 15l4.5-4.5" />
      <path d="M4 20h16" />
    </>
  ),
  push: (
    <>
      <path d="M12 15.5v-11M7.5 8.5 12 4l4.5 4.5" />
      <path d="M4 20h16" />
    </>
  ),
  "chevron-down": <path d="m6 9 6 6 6-6" />,
  "chevron-right": <path d="m9 6 6 6-6 6" />,
  close: <path d="M6 6l12 12M18 6 6 18" />,
  check: <path d="m4.5 12.5 5 5 10-11" />,
  folder: (
    <path d="M3.5 7.2A1.7 1.7 0 0 1 5.2 5.5h4l2 2.2h7.6a1.7 1.7 0 0 1 1.7 1.7v7.9a1.7 1.7 0 0 1-1.7 1.7H5.2a1.7 1.7 0 0 1-1.7-1.7V7.2Z" />
  ),
  warning: (
    <>
      <path d="M12 3.5 22 20H2L12 3.5Z" />
      <path d="M12 9.5v4.8M12 17.2v.3" />
    </>
  ),
  dot: <circle cx="12" cy="12" r="4" fill="currentColor" stroke="none" />,
};

export function Icon({ name, size = 16, className, style }: IconProps) {
  return (
    <svg
      className={className}
      style={style}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.7}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {paths[name]}
    </svg>
  );
}
