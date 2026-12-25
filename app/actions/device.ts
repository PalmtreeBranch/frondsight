"use server";
import { refresh } from "next/cache";
import { headers } from "next/headers";
import { requireMember } from "@/lib/auth/session.ts";
import { guardedIp } from "@/lib/ingest/client.ts";
import { addressGroup, limits } from "@/lib/ingest/ratelimit.ts";
import { addDevice, changeDevice, forgetDevice, removeDevice, renewDevice, testDevice } from "@/lib/push/devices.ts";
import { run } from "./run.ts";

/** The phones and browsers of whoever is signed in. */

export const addThisDevice = async (address: unknown, short: boolean) => run(async () => { const me = await requireMember(), { id } = await addDevice(me.id, { address, short: short === true, userAgent: (await headers()).get("user-agent") }); refresh(); return { id }; });
export const renewThisDevice = async (address: unknown, was?: string) => run(async () => { const me = await requireMember(); return { kept: Boolean(await renewDevice(me.id, { address, was })) }; });
/** Without asking who is signed in: whoever knows this address sits at that browser. */
export const forgetThisDevice = async (endpoint: string) => run(async () => {
  if (!limits.link.allow(addressGroup(guardedIp(await headers())))) throw new Error("Too many tries. Wait a minute and try again.");
  if (typeof endpoint !== "string" || endpoint.length > 2_000 || !endpoint.startsWith("https://")) return;
  await forgetDevice(endpoint);
});
export const saveDevice = async (id: string, form: FormData) => run(async () => { const me = await requireMember(); await changeDevice(me.id, id, { name: form.get("name"), short: form.get("short") === "on" }); refresh(); });
export const takeDeviceAway = async (id: string) => run(async () => { const me = await requireMember(); await removeDevice(me.id, id); refresh(); });
export const tryDevice = async (id: string) => run(async () => { const me = await requireMember(), sent = await testDevice(me.id, id); refresh(); if (sent.state !== "sent") throw new Error(sent.why); });
