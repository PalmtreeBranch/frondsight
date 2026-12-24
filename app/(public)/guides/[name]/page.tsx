import type { Metadata } from "next";
import { pieceMetadata, PiecePage } from "@/components/public/guides/pages";

type Props = { params: Promise<{ name: string }> };
export const generateMetadata = async ({ params }: Props): Promise<Metadata> => pieceMetadata("guides", (await params).name);
export default async function Guide({ params }: Props) { return <PiecePage name="guides" wanted={(await params).name} />; }
