"use client";
import { useEffect } from "react";
import { useNews } from "@/components/app/providers";

/** Whoever has this page open knows what is new, so the menu of the app no longer marks it. */
export function SawNews() { const { open } = useNews(); useEffect(open, [open]); return null; }
