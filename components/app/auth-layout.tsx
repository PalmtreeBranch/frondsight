import type { ReactNode } from "react";
import { Mark } from "./mark";
import { ui } from "./ui";
export const AuthLayout = ({ children }: { children: ReactNode }) => <div className={ui.auth}>
  <div className={ui.field}><span className={ui.brand}><Mark field size={24} />FrondSight</span><Mark field size={320} /><p className={ui.fieldText}>See what makes your product grow</p></div>
  <main className={ui.authMain}><div className={ui.authBox}>{children}</div></main>
</div>;
