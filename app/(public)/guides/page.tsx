import type { Metadata } from "next";
import { ShelfPage, shelfMetadata } from "@/components/public/guides/pages";

export const generateMetadata = (): Metadata => shelfMetadata("guides");
export default function Guides() { return <ShelfPage name="guides" />; }
