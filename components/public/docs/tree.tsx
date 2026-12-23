"use client";
import { useEffect, useRef, type ReactNode } from "react";
import styles from "./docs.module.css";

/** All chapters beside the text. The list is longer than most screens, so it opens where the page stands that somebody reads. */
export function Tree({ children }: { children: ReactNode }) {
  const list = useRef<HTMLElement>(null);
  useEffect(() => { const box = list.current, at = box?.querySelector<HTMLElement>("[aria-current]"); if (box && at && at.offsetTop + at.offsetHeight > box.clientHeight) box.scrollTop = at.offsetTop - box.clientHeight / 3; }, []);
  return <nav ref={list} className={styles.tree} aria-label="All chapters">{children}</nav>;
}
