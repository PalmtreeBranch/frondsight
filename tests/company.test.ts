import { afterAll, afterEach, beforeEach, expect, it } from "vitest";
import { acceptedTexts, agreementsOf, saveCompany } from "../lib/workspace/company.ts";
import { hostedOn, insert, reset, stop, workspaceIn } from "./helpers.ts";

let off = () => {};
beforeEach(async () => { await reset(); off = hostedOn(); });
afterEach(() => off());
afterAll(stop);
const acceptedBy = "jo@example.com", acme = { company: "Acme", country: "Sweden", acceptedBy };

it("keeps every version of who the customer is, with what was accepted, and no more than ten", async () => {
  const id = await workspaceIn("ended"), other = await workspaceIn("ended"), { id: first } = await insert("agreements", { workspace_id: id, company: "Acme", country: "Sweden", accepted_by: acceptedBy, terms: "The first terms", dpa: "x", accepted_at: new Date("2026-01-01T00:00:00Z") });
  await saveCompany(id, acme); expect(await agreementsOf(id)).toHaveLength(1);
  await saveCompany(id, { ...acme, address: "Street 1", acceptedBy: "sam@example.com" });
  await saveCompany(id, { ...acme, company: " Acme ", address: "Street 1" }); const [now, before, ...more] = await agreementsOf(id);
  expect(more).toEqual([]); expect(before.id).toBe(first); expect(now).toEqual({ id: now.id, company: "Acme", country: "Sweden", address: "Street 1", company_number: null, accepted_by: "sam@example.com", accepted_at: expect.any(Date) });
  expect((await acceptedTexts(id, first))?.terms).toBe("The first terms"); expect((await acceptedTexts(id, now.id))?.dpa).toContain("Street 1");
  // One of somebody else is as unknown as one that never was.
  for (const unknown of [await acceptedTexts(other, first), await acceptedTexts(id, crypto.randomUUID()), await acceptedTexts(id, "x"), await acceptedTexts(id, null as never)]) expect(unknown).toBeUndefined();
  const tried = await Promise.allSettled(Array.from({ length: 14 }, (_, i) => saveCompany(id, { ...acme, company: `Acme ${i}` })));
  expect(await agreementsOf(id)).toHaveLength(10); expect(tried.filter(one => one.status === "rejected").map(one => (one as PromiseRejectedResult).reason.message)).toEqual(Array(6).fill("These details have been changed 9 times. Write to support@example.com to change them again."));
  expect(await agreementsOf(other)).toEqual([]);
});
it("takes a country from the list, or the one that stands there already", async () => {
  const id = await workspaceIn("active"); await expect(saveCompany(id, { ...acme, country: "Atlantis" })).rejects.toThrow("Choose the country of your company."); expect(await agreementsOf(id)).toEqual([]);
  await insert("agreements", { workspace_id: id, company: "Acme", country: "Atlantis", accepted_by: acceptedBy, terms: "x", dpa: "x", accepted_at: new Date("2026-01-01T00:00:00Z") });
  await saveCompany(id, { ...acme, country: "Atlantis", number: "12" }); await saveCompany(id, acme); expect((await agreementsOf(id)).map(one => [one.country, one.company_number])).toEqual([["Sweden", null], ["Atlantis", "12"], ["Atlantis", null]]);
});
