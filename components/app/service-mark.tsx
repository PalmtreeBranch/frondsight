import type { CSSProperties } from "react";
import { paint } from "@/lib/colors.ts";
import type { ServiceLook } from "@/lib/services.ts";
import styles from "./service-mark.module.css";

/** A letter on a colour, for the place that sent somebody. It says nothing that the name beside it does not say, so nobody has it read out. The page works out the look with `serviceLook`, and the long list of names stays on the server. */
export const ServiceMark = ({ look: { letter, color }, size = 18 }: { look: ServiceLook; size?: number }) => <span className={styles.mark} style={{ "--mark": `${size}px`, "--paint": paint(color) } as CSSProperties} aria-hidden="true">{letter}</span>;
