import { DocsIndex, docsIndexMetadata } from "@/components/public/docs";

export const dynamic = "force-dynamic";
export const generateMetadata = () => docsIndexMetadata();
export default function DocsPage() { return <DocsIndex />; }
