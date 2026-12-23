import { LegalPage, legalMetadata } from "@/components/public/legal";

export const dynamic = "force-dynamic";
export const generateMetadata = () => legalMetadata("terms");
export default function TermsPage() { return <LegalPage name="terms" />; }
