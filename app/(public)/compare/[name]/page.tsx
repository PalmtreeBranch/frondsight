import type { Metadata } from "next";
import { pieceMetadata, PiecePage } from "@/components/public/guides/pages";

type Props = { params: Promise<{ name: string }> };
export const generateMetadata = async ({ params }: Props): Promise<Metadata> => pieceMetadata("compare", (await params).name);
export default async function Comparison({ params }: Props) { return <PiecePage name="compare" wanted={(await params).name} />; }
