import { AuthLayout } from "@/components/app/auth-layout";
import { ui } from "@/components/app/ui";
/** The same words for a link that ended and for one that never was. */
export default function NotFound() { return <AuthLayout><div><h1>This page is not available</h1><p className={ui.lead}>The link may have ended. Ask whoever sent it to you for a new one.</p></div></AuthLayout>; }
