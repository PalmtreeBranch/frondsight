import { changes } from "./changes.ts";
import { isHere, placeChanges, placeReports } from "./manage.ts";
import { reports } from "./registry.ts";

/** Every report and every change that programs have here, those about the workspace as a whole first. */
export const everyReport = () => [...placeReports.filter(isHere), ...reports];
export const everyChange = () => [...placeChanges.filter(isHere), ...changes];
