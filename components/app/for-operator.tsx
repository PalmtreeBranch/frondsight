import { ui } from "./ui";

/** What to type on the server, for whoever runs the service and comes by before it is ready. All of it stands in the docs too, so a stranger learns nothing. */
export const ForOperator = ({ account }: { /** Only how to get an account. */ account?: boolean }) => <details>
  <summary className={ui.link}>Do you run this service?</summary>
  <div className={ui.stack}>
    {!account && <><p className={ui.hint}>On its server, in the folder deploy/hosted, this says what is still missing and what to do about it:</p><p className={ui.address}><span>./service.sh ready</span></p></>}
    <p className={ui.hint}>{account ? "Nobody has an account here yet. Yours is made on the server, in the folder deploy/hosted:" : "And this makes your own account:"}</p><p className={ui.address}><span>./service.sh account you@example.com</span></p>
  </div>
</details>;
