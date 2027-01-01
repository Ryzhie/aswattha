// Small 16×16 stroke glyphs used by the thought-stream editor chrome.

import type { ReactNode } from "react";
import { strokeForSize } from "../lib/icons";

function Svg({ children, size = 13 }: { children: ReactNode; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeForSize(size)}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {children}
    </svg>
  );
}

export const BranchGlyph = ({ size = 13 }: { size?: number }) => (
  <Svg size={size}>
    <path d="M4 2.8v4.4a2.4 2.4 0 0 0 2.4 2.4h5.2" />
    <path d="M9.4 7.4 11.8 9.6l-2.4 2.2" />
  </Svg>
);

export const IndentGlyph = ({ size = 13 }: { size?: number }) => (
  <Svg size={size}>
    <path d="M2.6 3.4h10.8M6.6 8h6.8M2.6 12.6h10.8" />
    <path d="M2.6 6.2 4.6 8l-2 1.8" />
  </Svg>
);

export const OutdentGlyph = ({ size = 13 }: { size?: number }) => (
  <Svg size={size}>
    <path d="M2.6 3.4h10.8M6.6 8h6.8M2.6 12.6h10.8" />
    <path d="M4.8 6.2 2.8 8l2 1.8" />
  </Svg>
);

export const SplitGlyph = ({ size = 13 }: { size?: number }) => (
  <Svg size={size}>
    <path d="M8 2.4v11.2" />
    <path d="M5.2 5.2 2.6 8l2.6 2.8M10.8 5.2 13.4 8l-2.6 2.8" />
  </Svg>
);

export const CopyGlyph = ({ size = 12 }: { size?: number }) => (
  <Svg size={size}>
    <rect x="5.4" y="5.4" width="7.4" height="7.4" rx="1.5" />
    <path d="M3.2 10.4V4.6a1.4 1.4 0 0 1 1.4-1.4h5.8" />
  </Svg>
);

export const ChevronGlyph = ({ size = 11, dir }: { size?: number; dir: "down" | "right" }) => (
  <Svg size={size}>
    {dir === "down" ? <path d="M3.6 6 8 10.2 12.4 6" /> : <path d="M6 3.6 10.2 8 6 12.4" />}
  </Svg>
);

export const EmbedGlyph = ({ size = 12 }: { size?: number }) => (
  <Svg size={size}>
    <path d="M6.2 4.2 3.4 8l2.8 3.8M9.8 4.2 12.6 8l-2.8 3.8" />
  </Svg>
);

export const TrashGlyph = ({ size = 13 }: { size?: number }) => (
  <Svg size={size}>
    <path d="M3 4.6h10M6.2 4.6V3.2h3.6v1.4M4.4 4.6l.6 8.2h6l.6-8.2" />
  </Svg>
);

export const PlusGlyph = ({ size = 13 }: { size?: number }) => (
  <Svg size={size}>
    <path d="M8 3.2v9.6M3.2 8h9.6" />
  </Svg>
);

export const LinkGlyph = ({ size = 13 }: { size?: number }) => (
  <Svg size={size}>
    <path d="M6.6 9.4a2.8 2.8 0 0 0 4 0l2-2a2.8 2.8 0 0 0-4-4l-1 1" />
    <path d="M9.4 6.6a2.8 2.8 0 0 0-4 0l-2 2a2.8 2.8 0 0 0 4 4l1-1" />
  </Svg>
);
