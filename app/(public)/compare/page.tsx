import type { Metadata } from "next";
import { ShelfPage, shelfMetadata } from "@/components/public/guides/pages";

export const generateMetadata = (): Metadata => shelfMetadata("compare");
export default function Comparisons() { return <ShelfPage name="compare" />; }
