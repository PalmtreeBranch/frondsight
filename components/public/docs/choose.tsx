import type { ComponentProps } from "react";
import { ArrowDown01Icon } from "@hugeicons/core-free-icons";
import { Icon } from "@/components/arc/lib/icons";
import styles from "./choose.module.css";

/** A list of the browser to choose one from, with the arrow that such a list has in the app. It works without scripts too. */
export const Choose = (props: ComponentProps<"select">) => <span className={styles.choose}><select {...props} className={styles.select} /><Icon icon={ArrowDown01Icon} size={16} /></span>;
