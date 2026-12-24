import { ForOperator } from "@/components/app/for-operator";
import { hosted } from "@/lib/core/env.ts";
import { hasCustomers } from "@/lib/launch/own.ts";
import { signupOpen } from "@/lib/operator.ts";
import styles from "./shut.module.css";

/** Above every public page while strangers cannot sign up, so that nobody takes this for a service that does not work. */
export async function Shut() {
  if (!hosted() || signupOpen()) return null;
  return <div className={styles.shut}><div>
    <p>{(await hasCustomers()) ? "Nobody new can sign up here at the moment." : "This service is being set up."}</p>
    <ForOperator />
  </div></div>;
}
