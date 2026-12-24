import type { Metadata } from "next";
import { ReleasePage, releaseMetadata } from "@/components/public/docs/news";

type Props = { params: Promise<{ version: string }> };
export const generateMetadata = async ({ params }: Props): Promise<Metadata> => releaseMetadata((await params).version);
export default async function News({ params }: Props) { return <ReleasePage version={(await params).version} />; }
