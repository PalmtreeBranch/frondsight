import type { Metadata } from "next";
import { DocsPage, sheetMetadata } from "@/components/public/docs/page";

type Props = { params: Promise<{ path: string[] }> };
export const generateMetadata = async ({ params }: Props): Promise<Metadata> => sheetMetadata((await params).path.join("/"));
export default async function Chapter({ params }: Props) { return <DocsPage path={(await params).path.join("/")} />; }
