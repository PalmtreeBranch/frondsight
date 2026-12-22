import { AuthLayout } from "@/components/app/auth-layout";
import Link from "next/link";
import { ui } from "@/components/app/ui";
export default function NotFound() {
  return <AuthLayout><div><h1>Page not found</h1><p className={ui.lead}>It may have been removed, or the address is wrong.</p></div><Link href="/" className={ui.link}>Go to the overview</Link></AuthLayout>;
}
