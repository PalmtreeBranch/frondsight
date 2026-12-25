import type { ComponentProps, CSSProperties } from "react";
import { Icon } from "@/components/arc/lib/icons";

export interface GlyphProps {
  size?: number | string;
  strokeWidth?: number | string;
  className?: string;
  style?: CSSProperties;
  fill?: string;
  "aria-label"?: string;
}

/** Wraps a Hugeicons glyph so navigation menus and buttons can render it with consistent sizing. */
export function glyph(icon: ComponentProps<typeof Icon>["icon"]) {
  return function BoundGlyph({ size = 16, className, style, fill, "aria-label": label, ...rest }: GlyphProps) {
    const px = Number(size);
    const width = px <= 14 ? 14 : px <= 16 ? 16 : px <= 18 ? 18 : 20;
    const hasExtra = Boolean(style || fill || label || Object.keys(rest).some(key => key.startsWith("data-")));
    if (!hasExtra) return <Icon icon={icon} size={width} className={className} />;
    return (
      <span
        {...rest}
        className={className}
        style={{ display: "inline-flex", alignItems: "center", fill, ...style }}
        role={label ? "img" : undefined}
        aria-label={label}
      >
        <Icon icon={icon} size={width} />
      </span>
    );
  };
}
