"use client";
import { CopyButton } from "@/components/arc/copy-button/copy-button";
import styles from "./docs.module.css";
/** Without scripts it cannot work, so it is not there. */
export const Copy = ({ value }: { value: string }) => <span className={styles.copy}><CopyButton value={value} label="Copy these lines" variant="plain" iconOnly /></span>;
