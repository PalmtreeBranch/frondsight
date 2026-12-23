import { Section } from "@/components/app/ui";
import { ago } from "@/lib/format.ts";
import { listDevices } from "@/lib/push/devices.ts";
import { pushKey, pushProblem } from "@/lib/push/send.ts";
import { DeviceList } from "./device-list";

/** The phones and browsers of whoever is signed in. They get the alerts of every site that writes to this person. `runs` is whoever can do something about the server. */
export async function Devices({ member, runs }: { member: { id: string }; runs: boolean }) {
  const problem = pushProblem(), devices = await listDevices(member.id), now = Date.now();
  if (problem && !runs && !devices.length) return null;
  return <Section title="Messages on your devices" hint="Alerts arrive as a message on a phone or in a browser, from every site that sends you its alerts by mail. No account is named there, because others can see the screen.">
    <DeviceList problem={problem} pushKey={problem ? "" : pushKey()} person={member.id} devices={devices.map(({ id, name, short, okAt, failedSince }) => ({ id, name, short, last: failedSince ? `Nothing has arrived since ${ago(failedSince, now).toLowerCase()}` : okAt ? `Last message: ${ago(okAt, now).toLowerCase()}` : "No message yet" }))} />
  </Section>;
}
