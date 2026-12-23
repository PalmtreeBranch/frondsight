import { LegalPage, legalMetadata } from "@/components/public/legal";

export const dynamic = "force-dynamic";
export const generateMetadata = () => legalMetadata("dpa");
export default function AgreementPage() { return <LegalPage name="dpa" />; }
