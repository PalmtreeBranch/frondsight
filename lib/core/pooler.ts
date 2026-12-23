/** Whether a host and a port are those of a connection pooler. Hosted ones have it in their name, and the rest usually use one of these ports. The browser uses this too. */
export const isPooler = (host: string, port: string | number): boolean => host.includes("pooler") || ["6543", "6432"].includes(String(port));

/** Whether an address leads to one. Where neither host nor port shows it, the address can say so with ?pgbouncer=true, as other programs want it. */
export function throughPooler(address: string): boolean {
  try { const { hostname, port, searchParams } = new URL(address); return isPooler(hostname, port) || searchParams.get("pgbouncer") === "true"; } catch { return false; }
}
