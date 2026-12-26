import { DocPage, docPageMetadata } from "@/components/public/docs";

export const dynamic = "force-dynamic";
export const generateMetadata = async ({ params }: { params: Promise<{ slug: string }> }) => docPageMetadata((await params).slug);
export default async function GuidePage({ params }: { params: Promise<{ slug: string }> }) { return <DocPage slug={(await params).slug} />; }
