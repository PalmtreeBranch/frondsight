"use client";
import type { ReactNode } from "react";
import { HelpCircleIcon } from "@hugeicons/core-free-icons";
import { Button } from "@/components/arc/button/button";
import { Icon } from "@/components/arc/lib/icons";
import { Popover, PopoverTrigger } from "@/components/arc/popover/popover";
import { Panel, pop } from "./panel";

/** A question mark behind a word, which says what is meant by it. `label` is what it says without eyes, such as "What is no known visit?" */
export const Explain = ({ label, children }: { label: string; children: ReactNode }) => <Popover>
  <PopoverTrigger asChild><Button variant="ghost" size="sm" iconOnly aria-label={label} title={label}><Icon icon={HelpCircleIcon} /></Button></PopoverTrigger>
  <Panel align="start" aria-label={label}><div className={pop}>{children}</div></Panel>
</Popover>;
