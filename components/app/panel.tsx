"use client";
import type { ComponentProps } from "react";
import { PopoverContent } from "@/components/arc/popover/popover";
import styles from "./panel.module.css";
import { cx, ui } from "./ui";

/** The class of what stands in a panel. */
export const pop = cx(ui.pop, styles.pop);
/** In the middle of a small screen neither the room above a button nor that below it holds a menu, so there the panel may lie over the button. */
const small = () => typeof window !== "undefined" && window.matchMedia("(max-width: 640px), (max-height: 640px)").matches;
/** The panel of a popover that fits every screen. */
export const Panel = ({ className, ...props }: ComponentProps<typeof PopoverContent>) => <PopoverContent {...props} collisionStrategy={small() ? "shift" : "flip"} className={cx(styles.panel, className)} />;
