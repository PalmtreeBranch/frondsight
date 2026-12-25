import { changes } from "./changes.ts";
import { isHere, placeChanges, placeReports } from "./manage.ts";
import { reports } from "./registry.ts";

/** Every report and every change that programs have here, those about the workspace as a whole first. */
export const everyReport = () => [...placeReports.filter(isHere), ...reports];
export const everyChange = () => [...placeChanges.filter(isHere), ...changes];
/** Whether a report or a change is about one site, which then has to be named when there are several, or about the workspace. */
export const scopeOf = (one: object): "site" | "workspace" => ("scope" in one && one.scope === "workspace" ? "workspace" : "site");
