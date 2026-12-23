import { LegalPage, legalMetadata } from "@/components/public/legal";

export const dynamic = "force-dynamic";
export const generateMetadata = () => legalMetadata("privacy");
export default function PrivacyPage() { return <LegalPage name="privacy" />; }
