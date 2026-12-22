/* Arc Pro component. Licensed separately from the rest of this repository. See components/arc-pro/LICENSE.md. */
import type { ComponentProps, CSSProperties } from "react";
import { Icon } from "@/components/arc/lib/icons";

type GlyphProps = {
  size?: number | string;
  strokeWidth?: number | string;
  className?: string;
  style?: CSSProperties;
  fill?: string;
  "aria-label"?: string;
};

/** Bind Hugeicons artwork once for the shell's component slots and screen menus.
 * Icon owns the stroke. Only labelled or styled marks need a wrapper. */
export function glyph(icon: ComponentProps<typeof Icon>["icon"]) {
  return function ScreenGlyph({ size = 16, className, style, fill, "aria-label": label, ...attrs }: GlyphProps) {
    const px = Number(size);
    const width = px <= 14 ? 14 : px <= 16 ? 16 : px <= 18 ? 18 : 20;
    if (!style && !fill && !label && !Object.keys(attrs).some(key => key.startsWith("data-"))) {
      return <Icon icon={icon} size={width} className={className} />;
    }
    return <span {...attrs} className={className} style={{ display: "inline-flex", fill, ...style }} role={label ? "img" : undefined} aria-label={label}>
      <Icon icon={icon} size={width} />
    </span>;
  };
}
