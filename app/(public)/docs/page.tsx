import type { Metadata } from "next";
import { publicMetadata } from "@/components/public/metadata.ts";
import { DocsHome } from "@/components/public/docs/page";

export const generateMetadata = (): Metadata => publicMetadata("/docs", "Documentation", "How to put FrondSight into a product, what its figures mean, how to ask for them from a program, and how to run it yourself.");
export default DocsHome;
