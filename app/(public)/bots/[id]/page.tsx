import type { Metadata } from "next";
import { botMetadata, BotPage } from "@/components/public/bots/pages";

type Props = { params: Promise<{ id: string }> };
export const generateMetadata = async ({ params }: Props): Promise<Metadata> => botMetadata((await params).id);
export default async function Bot({ params }: Props) { return <BotPage id={(await params).id} />; }
