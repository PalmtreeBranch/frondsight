"use client";
import { useReducedMotion } from "motion/react";
import { RollingTextDigits, useRollDirection } from "@/components/arc/animated-counter/animated-counter";
import { ui } from "@/components/app/ui";
import { count } from "@/lib/format.ts";

/** A number whose digits turn when it changes, in the size of the text around it. */
export function Rolling({ value }: { value: number }) {
  const direction = useRollDirection(value), reduced = !!useReducedMotion(), text = count(value);
  return <><span className={ui.unseen}>{text}</span><span aria-hidden="true"><RollingTextDigits text={text} direction={direction} reduced={reduced} /></span></>;
}
