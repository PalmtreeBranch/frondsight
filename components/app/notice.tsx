import type { ReactNode } from "react";
import { Alert, type AlertTone } from "@/components/arc/alert/alert";
import { ui } from "./ui";

/** Something to know that goes across the page, with what can be done about it at its end. Several of them stand in `ui.notices`. */
export const Notice = ({ tone, title, children, action }: { tone?: AlertTone; title: string; children?: ReactNode; action?: ReactNode }) => <div className={ui.notice}><Alert tone={tone} title={title}>{children}</Alert>{action}</div>;
