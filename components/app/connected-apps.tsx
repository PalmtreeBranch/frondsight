"use client";
import { disconnectApp } from "@/app/actions/apps";
import { ConfirmButton } from "./confirm";
import { ui } from "./ui";

export interface AppRow { id: string; title: string; detail: string }
/** The apps that somebody let in, each with a way to end it. */
export const ConnectedApps = ({ apps }: { apps: AppRow[] }) => <div className={ui.group}>{apps.map(app => <div key={app.id} className={ui.item}>
  <div className={ui.itemText}><strong>{app.title}</strong><span className={ui.hint}>{app.detail}</span></div>
  <ConfirmButton label={`Disconnect ${app.title}`} title={`Disconnect ${app.title}?`} text="It can no longer read the reports. To use it again, somebody has to connect it from the app." confirm="Disconnect" done="App disconnected" action={() => disconnectApp(app.id)}>Disconnect</ConfirmButton>
</div>)}</div>;
