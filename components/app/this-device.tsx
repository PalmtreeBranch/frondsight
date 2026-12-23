"use client";
import { useEffect } from "react";
import { renewThisDevice } from "@/app/actions/device";
import { checkOverview, startPush } from "@/lib/push/client.ts";

/** Stands once in the frame around every page. It starts the worker, renews the address of this device, and drops a kept overview that is not for this person. */
export function ThisDevice({ pushKey, person, sites }: { pushKey: string; person: string; sites: string[] }) {
  const all = sites.join(" ");
  useEffect(() => {
    startPush({ key: pushKey, person, renew: async (address, was) => { const answer = await renewThisDevice(address, was); if (!answer.ok) throw new Error(answer.error); return answer.kept; } }).catch(() => { /* The next start tries it again. */ });
    // By itself, so the sums of somebody else go also when the server cannot be asked about the device.
    checkOverview(person, all.split(" ")).catch(() => {});
  }, [pushKey, person, all]);
  return null;
}
