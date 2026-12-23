"use client";
import { useEffect, useState, useTransition } from "react";
import { addThisDevice, forgetThisDevice } from "@/app/actions/device";
import { Alert } from "@/components/arc/alert/alert";
import { Button } from "@/components/arc/button/button";
import { pushState, turnOff, turnOn } from "@/lib/push/client.ts";
import { ui } from "./ui";

const WORDS = {
  install: "On an iPhone and an iPad, messages need the app. Tap Share in Safari, then Add to Home Screen, and open FrondSight from there.",
  blocked: "This browser does not let FrondSight send messages. Allow them in its settings, then reload the page.",
  never: "This browser cannot get messages. In a private window that is always so.",
};
/** Messages on the device somebody sits at. */
export function DeviceSwitch({ pushKey, person }: { pushKey: string; person: string }) {
  const [state, setState] = useState<Awaited<ReturnType<typeof pushState>>>(), [problem, setProblem] = useState(""), [busy, start] = useTransition();
  useEffect(() => { pushState().then(setState); }, []);
  // Nothing may be waited for before `turnOn`, or Safari does not ask.
  const change = () => start(async () => {
    setProblem("");
    try {
      if (state === "on") await turnOff(forgetThisDevice);
      else await turnOn({ key: pushKey, person, save: async address => { const saved = await addThisDevice(address, false); if (!saved.ok) throw new Error(saved.error); } });
    } catch (error) { setProblem((error as Error).message); }
    setState(await pushState());
  });
  if (!state) return null;
  return <div className={ui.stack}>{state === "on" || state === "off" ? <div><Button variant={state === "on" ? "secondary" : "primary"} loading={busy} onClick={change}>{state === "on" ? "Switch messages off on this device" : "Get messages on this device"}</Button></div> : <p className={ui.hint}>{WORDS[state]}</p>}{problem && <Alert tone="danger" title={problem} />}</div>;
}
