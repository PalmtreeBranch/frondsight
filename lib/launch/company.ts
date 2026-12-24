import { hostedProblems, supportEmail } from "../operator.ts";
import { type Found } from "./found.ts";
import { takesMail, type Where } from "./names.ts";

/** How the VAT numbers of each country look, after its two letters. This says nothing about whether somebody has the number. */
const FORMS: Record<string, [form: RegExp, example: string]> = {
  AT: [/U\d{8}/, "ATU12345678"], BE: [/[01]\d{9}/, "BE0123456789"], BG: [/\d{9,10}/, "BG123456789"], CY: [/\d{8}[A-Z]/, "CY12345678X"], CZ: [/\d{8,10}/, "CZ12345678"], DE: [/\d{9}/, "DE123456789"], DK: [/\d{8}/, "DK12345678"],
  EE: [/\d{9}/, "EE123456789"], EL: [/\d{9}/, "EL123456789"], ES: [/[A-Z\d]\d{7}[A-Z\d]/, "ESX1234567X"], FI: [/\d{8}/, "FI12345678"], FR: [/[A-Z\d]{2}\d{9}/, "FRXX123456789"], HR: [/\d{11}/, "HR12345678901"], HU: [/\d{8}/, "HU12345678"],
  IE: [/\d{7}[A-W][A-I]?|\d[A-Z+*]\d{5}[A-W]/, "IE1234567FA"], IT: [/\d{11}/, "IT12345678901"], LT: [/\d{9}|\d{12}/, "LT123456789"], LU: [/\d{8}/, "LU12345678"], LV: [/\d{11}/, "LV12345678901"], MT: [/\d{8}/, "MT12345678"], NL: [/\d{9}B\d{2}/, "NL123456789B01"],
  PL: [/\d{10}/, "PL1234567890"], PT: [/\d{9}/, "PT123456789"], RO: [/\d{2,10}/, "RO1234567890"], SE: [/\d{10}01/, "SE123456789001"], SI: [/\d{8}/, "SI12345678"], SK: [/\d{10}/, "SK1234567890"],
  XI: [/\d{9}|\d{12}/, "XI123456789"], GB: [/\d{9}|\d{12}/, "GB123456789"], NO: [/\d{9}MVA/, "NO123456789MVA"], CH: [/E\d{9}(MWST|TVA|IVA)/, "CHE123456789MWST"],
};
/** What is wrong with the form of a VAT number, or nothing. Of a country that is not in the list, nobody knows it here. */
export function vatProblem(given: string): string | undefined {
  const number = given.toUpperCase().replace(/[\s.-]/g, "");
  if (number === "NONE") return undefined;
  if (/^GR\d/.test(number)) return `A VAT number from Greece starts with EL: EL${number.slice(2)}`;
  if (!/^[A-Z]{2}/.test(number)) return `A VAT number starts with the two letters of its country, as in ${FORMS.DE[1]}. This one is "${given}".`;
  const known = FORMS[number.slice(0, 2)];
  if (known && !new RegExp(`^(?:${known[0].source})$`).test(number.slice(2))) return `A VAT number that starts with ${number.slice(0, 2)} looks like ${known[1]}. This one is "${given}".`;
}

/** The settings that stand in the terms and in the agreement about data, so they have to be whole and written so that others understand them. */
export async function tryCompany(where?: Where): Promise<Found> {
  const text: string[] = [], ask: string[] = [], vat = vatProblem(process.env.OPERATOR_VAT ?? ""), support = supportEmail();
  for (const problem of hostedProblems()) { const name = /\b(OPERATOR_[A-Z]+|SUPPORT_EMAIL|DATA_REGION|SUBPROCESSORS|BACKUP_DAYS)\b/.exec(problem)?.[1]; if (name) { text.push(problem); ask.push(name); } }
  if (process.env.OPERATOR_VAT?.trim() && vat) { text.push(vat); ask.push("OPERATOR_VAT"); }
  if (support) { const mail = await takesMail(support, where); if (!mail.fine) { text.push(...mail.text); ask.push("SUPPORT_EMAIL"); } }
  return text.length ? { fine: false, text, ask } : { fine: true, text: [`The terms name ${process.env.OPERATOR_NAME?.trim()}, and customers write to ${support}.`] };
}
