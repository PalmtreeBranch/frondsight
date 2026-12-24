/** One plain address. The signs that make a list, a comment or a name out of it in a mail header are refused, or a mail could go to somebody else. */
export function checkEmail(value: unknown): string {
  // Without the signs that nobody sees, which come along when an address is copied. The database leaves a zero byte out, and a mail server can stop reading at it, so a link for one account would go to somebody else.
  const email = String(value ?? "").replace(/(?!\s)\p{C}/gu, "").trim().toLowerCase();
  if (!/^[^\s@,;:<>()[\]\\"]+@[^\s@,;:<>()[\]\\"]+\.[^\s@,;:<>()[\]\\".]+$/.test(email) || email.length > 200) throw new Error("Write a complete email address.");
  return email;
}
/** The mailbox behind an address: many mail servers bring jo+anything@example.com to jo. For limits and trials, never to tell two accounts apart. */
export const mailKey = (email: string) => email.trim().toLowerCase().replace(/\+[^@]*@/, "@");
export function checkPassword(value: unknown): string {
  const password = String(value ?? "");
  if (password.length < 10) throw new Error("Use at least 10 characters for the password.");
  if (password.length > 200) throw new Error("Use at most 200 characters for the password.");
  return password;
}

/** A path on this install, or nothing. It keeps a crafted sign-in link from sending people to another site. */
export function ownPath(value: unknown): string | undefined {
  const path = String(value ?? "");
  if (!path.startsWith("/") || path.length > 4_000) return undefined;
  // "/a/..//b.example" is a path here, and once it is written out its beginning is the name of a host.
  try { const url = new URL(path, "http://own.invalid"); return url.origin === "http://own.invalid" && !url.pathname.startsWith("//") ? url.pathname + url.search : undefined; } catch { return undefined; }
}
export const signInPath = (from: string | null | undefined) => { const path = ownPath(from); return path && path !== "/" ? `/login?next=${encodeURIComponent(path)}` : "/login"; };
