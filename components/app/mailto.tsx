import { ui } from "./ui";
/** An address to write to, such as the one of whoever runs the service. */
export const Mailto = ({ address }: { address: string }) => <a className={ui.link} href={`mailto:${address}`}>{address}</a>;
