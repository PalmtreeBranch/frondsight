"use client";
import { useEffect } from "react";
import { keepOverview, type KeptOverview } from "@/lib/push/client.ts";

/** Stands on the overview, and hands its sums to the page that shows without a network. No ids and no names of accounts. */
export function KeepOverview(overview: KeptOverview) {
  const said = JSON.stringify(overview);
  useEffect(() => { keepOverview(JSON.parse(said)).catch(() => {}); }, [said]);
  return null;
}
