"use client";
import { useEffect, useRef, type ReactNode } from "react";
import styles from "./docs.module.css";

/** All chapters beside the text. The list is longer than most screens, so it opens where the page stands that somebody reads. As long as the head of the page is above it, its end lies below the window, also for somebody who came in further down and scrolls up. */
export function Tree({ children }: { children: ReactNode }) {
  const list = useRef<HTMLElement>(null);
  useEffect(() => {
    const box = list.current, at = box?.querySelector<HTMLElement>("[aria-current]"); if (!box || !at) return;
    const seen = Math.min(box.clientHeight - parseFloat(getComputedStyle(box).paddingBottom), innerHeight - box.getBoundingClientRect().top);
    if (at.offsetTop + at.offsetHeight > seen) box.scrollTop = at.offsetTop - seen / 3;
  }, []);
  return <nav ref={list} className={styles.tree} aria-label="All chapters">{children}</nav>;
}
