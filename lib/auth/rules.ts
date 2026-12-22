export function checkEmail(value: unknown): string {
  const email = String(value ?? "").trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 200) throw new Error("Write a complete email address.");
  return email;
}
export function checkPassword(value: unknown): string {
  const password = String(value ?? "");
  if (password.length < 10) throw new Error("Use at least 10 characters for the password.");
  if (password.length > 200) throw new Error("Use at most 200 characters for the password.");
  return password;
}
