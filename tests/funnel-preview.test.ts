import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

/** The numbers beside the steps while somebody writes a funnel. React runs for real here, in a window with nothing to look at. */
vi.mock("next/navigation", () => ({ useRouter: () => ({}), usePathname: () => "/s1/funnels/new", useSearchParams: () => new URLSearchParams("range=30d") }));
const { usePreview } = await import("../components/app/funnel-editor.tsx");
let root: Root, seen: ReturnType<typeof usePreview>, answer: () => Promise<Response>;
const Steps = ({ body }: { body: string }) => { seen = usePreview("s1", body); return null; };
const write = async (body: string) => { await act(async () => root.render(createElement(Steps, { body }))); await act(async () => { await vi.advanceTimersByTimeAsync(400); }); };
beforeEach(() => {
  vi.useFakeTimers(); const page = Object.assign(new EventTarget(), { nodeType: 9, defaultView: null as unknown }), box = Object.assign(new EventTarget(), { nodeType: 1, tagName: "DIV", nodeName: "DIV", namespaceURI: "http://www.w3.org/1999/xhtml", ownerDocument: page });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); vi.stubGlobal("window", Object.assign(new EventTarget(), { location: {}, event: undefined, HTMLIFrameElement: class {} })); vi.stubGlobal("document", page); page.defaultView = window;
  vi.stubGlobal("fetch", () => answer()); root = createRoot(box as unknown as HTMLElement);
});
afterEach(async () => { await act(async () => root.unmount()); vi.useRealTimers(); vi.unstubAllGlobals(); });

it("shows no number of other steps beside steps that cannot be counted", async () => {
  answer = async () => Response.json({ entered: 62, steps: [] }); await write('{"steps":1}'); expect(seen).toMatchObject({ fresh: true, result: { entered: 62 } });
  // The first step now asks for something that must not happen, and a funnel cannot begin with that.
  answer = async () => Response.json({ error: "Step 1: A funnel begins with something that happened." }, { status: 400 }); await write('{"steps":2}'); expect(seen).toMatchObject({ fresh: true, error: "Step 1: A funnel begins with something that happened." }); expect(seen.result).toBeUndefined();
  answer = async () => Response.json({ entered: 7, steps: [] }); await write('{"steps":3}'); expect(seen).toMatchObject({ fresh: true, result: { entered: 7 } }); expect(seen.error).toBeUndefined();
  answer = async () => { throw new TypeError("offline"); }; await write('{"steps":4}'); expect(seen.result).toBeUndefined(); expect(seen.error).toContain("could not be read");
});
