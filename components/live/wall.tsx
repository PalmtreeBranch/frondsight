"use client";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Cancel01Icon } from "@hugeicons/core-free-icons";
import { Button } from "@/components/arc/button/button";
import { Icon } from "@/components/arc/lib/icons";
import { Switch } from "@/components/arc/switch/switch";
import { useTitles } from "@/components/app/event-titles";
import { usePolling } from "@/components/app/use-polling";
import { useRemembered } from "@/components/app/use-remembered";
import { LiveMap, standing, type LiveShape } from "@/components/map/live-map";
import { count, money } from "@/lib/format.ts";
import type { LiveNow, LiveToday } from "@/lib/query/live.ts";
import type { SharedNow } from "@/lib/share/overview.ts";
import styles from "./live.module.css";
import { Rolling } from "./number";
import { doing, since, tell } from "./words.ts";

const SHOWN = 5, REST = 4_000, SWITCH = ["off", "on"] as const;

/** Two notes for a signup and three for a payment, made by the browser itself. */
function ring(sound: AudioContext, kind: "signup" | "payment") {
  (kind === "payment" ? [659.25, 830.61, 987.77] : [587.33, 880]).forEach((pitch, i) => {
    const at = sound.currentTime + i * .11, tone = sound.createOscillator(), loud = sound.createGain();
    tone.type = "sine"; tone.frequency.value = pitch; loud.gain.setValueAtTime(0, at); loud.gain.linearRampToValueAtTime(.12, at + .015); loud.gain.exponentialRampToValueAtTime(.0001, at + .5);
    tone.connect(loud).connect(sound.destination); tone.start(at); tone.stop(at + .55);
  });
}

/** Keeps the screen on for as long as this is open. The browser lets go of it whenever the tab is hidden, so it is asked again. */
function useAwake() {
  useEffect(() => {
    let lock: WakeLockSentinel | undefined, over = false;
    const ask = async () => { if (document.hidden || !navigator.wakeLock) return; try { const got = await navigator.wakeLock.request("screen"); if (over) got.release().catch(() => {}); else lock = got; } catch { /* A nearly empty battery is a reason to refuse. */ } };
    ask(); document.addEventListener("visibilitychange", ask);
    return () => { over = true; document.removeEventListener("visibilitychange", ask); lock?.release().catch(() => {}); };
  }, []);
}

/** Now, for a screen on the wall: large, without anything about a single person, and without amounts until somebody switches them on. */
export function LiveWall({ address, name, signup = "", shape, credit, every = 5_000, onClose }: { address: string; name: string; /** The event that a signup is called. Without it only sums are known, as on a page that somebody shared. */ signup?: string; shape: LiveShape; credit?: ReactNode; every?: number; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null), stage = useRef<HTMLDivElement>(null), sound = useRef<AudioContext>(null), known = useRef<Set<string>>(null), [resting, setResting] = useState(false);
  const titles = useTitles(), [rings, setRings] = useRemembered("wall-sound", "off", SWITCH), [amounts, setAmounts] = useRemembered("wall-amounts", "off", SWITCH);
  const { data, failed } = usePolling<LiveNow | SharedNow>(`${address}?log=events`, every), { data: today } = usePolling<LiveToday>(`${address}?today=1`, 60_000);
  useAwake();

  useEffect(() => {
    const node = dialog.current!, full = stage.current!, before = document.activeElement as HTMLElement | null;
    // A dialog cannot fill the screen itself, so what is in it does.
    node.showModal(); full.requestFullscreen?.().catch(() => {});
    // Escape leaves full screen first. Whoever does that is done with it.
    const left = () => { if (!document.fullscreenElement) node.close(); };
    node.addEventListener("fullscreenchange", left);
    return () => { node.removeEventListener("fullscreenchange", left); if (document.fullscreenElement === full) document.exitFullscreen().catch(() => {}); sound.current?.close().catch(() => {}); sound.current = null; before?.focus({ preventScroll: true }); };
  }, []);
  // The controls go away while nobody touches anything.
  useEffect(() => {
    const node = dialog.current!; let timer = setTimeout(() => setResting(true), REST);
    const awake = () => { setResting(false); clearTimeout(timer); timer = setTimeout(() => setResting(true), REST); };
    for (const name of ["pointermove", "pointerdown", "keydown"]) node.addEventListener(name, awake);
    return () => { clearTimeout(timer); for (const name of ["pointermove", "pointerdown", "keydown"]) node.removeEventListener(name, awake); };
  }, []);

  const told = data ? tell(data, signup, titles) : [], people = useMemo(() => data?.people && standing(data.people, person => doing(person, signup, titles, true)), [data, signup, titles]);
  // A browser makes no sound before somebody has touched the page. Opening this was a click, so that is done.
  useEffect(() => {
    if (!data) return;
    const before = known.current; known.current = new Set(told.map(item => item.key));
    const fresh = before && rings === "on" ? told.find(item => item.rings && !before.has(item.key)) : undefined;
    if (fresh) try { const context = (sound.current ??= new AudioContext()); context.resume().then(() => ring(context, fresh.rings!), () => {}); } catch { /* No sound on this device. */ }
  }, [data]); // eslint-disable-line react-hooks/exhaustive-deps

  const results = today?.results.filter(result => result.unit === "count" || amounts === "on") ?? [];
  return <dialog ref={dialog} className={styles.whole} aria-label={`${name}, live`} onClose={onClose}><div ref={stage} className={styles.wall} data-resting={resting ? "" : undefined}>
    <header className={styles.wallHead}><h2>{name}</h2>
      <div className={styles.wallTools}>{signup && <Switch label="Sound" checked={rings === "on"} onCheckedChange={on => { setRings(on ? "on" : "off"); if (on) { try { const context = (sound.current ??= new AudioContext()); context.resume().then(() => ring(context, "signup"), () => {}); } catch { /* No sound on this device. */ } } }} />}{(signup || today?.results.some(({ unit }) => unit === "money")) && <Switch label="Amounts" checked={amounts === "on"} onCheckedChange={on => setAmounts(on ? "on" : "off")} />}<Button variant="secondary" iconOnly aria-label="Leave full screen" onClick={() => dialog.current?.close()}><Icon icon={Cancel01Icon} /></Button></div>
    </header>
    <div className={styles.wallWorld} data-shape={shape}>{data && <LiveMap places={data.places} people={people ?? undefined} at={data.at} shape={shape} tools={false} />}{data && credit && <small className={styles.wallCredit}>{credit}</small>}</div>
    <div className={styles.wallSide}>
      <div><span className={styles.wallNumber}>{data ? <Rolling value={data.visitors} /> : "–"}</span><p>{failed ? "Not up to date. It keeps trying." : `${data?.visitors === 1 ? "visitor" : "visitors"} on the site now`}</p></div>
      {today && <dl className={styles.wallToday}>{[{ key: "visitors", label: "Visitors today", value: count(today.visitors) }, ...results.map(result => ({ key: result.key, label: result.label, value: result.unit === "money" ? money(Math.round(result.value), today.currency) : count(result.value) }))].map(item => <div key={item.key}><dt>{item.label}</dt><dd>{item.value}</dd></div>)}</dl>}
      {told.length > 0 && <ul className={styles.wallTold}>{told.slice(0, SHOWN).map(item => { const when = since(item.at, data!.at); return <li key={item.key}><span>{item.text}{amounts === "on" && item.amount ? ` ${item.amount}` : ""}</span><time dateTime={item.at}>{when === "Just came" ? "now" : when}</time></li>; })}</ul>}
    </div>
  </div></dialog>;
}
