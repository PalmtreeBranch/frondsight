"use client";

/* Arc Pro component. Licensed separately from the rest of this repository. See components/arc-pro/LICENSE.md. */
import { createContext, isValidElement, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { ButtonHTMLAttributes, ComponentType, CSSProperties, KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent, ReactNode } from "react";
import { AnimatePresence, motion, usePresence, useReducedMotion } from "motion/react";
import type { Transition } from "motion/react";
import {
  Add01Icon, ArrowDown01Icon, ArrowLeft02Icon, ArrowRight01Icon, ArrowUpDownIcon, Cancel01Icon, HashtagIcon,
  Menu01Icon, PanelLeftIcon, PanelRightIcon, Pin02Icon, Search01Icon, Tick02Icon,
} from "@hugeicons/core-free-icons";
import { Icon as ShellIcon } from "@/components/arc/lib/icons";
import { motionTokensV2 as motionTokens } from "@/components/arc/lib/motion-tokens";
import { Button } from "@/components/arc/button/button";
import { Avatar as ArcAvatar } from "@/components/arc/avatar/avatar";
import { Kbd } from "@/components/arc/kbd/kbd";
import styles from "./screen-shell.module.css";

/* ------------------------------------------------------------------------------------------------
 * Types
 * ---------------------------------------------------------------------------------------------- */

/** A navigation glyph supplied by the screen. */
export type ScreenShellIcon = ComponentType<{ size?: number | string; strokeWidth?: number | string; className?: string }>;

/** Arc's categorical tones (--tone-*), for workspace marks and section dots. */
export type ScreenShellTone = "teal" | "sky" | "orchid" | "violet" | "rose" | "amber" | "green";

export interface ScreenShellMenuItem {
  id: string;
  label: string;
  icon?: ScreenShellIcon;
  /** A hint shown on the right, such as "⌘," */
  shortcut?: string;
  /** Destructive items such as "Sign out" or "Leave workspace" use the danger colour. */
  danger?: boolean;
  /** Draws a check on the right, for toggles inside a menu. */
  checked?: boolean;
  /** Draws a hairline above this item. */
  separatorBefore?: boolean;
  onSelect?: () => void;
}

export interface ScreenShellWorkspaceOption {
  id: string;
  name: string;
  /** A second line in the switcher menu, such as "Pro plan · 12 members". */
  detail?: string;
  /** Your own logo. Leave it out for a seeded mark drawn from the name. */
  mark?: ReactNode;
  tone?: ScreenShellTone;
}

export interface ScreenShellWorkspace {
  /** Shown when there are no options, and as the fallback name. */
  name: string;
  detail?: string;
  mark?: ReactNode;
  tone?: ScreenShellTone;
  /** Workspaces to switch between. The shell keeps the current one and calls onSelect. */
  options?: ScreenShellWorkspaceOption[];
  /** The current option. Leave it out to start on the first option and let the shell keep the choice. */
  activeId?: string;
  onSelect?: (id: string) => void;
  /** Items below the workspace list, such as "Workspace settings" or "Invite people". */
  actions?: ScreenShellMenuItem[];
  /** FrondSight: what the switcher opens in place of that list. It has its own keys and says where the focus goes. */
  panel?: (close: (restoreFocus: boolean) => void) => ReactNode;
}

interface SidebarBranch {
  /** Items with children toggle a submenu. Leaf IDs are passed to onNavigate. */
  children?: ScreenShellSectionItem[];
  defaultOpen?: boolean;
}

export interface ScreenShellNavItem extends SidebarBranch {
  id: string;
  label: string;
  icon?: ScreenShellIcon;
  /** A count on the right, such as unread messages. Tabular numerals. */
  count?: number | string;
  /** A small accent dot on the right instead of a count. */
  dot?: boolean;
}

export interface ScreenShellSectionItem extends SidebarBranch {
  id: string;
  label: string;
  /** Tints the item's icon in one of Arc's categorical tones. Without an icon a quiet # glyph takes the tint; no coloured dots. */
  tone?: ScreenShellTone;
  /** Any CSS colour for the icon, when a tone does not fit. */
  color?: string;
  /** An image URL drawn as a 16px avatar, for people and direct messages. */
  avatar?: string;
  /** An icon, tinted by tone or color when given. Without icon or avatar a quiet # glyph is drawn. */
  icon?: ScreenShellIcon;
  count?: number | string;
  /** An accent dot on the right: something new inside. */
  unread?: boolean;
}

export interface ScreenShellSection {
  id: string;
  /** A short sentence case heading, such as "Projects", "Pinned" or "Channels". */
  label: string;
  items: ScreenShellSectionItem[];
  /** The heading folds the section. Default true. */
  collapsible?: boolean;
  /** Default true. */
  defaultOpen?: boolean;
  /** A small icon button on the heading, such as "New project". */
  action?: { label: string; icon?: ScreenShellIcon; onSelect: () => void };
  /** An icon before the heading. It stays on the icon axis in the collapsed rail, where pressing it expands the sidebar. */
  icon?: ScreenShellIcon;
  /**
   * App specific content shown instead of the item list: a mini month calendar, a folder tree, a watchlist with prices,
   * a repo list or saved views. It keeps the full sidebar width (232px) and is hidden in the rail. Pass `items: []` with it.
   */
  content?: ReactNode;
}

export interface ScreenShellAccount {
  name: string;
  /** A second line, such as an email address or role. */
  detail?: string;
  /** An image URL. Leave it out for a sphere seeded from the name. */
  avatar?: string;
  /** Items in the account menu, such as Profile, Settings and Sign out. Without items the row is plain content. */
  menu?: ScreenShellMenuItem[];
}

export interface ScreenShellCrumb {
  id: string;
  label: string;
  /** Makes the crumb a button. */
  onSelect?: () => void;
}

export interface ScreenShellHeader {
  /** The current page. The last thing in the trail. */
  title: ReactNode;
  breadcrumbs?: ScreenShellCrumb[];
  /** Quiet text after the title, such as "12 issues". */
  meta?: ReactNode;
  /** Right aligned controls. ScreenShellButton fits the header height. */
  actions?: ReactNode;
  /** A row under the bar, for tabs or filters. */
  below?: ReactNode;
}

export interface ScreenShellPanel {
  content: ReactNode;
  /** Accessible name of the panel. Default "Details". */
  label?: string;
  /** Starting width in px. Default 320. */
  defaultWidth?: number;
  minWidth?: number;
  maxWidth?: number;
  /** Drag its left edge (or use the arrow keys on it) to resize. Default true. */
  resizable?: boolean;
  /**
   * Float the panel over the right of the main area (below its header) on desktop frames instead of docking it beside the
   * main area. The main area keeps its width, so nothing in it reflows or moves, and it stays interactive: pick another item
   * and the panel swaps its content in place. It keeps the resize handle and gets a close button. Below 900px it is the
   * usual sheet. Use it for detail panels over grids, boards and tables whose columns would otherwise reflow.
   */
  overlay?: boolean;
  /**
   * Identifies what the panel shows, such as the selected item's id. When it changes while the panel is open, the content
   * crossfades in place and scrolls back to the top; the panel itself never closes and reopens.
   */
  contentKey?: string | number;
  /** Controlled open state. Leave it out and the header's panel button toggles it. */
  open?: boolean;
  /** Default true on wide frames. Below 1080px the panel is a sheet and starts closed. */
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Shows the panel button in the header. Default true. */
  toggle?: boolean;
}

export interface ScreenShellCards {
  /** A dismissible note above the account row. */
  whatsNew?: { title: string; body?: string; action?: { label: string; onSelect: () => void }; onDismiss?: () => void };
  /** A setup or quota card with a bar. `value` out of `total` (default 100). */
  progress?: { title: string; value: number; total?: number; detail?: string; onSelect?: () => void };
}

export interface ScreenShellSearch {
  /** Default "Search". */
  placeholder?: string;
  /** Default "⌘K". */
  shortcut?: string;
  /** Opens your own command palette instead of filtering the sidebar in place. */
  onOpen?: () => void;
  /** Listens for ⌘K and Ctrl+K on the window. Default true. */
  hotkey?: boolean;
}

export type ScreenShellVariant = "inset" | "flat";
export type ScreenShellSize = "full" | "compact" | "phone";

export interface ScreenShellProps {
  workspace: ScreenShellWorkspace;
  /** Start with an icon rail on desktop. The workspace mark expands it. */
  sidebarMode?: "standard" | "rail";
  /** Hide the workspace switcher, keeping the collapse and sheet controls. */
  showWorkspace?: boolean;
  /** Optional companion list next to the rail, folded into the sidebar on narrow screens. */
  railPanel?: ReactNode;
  /** A collapsible group of favourite destinations. */
  pinned?: ScreenShellSectionItem[];
  nav: ScreenShellNavItem[];
  sections?: ScreenShellSection[];
  /** The selected nav or section item. Leave it out and pass defaultActiveId to let the shell keep it. */
  activeId?: string;
  defaultActiveId?: string;
  onNavigate?: (id: string, item: ScreenShellNavItem | ScreenShellSectionItem) => void;
  /** FrondSight: gives an item an address, so it is a link that can be opened in a new tab. */
  itemHref?: (id: string) => string;
  account?: ScreenShellAccount;
  /** A bar at the top of the main area: a config object, or your own node (add ScreenShellMenuButton to it). */
  header?: ScreenShellHeader | ReactNode;
  /** A panel on the right: a config object, or a node for a plain resizable panel. */
  rightPanel?: ScreenShellPanel | ReactNode;
  /** "inset": the main area is a raised rounded surface on a muted canvas. "flat": edge to edge with hairlines. Default "inset". */
  variant?: ScreenShellVariant;
  /** Optional cards above the account row. Nothing is shown unless you pass them. */
  cards?: ScreenShellCards;
  /** Your own content under the search field, such as a "New issue" button or a filter. Folds away in the rail. */
  sidebarTop?: ReactNode;
  /** Your own content above the cards and the account row, such as a storage meter or a status line. Folds away in the rail. */
  sidebarFooter?: ReactNode;
  /** Set false to hide search. */
  search?: ScreenShellSearch | false;
  /** Controlled rail state. */
  collapsed?: boolean;
  defaultCollapsed?: boolean;
  onCollapsedChange?: (collapsed: boolean) => void;
  /** The main area scrolls with hidden scrollbars and edge fades. Set false when the page owns its scrolling (a board, a split view). Default true. */
  scroll?: boolean;
  /** Content padding inside the main area. "none" for full bleed pages. Default "default". */
  padding?: "default" | "none";
  children?: ReactNode;
  className?: string;
  style?: CSSProperties;
  /** Accessible name for the sidebar navigation. Default "Workspace". */
  "aria-label"?: string;
}

export interface ScreenShellContextValue {
  size: ScreenShellSize;
  /** True below 900px, where the sidebar is a sheet. */
  compact: boolean;
  collapsed: boolean;
  setCollapsed: (collapsed: boolean) => void;
  openSidebar: () => void;
  closeSidebar: () => void;
  panelOpen: boolean;
  setPanelOpen: (open: boolean) => void;
  /** True when the right panel sits beside the main area; false when it opens as a sheet with its own close button. */
  panelDocked: boolean;
  activeId: string | undefined;
  navigate: (id: string) => void;
}

/* ------------------------------------------------------------------------------------------------
 * Helpers
 * ---------------------------------------------------------------------------------------------- */

const SIDEBAR_WIDTH = 248;
const RAIL_WIDTH = 56;
const COMPACT_BELOW = 900;
const PHONE_BELOW = 600;
const PANEL_DOCKED_FROM = 1080;

const cx = (...names: (string | false | null | undefined)[]) => names.filter(Boolean).join(" ");
const instant: Transition = { duration: 0 };



/** True unless <html> carries data-arc-version="1". v2 only fixes stay behind it so v1 keeps its behaviour. */
const watchArcVersion = (onChange: () => void) => {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-arc-version"] });
  return () => observer.disconnect();
};
function useArcV2() {
  return useSyncExternalStore(watchArcVersion, () => document.documentElement.dataset.arcVersion !== "1", () => false);
}

/**
 * A critically damped step, x(t) = 1 − (1 + ωt)·e^(−ωt), normalised to end exactly at t = 1. It leaves rest with zero
 * velocity (no jump on the first frame), never overshoots and, unlike a spring, stops on time. Same shape as --ease-spring.
 */
const CRITICAL_OMEGA = 7.4;
const criticalEase = (t: number) => t >= 1 ? 1 : (1 - (1 + CRITICAL_OMEGA * t) * Math.exp(-CRITICAL_OMEGA * t)) / (1 - (1 + CRITICAL_OMEGA) * Math.exp(-CRITICAL_OMEGA));
const widthMotion: Transition = { type: "tween", duration: motionTokens.duration.standard, ease: criticalEase };

/** How long a closing panel sheet stays mounted for its CSS transition (--duration-standard plus a frame of slack). */
const SHEET_EXIT_MS = 260;

function isPanelConfig(value: unknown): value is ScreenShellPanel {
  return typeof value === "object" && value !== null && !isValidElement(value) && "content" in value;
}

function isHeaderConfig(value: unknown): value is ScreenShellHeader {
  return typeof value === "object" && value !== null && !isValidElement(value) && "title" in value;
}

/** Marks a scroller's cut edges with data-fade-top and data-fade-bottom, without re-rendering. */
function useEdgeFade<T extends HTMLElement>(enabled = true) {
  const ref = useRef<T>(null);
  useEffect(() => {
    const element = ref.current;
    if (!element || !enabled) return;
    const update = () => {
      element.toggleAttribute("data-fade-top", element.scrollTop > 1);
      element.toggleAttribute("data-fade-bottom", element.scrollTop + element.clientHeight < element.scrollHeight - 1);
    };
    update();
    element.addEventListener("scroll", update, { passive: true });
    const observer = new ResizeObserver(update);
    observer.observe(element);
    for (const child of element.children) observer.observe(child);
    const mutations = new MutationObserver(update);
    mutations.observe(element, { childList: true, subtree: true });
    return () => { element.removeEventListener("scroll", update); observer.disconnect(); mutations.disconnect(); };
  }, [enabled]);
  return ref;
}

/** A value that is controlled when `value` is defined and kept locally otherwise. */
function useControllable<T>(value: T | undefined, initial: T, onChange?: (next: T) => void) {
  const [local, setLocal] = useState(initial);
  const current = value === undefined ? local : value;
  const set = useCallback((next: T) => { if (value === undefined) setLocal(next); onChange?.(next); }, [value, onChange]);
  return [current, set] as const;
}

const ShellContext = createContext<ScreenShellContextValue | null>(null);

/** Read the shell from a page inside it: open the sheet from your own header, toggle the panel, read the size. */
export function useScreenShell(): ScreenShellContextValue {
  const value = useContext(ShellContext);
  if (!value) throw new Error("useScreenShell must be used inside <ScreenShell>.");
  return value;
}

/* ------------------------------------------------------------------------------------------------
 * Small exported parts
 * ---------------------------------------------------------------------------------------------- */

/**
 * Workspace logos drawn for Arc: twelve original marks built like real brand identities, never letters, stars or swirls.
 * Every mark is one white shape on a 24px grid inside 4 to 20, with 4 unit bars and 2 unit gaps, so the set shares one weight.
 * A workspace without its own logo gets a mark and a solid brand tile picked from its name, so it always looks the same.
 */
const logoMarks = [
  // Wedge: a disc with its top quarter lifted out along the diagonal.
  { id: "wedge", d: "M11.3 12.7H18.8A7.5 7.5 0 1 1 11.3 5.2ZM12.7 11.3V3.8A7.5 7.5 0 0 1 20.2 11.3Z" },
  // Split: a disc cut in two and slid apart, one half up and one down.
  { id: "split", d: "M11 3.6A7.4 7.4 0 0 0 11 18.4ZM13 5.6A7.4 7.4 0 0 1 13 20.4Z" },
  // Terrace: three equal bars leaning forward, a block in motion.
  { id: "terrace", d: "M11.5 4H20.5L18.5 8H9.5ZM8.5 10H17.5L15.5 14H6.5ZM5.5 16H14.5L12.5 20H3.5Z" },
  // Bridge: a solid span over a round arch, the gate of a city.
  { id: "bridge", d: "M4 5H20V19H16V15A4 4 0 0 0 8 15V19H4Z" },
  // Frame: two corners holding a square of empty space.
  { id: "frame", d: "M4 4H15V8H8V15H4ZM20 20H9V16H16V9H20Z" },
  // Seed: a leaf split along its spine into two halves.
  { id: "seed", d: "M4 18.6V12A8 8 0 0 1 12 4H18.6ZM5.4 20H12A8 8 0 0 0 20 12V5.4Z" },
  // Pocket: a square with a round bite that holds a ball.
  { id: "pocket", d: "M4 4H11A9 9 0 0 0 20 13V20H4ZM14 7A3 3 0 1 0 20 7A3 3 0 1 0 14 7Z" },
  // Modules: three square blocks and one round one, a system of parts.
  { id: "modules", d: "M4 4H11V11H4ZM13 4H20V11H13ZM4 13H11V20H4ZM12.9 16.5A3.6 3.6 0 1 0 20.1 16.5A3.6 3.6 0 1 0 12.9 16.5Z" },
  // Lens: a solid disc with an off-centre aperture.
  { id: "lens", d: "M3.6 12A8.4 8.4 0 1 0 20.4 12A8.4 8.4 0 1 0 3.6 12ZM10.6 9.8A3.6 3.6 0 1 1 17.8 9.8A3.6 3.6 0 1 1 10.6 9.8Z" },
  // Steps: a solid stair rising in three equal treads.
  { id: "steps", d: "M4 20V14.67H9.33V9.33H14.67V4H20V20Z" },
  // Drop: a disc drawn to one sharp corner, a single confident form.
  { id: "drop", d: "M11.6 3.6H20.4V12.4A8.4 8.4 0 1 1 11.6 3.6Z" },
  // Cube: three faces of a block, split by even gaps.
  { id: "cube", d: "M12 11.05L5.03 7.02L12 3L18.97 7.02ZM11 12.78V20.82L4.03 16.8V8.75ZM13 12.78L19.97 8.75V16.8L13 20.82Z" },
] as const;

/** The names of the twelve marks, for picking one explicitly with `variant`. */
export type ScreenShellLogoVariant = (typeof logoMarks)[number]["id"];
/** The tile colours a seeded mark picks from: the seven tones plus ink, a near-black tile. */
const logoFills: (ScreenShellTone | "ink")[] = ["violet", "teal", "ink", "sky", "rose", "green", "orchid", "amber"];

/** FNV-1a over the name with a murmur finaliser, so names sharing a prefix (lumen-web, lumen-api) still land far apart. */
function seedHash(name: string) {
  let hash = 2166136261;
  for (const char of name.trim().toLowerCase()) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
  hash ^= hash >>> 16; hash = Math.imul(hash, 0x85ebca6b); hash ^= hash >>> 13; hash = Math.imul(hash, 0xc2b2ae35); hash ^= hash >>> 16;
  return hash >>> 0;
}

export interface ScreenShellMarkProps {
  /** Seeds the mark and the tile colour. */
  name: string;
  /** The tile colour. Leave it out to pick one from the name. */
  tone?: ScreenShellTone;
  /** A mark by name ("wedge", "bridge", ...) or index (0 to 11). Leave it out to pick one from the name. */
  variant?: number | ScreenShellLogoVariant;
  /** Square size in px. */
  size?: number;
  className?: string;
}

/** The workspace logo: a white mark on a solid brand tile, picked from the name. `variant` and `tone` choose them explicitly. */
export function ScreenShellMark({ name, tone, variant, size = 22, className }: ScreenShellMarkProps) {
  const hash = seedHash(name);
  const index = typeof variant === "string" ? Math.max(0, logoMarks.findIndex(mark => mark.id === variant))
    : variant === undefined ? hash % logoMarks.length : Math.abs(Math.round(variant)) % logoMarks.length;
  const fill = tone ?? logoFills[Math.floor(hash / logoMarks.length) % logoFills.length];
  return <span className={cx(styles.mark, className)} data-tone={fill} style={{ width: size, height: size } as CSSProperties} aria-hidden="true">
    <svg viewBox="0 0 24 24" focusable="false"><path d={logoMarks[index].d} fill="currentColor" fillRule="evenodd" /></svg>
  </span>;
}

/** The same logo under a brand-facing name, for screens that draw a workspace or company logo with an explicit `variant`. */
export const ScreenShellLogo = ScreenShellMark;

/** Arc's Avatar at its small size (28px), hidden from assistive technology because the name is always written beside it. */
function Avatar({ name, src }: { name: string; src?: string }) {
  return <ArcAvatar name={name} src={src} size="sm" className={styles.avatar} aria-hidden="true" />;
}

type ShellButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, "onDrag" | "onDragStart" | "onDragEnd" | "onAnimationStart"> & {
  variant?: "primary" | "secondary" | "ghost";
  icon?: ScreenShellIcon;
  /** Hides the label visually; pass aria-label. */
  iconOnly?: boolean;
};

/** A header sized button with Arc's Button tokens and press: 32px tall, squeezes to 0.97, instant hover fill. */
export function ScreenShellButton({ variant = "secondary", icon: Icon, iconOnly, className, children, type = "button", ...rest }: ShellButtonProps) {
  return <Button type={type} size="sm" variant={variant} className={cx(styles.button, iconOnly && styles.buttonIcon, className)} data-variant={variant} {...rest}>
    {Icon && <Icon size={16} strokeWidth={1.75} aria-hidden="true" />}
    {!iconOnly && children}
  </Button>;
}

/** Opens the sidebar sheet below 900px. Rendered by the built-in header; add it to a custom header. Hidden on wide frames. */
export function ScreenShellMenuButton({ className }: { className?: string }) {
  const shell = useContext(ShellContext);
  if (!shell) return null;
  return <Button variant="ghost" size="sm" type="button" className={cx(styles.iconButton, styles.menuButton, className)} aria-label="Open navigation" data-ss-menu-button="" onClick={shell.openSidebar}><ShellIcon icon={Menu01Icon} size={16} /></Button>;
}

/* ------------------------------------------------------------------------------------------------
 * Menu: one floating list for the workspace switcher and the account, positioned inside the shell
 * so the sidebar can clip during its width morph without clipping the menu.
 * ---------------------------------------------------------------------------------------------- */

type MenuState = { kind: "workspace" | "account"; top: number; left: number; bottom?: number; width: number } | null;

function MenuList({ state, label, own, onClose, children }: { state: NonNullable<MenuState>; label: string; /** FrondSight: no menu, but a panel of ours. */ own?: boolean; onClose: (restoreFocus: boolean) => void; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const reduce = useReducedMotion();
  const up = state.bottom !== undefined;
  useEffect(() => {
    if (!own) ref.current?.querySelector<HTMLElement>("[role^=menuitem]")?.focus({ preventScroll: true });
  }, [own]);
  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const items = [...(ref.current?.querySelectorAll<HTMLElement>("[role^=menuitem]") ?? [])];
    const index = items.indexOf(document.activeElement as HTMLElement);
    if (event.key === "Escape") { event.preventDefault(); onClose(true); return; }
    if (own) return;
    if (event.key === "Tab") { onClose(false); return; }
    const next = event.key === "ArrowDown" ? items[(index + 1) % items.length]
      : event.key === "ArrowUp" ? items[(index - 1 + items.length) % items.length]
      : event.key === "Home" ? items[0] : event.key === "End" ? items.at(-1) : undefined;
    if (next) { event.preventDefault(); next.focus({ preventScroll: true }); }
  };
  return <motion.div ref={ref} role={own ? "dialog" : "menu"} data-ss-menu="" aria-label={label} className={styles.menu} onKeyDown={onKeyDown}
    style={{ left: state.left, width: state.width, maxHeight: `calc(100% - ${state.bottom ?? state.top}px - 8px)`, ...(up ? { bottom: state.bottom } : { top: state.top }), transformOrigin: up ? "50% 100%" : "50% 0%" }}
    initial={reduce ? { opacity: 0 } : { opacity: 0, y: up ? 5 : -5, scale: .97 }}
    animate={{ opacity: 1, y: 0, scale: 1, transition: reduce ? instant : { duration: motionTokens.duration.fast, ease: [...motionTokens.ease.enter] } }}
    exit={{ opacity: 0, y: reduce ? 0 : up ? 2 : -2, scale: reduce ? 1 : .985, transition: reduce ? instant : { duration: motionTokens.duration.instant, ease: [...motionTokens.ease.standard] } }}>
    {children}
  </motion.div>;
}

function MenuItems({ items, onDone }: { items: ScreenShellMenuItem[]; onDone: () => void }) {
  return <>{items.map(item => {
    const Icon = item.icon;
    return <div key={item.id} className={styles.menuGroup} data-separated={item.separatorBefore ? "" : undefined}>
      <button type="button" role={item.checked === undefined ? "menuitem" : "menuitemcheckbox"} aria-checked={item.checked} className={styles.menuItem} data-danger={item.danger ? "" : undefined} onClick={() => { if (item.checked === undefined) onDone(); item.onSelect?.(); }}>
        {Icon && <Icon size={16} strokeWidth={1.75} className={styles.menuIcon} aria-hidden="true" />}
        <span className={styles.menuLabel}>{item.label}</span>
        {item.shortcut && <kbd className={styles.menuShortcut}>{item.shortcut}</kbd>}
        {item.checked !== undefined && <span className={styles.menuSwitch} aria-hidden="true" />}
      </button>
    </div>;
  })}</>;
}

/* ------------------------------------------------------------------------------------------------
 * ScreenShell
 * ---------------------------------------------------------------------------------------------- */

type AnyItem = ScreenShellNavItem | ScreenShellSectionItem;

function destinations(items: AnyItem[]): AnyItem[] {
  return items.flatMap(item => item.children?.length ? destinations(item.children) : [item]);
}

const Pin: ScreenShellIcon = ({ className }) => <ShellIcon icon={Pin02Icon} className={className} />;
const Add: ScreenShellIcon = ({ className }) => <ShellIcon icon={Add01Icon} size={14} className={className} />;

/**
 * The app frame every Arc screen is built on: a collapsible sidebar (workspace switcher, search, navigation, sections,
 * cards and the account), a main area with an optional header bar and a scroll container, and an optional resizable
 * right panel. It fills its container's height, so give the parent a height (the screen frame is 1440 by 900).
 */
export function ScreenShell({
  workspace, sidebarMode = "standard", showWorkspace = true, railPanel, pinned, nav, sections, activeId: activeProp, defaultActiveId, onNavigate, itemHref, account, header, rightPanel, variant = "inset", cards, sidebarTop, sidebarFooter,
  search = {}, collapsed: collapsedProp, defaultCollapsed = sidebarMode === "rail", onCollapsedChange, scroll = true, padding = "default", children, className, style,
  "aria-label": ariaLabel = "Workspace",
}: ScreenShellProps) {
  const uid = useId();
  const reduce = useReducedMotion() ?? false;
  const v2 = useArcV2();
  const rootRef = useRef<HTMLDivElement>(null);
  const panelBackRef = useRef<HTMLButtonElement>(null);
  const sidebarRef = useRef<HTMLElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const menuButtonReturn = useRef<HTMLElement | null>(null);
  const menuTriggerRef = useRef<HTMLElement | null>(null);

  /* Size: measured from the shell itself, so it adapts inside an iframe, a card or a resizable pane alike. The CSS
   * container queries use the same thresholds and own the layout; this drives behaviour (inert, focus, panel mode). */
  const [width, setWidth] = useState(1440);
  useLayoutEffect(() => {
    const element = rootRef.current;
    if (!element) return;
    setWidth(element.clientWidth);
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const size: ScreenShellSize = width < PHONE_BELOW ? "phone" : width < COMPACT_BELOW ? "compact" : "full";
  const compact = size !== "full";
  const docked = width >= PANEL_DOCKED_FROM;

  const [collapsedValue, setCollapsed] = useControllable(collapsedProp, defaultCollapsed, onCollapsedChange);
  const collapsed = !compact && collapsedValue;
  const [activeId, setActive] = useControllable<string | undefined>(activeProp, defaultActiveId ?? destinations(nav)[0]?.id);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [menu, setMenu] = useState<MenuState>(null);
  const [tip, setTip] = useState<{ label: string; top: number; shortcut?: string } | null>(null);

  /* Workspace switching */
  const options = workspace.options ?? [];
  const [workspaceId, setWorkspaceId] = useControllable<string | undefined>(workspace.activeId, options[0]?.id);
  const currentWorkspace = options.find(option => option.id === workspaceId) ?? { id: "", name: workspace.name, detail: workspace.detail, mark: workspace.mark, tone: workspace.tone };

  /* Right panel */
  const panel: ScreenShellPanel | null = useMemo(() => rightPanel == null || rightPanel === false ? null : isPanelConfig(rightPanel) ? rightPanel : { content: rightPanel }, [rightPanel]);
  /* An overlay panel floats over the main area on desktop frames (900px and up), sharing the docked panel's open state; it
   * never blocks the page. `beside` is the docked panel in the flex row; anything else below 1080px is a modal sheet. */
  const floating = !compact && Boolean(panel?.overlay);
  const desk = docked || floating;
  const beside = docked && !floating;
  const [panelOpenDocked, setPanelOpenDocked] = useState(panel?.defaultOpen ?? true);
  const [panelOpenSheet, setPanelOpenSheet] = useState(false);
  const panelOpen = panel?.open ?? (desk ? panelOpenDocked : panelOpenSheet);
  const setPanelOpen = useCallback((open: boolean) => {
    if (panel?.open === undefined) (desk ? setPanelOpenDocked : setPanelOpenSheet)(open);
    panel?.onOpenChange?.(open);
  }, [panel, desk]);
  const minPanel = panel?.minWidth ?? 260;
  const maxPanel = panel?.maxWidth ?? 520;
  /* The width follows defaultWidth until someone resizes the panel, so a panel passed only once something is selected
   * still opens at its own width. Double-clicking the handle goes back to following it. */
  const [sizedWidth, setPanelWidth] = useState<number | null>(null);
  const panelWidth = Math.min(maxPanel, Math.max(minPanel, sizedWidth ?? panel?.defaultWidth ?? 320));
  const [resizing, setResizing] = useState(false);
  const panelSheetOpen = Boolean(panel) && !desk && panelOpen;
  const panelFloatOpen = floating && panelOpen;

  /* The sheet closes when the frame grows past the compact width. Adjusting state during render, not in an effect. */
  const [wasCompact, setWasCompact] = useState(compact);
  if (wasCompact !== compact) { setWasCompact(compact); if (!compact) setSheetOpen(false); }

  const openSidebar = useCallback(() => {
    menuButtonReturn.current = document.activeElement as HTMLElement | null;
    setSheetOpen(true);
  }, []);
  const closeSidebar = useCallback(() => {
    setSheetOpen(false);
    const target = menuButtonReturn.current;
    if (target?.isConnected) requestAnimationFrame(() => target.focus({ preventScroll: true }));
  }, []);

  const groups = useMemo<ScreenShellSection[]>(() => pinned?.length
    ? [{ id: "ss-pinned", label: "Pinned", icon: Pin, items: pinned }, ...sections ?? []]
    : sections ?? [], [pinned, sections]);
  const allItems = useMemo(() => {
    const leaves = destinations([...nav, ...groups.flatMap(section => section.items)]);
    return [...new Map(leaves.map(item => [item.id, item])).values()];
  }, [nav, groups]);
  // The second argument (via keyboard) is kept for callers; the active fill no longer moves, so it changes nothing.
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const navigate = useCallback((id: string, viaKeyboard = false) => {
    const item = allItems.find(entry => entry.id === id);
    if (!item) return;
    setActive(id);
    onNavigate?.(id, item);
    if (compact) closeSidebar();
  }, [allItems, setActive, onNavigate, compact, closeSidebar]);

  const focusSearch = useCallback(() => {
    if (search && search.onOpen) { search.onOpen(); return; }
    // Focus right away when the field is on screen, so the first typed letter lands in it; otherwise once it has rendered.
    if (!compact && !collapsed && searchRef.current) { searchRef.current.focus({ preventScroll: true }); return; }
    if (compact) { menuButtonReturn.current = document.activeElement as HTMLElement | null; setSheetOpen(true); }
    else if (collapsed) setCollapsed(false);
    requestAnimationFrame(() => searchRef.current?.focus({ preventScroll: true }));
  }, [search, compact, collapsed, setCollapsed]);

  /* ⌘K and Ctrl+K */
  const hotkey = search !== false && search.hotkey !== false;
  useEffect(() => {
    if (!hotkey) return;
    const onKey = (event: KeyboardEvent) => {
      // Capture phase, so a page level palette listening for the same keys does not open on top of the shell's search.
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") { event.preventDefault(); event.stopPropagation(); focusSearch(); }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [hotkey, focusSearch]);

  /* The sheet: Escape closes it and focus moves inside when it opens. */
  useEffect(() => {
    if (!sheetOpen || menu) return;
    const frame = requestAnimationFrame(() => sidebarRef.current?.querySelector<HTMLElement>("[data-ss-item][aria-current], [data-ss-item]")?.focus({ preventScroll: true }));
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape" && !menu) closeSidebar(); };
    window.addEventListener("keydown", onKey);
    return () => { cancelAnimationFrame(frame); window.removeEventListener("keydown", onKey); };
  }, [sheetOpen, closeSidebar, menu]);

  useLayoutEffect(() => {
    if (!compact || !panelSheetOpen) return;
    const trigger = document.activeElement;
    const back = panelBackRef.current;
    if (!back || back.closest("aside")?.contains(trigger)) return;
    back.focus({ preventScroll: true });
    return () => {
      if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus({ preventScroll: true });
    };
  }, [compact, panelSheetOpen]);

  useEffect(() => {
    if (!panelSheetOpen && !panelFloatOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || menu) return;
      // The floating panel is not modal: Escape closes it from inside the shell, but not while a field, menu or dialog has it.
      if (panelFloatOpen) {
        const target = event.target instanceof HTMLElement ? event.target : null;
        if (event.defaultPrevented || target?.closest('input, textarea, select, [contenteditable="true"], [role="menu"], [role="listbox"], [role="dialog"]')) return;
        if (target && target !== document.body && !rootRef.current?.contains(target)) return;
      }
      setPanelOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [panelSheetOpen, panelFloatOpen, setPanelOpen, menu]);

  /* Menus: positioned against the shell, closed by an outside press. */
  const openMenu = (kind: "workspace" | "account", trigger: HTMLElement) => {
    if (menu?.kind === kind) { setMenu(null); return; }
    const root = rootRef.current;
    if (!root) return;
    const box = root.getBoundingClientRect();
    const rect = trigger.getBoundingClientRect();
    menuTriggerRef.current = trigger;
    const items = kind === "account" ? account?.menu : workspace.actions;
    const preferred = items?.some(item => item.checked !== undefined) || (kind === "workspace" && workspace.panel) ? 288 : 256;
    const menuWidth = Math.min(box.width - 16, Math.max(preferred, rect.width));
    const narrowTrigger = rect.width < 120;
    const left = Math.min(box.width - menuWidth - 8, narrowTrigger ? rect.right - box.left + 8 : rect.left - box.left);
    if (kind === "account") setMenu({ kind, left, top: 0, bottom: narrowTrigger ? box.bottom - rect.bottom : box.bottom - rect.top + 6, width: menuWidth });
    else setMenu({ kind, left, top: narrowTrigger ? rect.top - box.top : rect.bottom - box.top + 6, width: menuWidth });
  };
  const closeMenu = useCallback((restoreFocus: boolean) => {
    setMenu(null);
    if (restoreFocus) menuTriggerRef.current?.focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    if (!menu) return;
    const onDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (rootRef.current?.querySelector("[data-ss-menu]")?.contains(target) || menuTriggerRef.current?.contains(target)) return;
      setMenu(null);
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [menu]);

  /* Rail tooltips, drawn at shell level so the clipped sidebar never cuts them. */
  const showTip = (label: string, element: HTMLElement, shortcut?: string) => {
    if (!collapsed) return;
    const root = rootRef.current;
    if (!root) return;
    const rect = element.getBoundingClientRect();
    setTip({ label, top: rect.top - root.getBoundingClientRect().top + rect.height / 2, shortcut });
  };
  const hideTip = () => setTip(null);
  const [prevCollapsed, setPrevCollapsed] = useState(collapsed);
  if (prevCollapsed !== collapsed) { setPrevCollapsed(collapsed); setTip(null); }

  /* Roving arrows between sidebar items. */
  const onSidebarKeyDown = (event: ReactKeyboardEvent<HTMLElement>) => {
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    const target = event.target as HTMLElement;
    if (!target.matches("[data-ss-item]")) return;
    const items = [...(sidebarRef.current?.querySelectorAll<HTMLElement>("[data-ss-item]") ?? [])].filter(item => item.getClientRects().length && !item.closest("[inert]"));
    const index = items.indexOf(target);
    const next = event.key === "Home" ? items[0] : event.key === "End" ? items.at(-1) : items[index + (event.key === "ArrowDown" ? 1 : -1)];
    if (!next) return;
    event.preventDefault();
    next.focus({ preventScroll: true });
    next.scrollIntoView({ block: "nearest" });
  };

  /* Panel resize */
  const dragStart = useRef<{ x: number; width: number } | null>(null);
  const onHandleDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    dragStart.current = { x: event.clientX, width: panelWidth };
    setResizing(true);
  };
  const onHandleMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!dragStart.current) return;
    setPanelWidth(Math.min(maxPanel, Math.max(minPanel, dragStart.current.width + dragStart.current.x - event.clientX)));
  };
  const onHandleUp = () => { dragStart.current = null; setResizing(false); };
  const onHandleKey = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const step = event.shiftKey ? 48 : 16;
    const next = event.key === "ArrowLeft" ? panelWidth + step : event.key === "ArrowRight" ? panelWidth - step : event.key === "Home" ? maxPanel : event.key === "End" ? minPanel : null;
    if (next === null) return;
    event.preventDefault();
    setPanelWidth(Math.min(maxPanel, Math.max(minPanel, next)));
  };

  const context = useMemo<ScreenShellContextValue>(() => ({
    size, compact, collapsed, setCollapsed, openSidebar, closeSidebar, panelOpen, setPanelOpen, panelDocked: beside, activeId, navigate: (id: string) => navigate(id),
  }), [size, compact, collapsed, setCollapsed, openSidebar, closeSidebar, panelOpen, setPanelOpen, beside, activeId, navigate]);

  /* Width motion for the sidebar, the rail slot and the docked panel. v2 uses one fixed 180ms critically damped curve
   * (criticalEase) that starts gently and ends on time, so the main area resizes in one motion and stops, instead of a spring tail that keeps it
   * reflowing by fractions of a pixel for another 150ms and delays the panel's unmount. */
  const morph: Transition = reduce ? instant : v2 ? widthMotion : motionTokens.spring.snappy;
  const sidebarHidden = compact && !sheetOpen;
  const searchConfig = search === false ? null : search;
  const trimmed = query.trim().toLowerCase();
  const results = trimmed ? allItems.filter(item => item.label.toLowerCase().includes(trimmed)) : null;

  const renderItem = (item: AnyItem, kind: "nav" | "section"): ReactNode => {
    if (item.children?.length) return <SidebarSubmenu key={item.id} item={item} activeId={activeId}
      collapsed={collapsed} reduce={reduce} expand={() => setCollapsed(false)} showTip={showTip} hideTip={hideTip}
      renderItem={child => renderItem(child, "section")} />;
    const active = item.id === activeId;
    const Icon = item.icon;
    const sectionItem = kind === "section" ? item as ScreenShellSectionItem : null;
    const count = item.count;
    // Tone and color tint the icon itself; an item without icon or avatar gets a quiet # glyph, never a coloured dot.
    const tint = sectionItem?.color ?? (sectionItem?.tone ? `var(--tone-${sectionItem.tone})` : undefined);
    const marker = sectionItem?.avatar && !Icon
      // eslint-disable-next-line @next/next/no-img-element
      ? <img className={styles.itemAvatar} src={sectionItem.avatar} alt="" width={16} height={16} />
      : Icon ? <Icon size={16} strokeWidth={1.75} className={styles.itemIcon} data-tone={tint ? "" : undefined} {...(tint ? { style: { "--ss-tone": tint } as CSSProperties } : {})} aria-hidden="true" />
      : <ShellIcon icon={HashtagIcon} className={styles.itemIcon} />;
    const trailing = "dot" in item && item.dot || sectionItem?.unread;
    const href = itemHref?.(item.id), Tag = (href ? "a" : "button") as "a";
    return <Tag key={item.id} {...(href ? { href } : { type: "button" })} data-ss-item="" className={styles.item} data-kind={kind} aria-current={active ? "page" : undefined}
      aria-label={collapsed ? `${item.label}${count !== undefined ? `, ${count}` : ""}` : undefined}
      onClick={event => { if (href && (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)) return; event.preventDefault(); navigate(item.id, event.detail === 0); }}
      onPointerEnter={event => showTip(count !== undefined ? `${item.label} · ${count}` : item.label, event.currentTarget)} onPointerLeave={hideTip}
      onFocus={event => { if (event.currentTarget.matches(":focus-visible")) showTip(item.label, event.currentTarget); }} onBlur={hideTip}>
      {active && <span className={styles.itemActive} aria-hidden="true" />}
      <span className={styles.itemMarker}>{marker}</span>
      <span className={styles.itemLabel}>{item.label}</span>
      {count !== undefined && <span className={styles.itemCount}>{count}</span>}
      {trailing && count === undefined && <span className={styles.itemUnread} aria-label="New" />}
    </Tag>;
  };

  const headerNode = header == null || header === false ? null : isHeaderConfig(header)
    ? <HeaderBar header={header} panelToggle={panel && panel.toggle !== false ? { open: panelOpen, onToggle: () => setPanelOpen(!panelOpen), label: panel.label ?? "Details" } : null} />
    : header;

  const panelHandle = panel && panel.resizable !== false && (
    <div className={styles.handle} role="separator" aria-orientation="vertical" aria-label={`Resize ${(panel.label ?? "details").toLowerCase()} panel`}
      aria-valuenow={Math.round(panelWidth)} aria-valuemin={minPanel} aria-valuemax={maxPanel} tabIndex={0}
      onPointerDown={onHandleDown} onPointerMove={onHandleMove} onPointerUp={onHandleUp} onPointerCancel={onHandleUp} onKeyDown={onHandleKey} onDoubleClick={() => setPanelWidth(null)} />
  );
  const panelClose = panel && <div className={styles.panelSheetTop}>
    <Button ref={panelBackRef} variant="ghost" size="sm" type="button" className={styles.iconButton} aria-label={`Close ${(panel.label ?? "details").toLowerCase()}`} onClick={() => setPanelOpen(false)}>
      <span className={styles.panelClose}><ShellIcon icon={Cancel01Icon} size={16} /></span>
      <span className={styles.panelBack}><ShellIcon icon={ArrowLeft02Icon} size={16} />Back</span>
    </Button>
  </div>;

  return <ShellContext.Provider value={context}>
    <div ref={rootRef} className={cx(styles.root, className)} style={{ ...style, "--ss-panel-w": `${panelWidth}px` } as CSSProperties} data-variant={variant} data-size={size}
      data-collapsed={collapsed ? "" : undefined} data-sheet={sheetOpen ? "" : undefined} data-panel-sheet={panelSheetOpen ? "" : undefined} data-panel-float={panel && panelFloatOpen ? "" : undefined} data-panel-docked={panel && beside && panelOpen ? "" : undefined} data-resizing={resizing ? "" : undefined}>
      <div className={styles.frame}>
        <motion.aside ref={sidebarRef} id={`${uid}-sidebar`} className={styles.sidebar} aria-label={ariaLabel} inert={sidebarHidden || undefined}
          initial={false} animate={{ width: compact ? 288 : collapsed ? RAIL_WIDTH : SIDEBAR_WIDTH }} transition={compact ? instant : morph} onKeyDown={onSidebarKeyDown}>
          {/* Workspace */}
          <div className={styles.top}>
            {/* One button in both states, so the name fades with the width instead of swapping out. In the rail it expands the sidebar. */}
            {showWorkspace && <button type="button" className={styles.workspace} aria-label={collapsed ? "Expand sidebar" : undefined} aria-haspopup={collapsed ? undefined : workspace.panel ? "dialog" : "menu"}
              aria-expanded={collapsed ? undefined : menu?.kind === "workspace"} data-open={menu?.kind === "workspace" ? "" : undefined}
              onClick={event => collapsed ? setCollapsed(false) : openMenu("workspace", event.currentTarget)}
              onPointerEnter={event => showTip("Expand sidebar", event.currentTarget)} onPointerLeave={hideTip}>
              <span className={styles.workspaceMark}>
                <span className={styles.workspaceLogo}>{currentWorkspace.mark ?? <ScreenShellMark name={currentWorkspace.name} tone={currentWorkspace.tone} />}</span>
                <ShellIcon icon={PanelLeftIcon} size={16} className={styles.railExpand} />
              </span>
              <span className={styles.workspaceName}>{currentWorkspace.name}</span>
              <ShellIcon icon={ArrowDown01Icon} size={14} className={styles.workspaceChevron} />
            </button>}
            {!showWorkspace && collapsed && <Button variant="ghost" size="sm" type="button" className={styles.iconButton} aria-label="Expand sidebar" onClick={() => setCollapsed(false)}><ShellIcon icon={PanelLeftIcon} /></Button>}
            {compact
              ? <Button variant="ghost" size="sm" type="button" className={cx(styles.iconButton, styles.topToggle)} aria-label="Close navigation" onClick={closeSidebar}><ShellIcon icon={Cancel01Icon} size={16} /></Button>
              : <Button variant="ghost" size="sm" type="button" className={cx(styles.iconButton, styles.topToggle)} aria-label="Collapse sidebar" tabIndex={collapsed ? -1 : undefined} aria-hidden={collapsed || undefined} onClick={() => setCollapsed(true)}><ShellIcon icon={PanelLeftIcon} size={16} /></Button>}
          </div>

          {/* Search */}
          {searchConfig && <div className={styles.searchRow}>
            {collapsed || searchConfig.onOpen
              ? <button type="button" className={styles.search} onClick={focusSearch} aria-label={collapsed ? "Search" : undefined} aria-keyshortcuts={searchConfig.hotkey === false ? undefined : "Meta+K Control+K"}
                onPointerEnter={event => showTip("Search", event.currentTarget, searchConfig.hotkey === false ? undefined : searchConfig.shortcut ?? "⌘K")} onPointerLeave={hideTip}>
                <ShellIcon icon={Search01Icon} size={16} className={styles.searchIcon} />
                <span className={styles.searchPlaceholder}>{searchConfig.placeholder ?? "Search"}</span>
                <Kbd size="sm" className={styles.kbd} aria-hidden="true">{searchConfig.shortcut ?? "⌘K"}</Kbd>
              </button>
              : <label className={styles.search} data-filled={query ? "" : undefined}>
                <ShellIcon icon={Search01Icon} size={16} className={styles.searchIcon} />
                <input ref={searchRef} className={styles.searchInput} type="search" value={query} placeholder={searchConfig.placeholder ?? "Search"} aria-label={searchConfig.placeholder ?? "Search"}
                  aria-keyshortcuts={searchConfig.hotkey === false ? undefined : "Meta+K Control+K"} autoComplete="off" spellCheck={false}
                  onChange={event => setQuery(event.target.value)}
                  onKeyDown={event => {
                    if (event.key === "Escape") { event.preventDefault(); if (query) setQuery(""); else event.currentTarget.blur(); }
                    if (event.key === "Enter" && results?.[0]) { navigate(results[0].id, true); setQuery(""); }
                    if (event.key === "ArrowDown" && results?.length) { event.preventDefault(); sidebarRef.current?.querySelector<HTMLElement>("[data-ss-item]")?.focus(); }
                  }} />
                {query
                  ? <button type="button" className={styles.searchClear} aria-label="Clear search" onClick={() => { setQuery(""); searchRef.current?.focus(); }}><ShellIcon icon={Cancel01Icon} size={14} /></button>
                  : <Kbd size="sm" className={styles.kbd} aria-hidden="true">{searchConfig.shortcut ?? "⌘K"}</Kbd>}
              </label>}
          </div>}

          {sidebarTop != null && sidebarTop !== false && <RailFold hidden={collapsed} reduce={reduce} className={styles.foldTop}>{sidebarTop}</RailFold>}

          {/* Navigation */}
          <SidebarScroll>
            {results
              ? <div className={styles.results} role="group" aria-label="Search results">
                {results.length
                  ? results.map(item => renderItem(item, nav.includes(item as ScreenShellNavItem) ? "nav" : "section"))
                  : <p className={styles.noResults}>No matches for “{query.trim()}”</p>}
              </div>
              : <>
                <nav className={styles.nav} aria-label="Primary">{nav.map(item => renderItem(item, "nav"))}</nav>
                {groups.map(section => <SidebarSection key={section.id} section={section} hidden={collapsed} reduce={reduce} renderItem={item => renderItem(item, "section")}
                  onExpand={() => setCollapsed(false)} onTip={showTip} onTipEnd={hideTip} />)}
              </>}
            {railPanel && !collapsed && <div className={styles.companionInline}>{railPanel}</div>}
          </SidebarScroll>

          {/* Cards and account */}
          <div className={styles.bottom}>
            {sidebarFooter != null && sidebarFooter !== false && <RailFold hidden={collapsed} reduce={reduce} className={styles.foldFooter}>{sidebarFooter}</RailFold>}
            {cards && <SidebarCards cards={cards} hidden={collapsed} reduce={reduce} />}
            {account && (account.menu?.length
              ? <button type="button" className={styles.account} aria-haspopup="menu" aria-expanded={menu?.kind === "account"} data-open={menu?.kind === "account" ? "" : undefined}
                aria-label={collapsed ? `${account.name}, account menu` : undefined}
                onClick={event => openMenu("account", event.currentTarget)} onPointerEnter={event => showTip(account.name, event.currentTarget)} onPointerLeave={hideTip}>
                <Avatar name={account.name} src={account.avatar} />
                <span className={styles.accountText}><span className={styles.accountName}>{account.name}</span>{account.detail && <span className={styles.accountDetail}>{account.detail}</span>}</span>
                <ShellIcon icon={ArrowUpDownIcon} size={14} className={styles.accountChevron} />
              </button>
              : <div className={styles.account} data-static="">
                <Avatar name={account.name} src={account.avatar} />
                <span className={styles.accountText}><span className={styles.accountName}>{account.name}</span>{account.detail && <span className={styles.accountDetail}>{account.detail}</span>}</span>
              </div>)}
          </div>
        </motion.aside>
        {railPanel && <motion.div className={styles.railSlot} initial={false} inert={!collapsed || undefined}
          animate={{ width: collapsed ? 232 : 0 }} transition={compact ? instant : morph}>
          {collapsed && <div className={styles.companion}>{railPanel}</div>}
        </motion.div>}

        <div className={styles.body}>
          <div className={styles.main} inert={(compact && sheetOpen) || panelSheetOpen || undefined}>
            {headerNode ?? <div className={styles.compactBar}><ScreenShellMenuButton /><span className={styles.compactName}>{currentWorkspace.name}</span></div>}
            {/* The stage lays out exactly like the main column; it is the floating panel's frame, below the header. */}
            <div className={styles.stage}>
              {scroll
                ? <MainScroll padding={padding}>{children}</MainScroll>
                : <div className={styles.static} data-padding={padding}>{children}</div>}
              {(panel ? floating : v2) && <AnimatePresence initial={false}>
                {panel && floating && panelOpen && <motion.aside key="float" className={styles.panel} data-float="" aria-label={panel.label ?? "Details"}
                  initial={{ opacity: 0, x: reduce ? 0 : 12 }}
                  animate={{ opacity: 1, x: 0, transition: reduce ? instant : { x: widthMotion, opacity: { duration: motionTokens.duration.fast, ease: [...motionTokens.ease.standard] } } }}
                  exit={{ opacity: 0, x: reduce ? 0 : 8, transition: reduce ? instant : { duration: motionTokens.duration.exit, ease: [...motionTokens.ease.exit] } }}>
                  {panelHandle}
                  {panelClose}
                  <PanelBody contentKey={panel.contentKey} reduce={reduce}>{panel.content}</PanelBody>
                </motion.aside>}
              </AnimatePresence>}
            </div>
          </div>

          {/* v2 keeps these presences mounted, so a panel that a screen passes only while something is selected still grows in
            * and out (keeping its last content during the exit) instead of popping. v1 renders them only with a panel. */}
          {(panel ? beside : v2) && <AnimatePresence initial={false}>
            {panel && beside && panelOpen && <motion.aside key="panel" className={styles.panel} aria-label={panel.label ?? "Details"}
              initial={{ width: 0, marginLeft: 0, opacity: 0 }} animate={{ width: panelWidth, marginLeft: variant === "inset" ? 8 : 0, opacity: 1 }} exit={{ width: 0, marginLeft: 0, opacity: 0 }}
              transition={resizing ? instant : { ...morph, opacity: reduce ? instant : { duration: motionTokens.duration.fast } }}>
              {panelHandle}
              <PanelBody contentKey={panel.contentKey} reduce={reduce}>{panel.content}</PanelBody>
            </motion.aside>}
          </AnimatePresence>}
          {(panel ? !desk : v2) && <AnimatePresence initial={false}>
            {panel && !desk && <PresenceHold key="sheet" ms={reduce ? 0 : SHEET_EXIT_MS}>
              <aside className={styles.panel} data-sheet="" aria-label={panel.label ?? "Details"} inert={!panelOpen || undefined}>
                {panelClose}
                <PanelBody contentKey={panel.contentKey} reduce={reduce}>{panel.content}</PanelBody>
              </aside>
            </PresenceHold>}
          </AnimatePresence>}
        </div>
      </div>

      {/* Scrims for the two sheets */}
      <div className={styles.scrim} data-for="sidebar" aria-hidden="true" onClick={closeSidebar} />
      <div className={styles.scrim} data-for="panel" aria-hidden="true" onClick={() => setPanelOpen(false)} />

      {tip && collapsed && <span key={tip.label} className={styles.tip} style={{ top: tip.top, left: RAIL_WIDTH + 6 }} role="tooltip">{tip.label}{tip.shortcut && <kbd className={styles.tipKey}>{tip.shortcut}</kbd>}</span>}

      <AnimatePresence>
        {menu?.kind === "workspace" && workspace.panel && <MenuList key="workspace" state={menu} label={currentWorkspace.name} own onClose={closeMenu}>{workspace.panel(closeMenu)}</MenuList>}
        {menu?.kind === "workspace" && !workspace.panel && <MenuList key="workspace" state={menu} label="Workspace" onClose={closeMenu}>
          {options.length > 0 && <div className={styles.menuGroup} role="group" aria-label="Switch workspace">
            {options.map(option => <button key={option.id} type="button" role="menuitemradio" aria-checked={option.id === workspaceId} className={styles.menuItem} data-tall=""
              onClick={() => { setWorkspaceId(option.id); workspace.onSelect?.(option.id); closeMenu(!compact); if (compact) closeSidebar(); }}>
              {option.mark ?? <ScreenShellMark name={option.name} tone={option.tone} size={24} />}
              <span className={styles.menuText}><span className={styles.menuLabel}>{option.name}</span>{option.detail && <span className={styles.menuDetail}>{option.detail}</span>}</span>
              {option.id === workspaceId && <ShellIcon icon={Tick02Icon} size={14} className={styles.menuCheck} />}
            </button>)}
          </div>}
          {workspace.actions && <MenuItems items={workspace.actions.map((item, index) => index === 0 && options.length ? { ...item, separatorBefore: true } : item)} onDone={() => closeMenu(true)} />}
          {!options.length && !workspace.actions?.length && <p className={styles.menuEmpty}>{currentWorkspace.name}</p>}
        </MenuList>}
        {menu?.kind === "account" && account?.menu && <MenuList key="account" state={menu} label="Account" onClose={closeMenu}>
          <div className={styles.menuHead}>
            <Avatar name={account.name} src={account.avatar} />
            <span className={styles.menuText}><span className={styles.menuLabel}>{account.name}</span>{account.detail && <span className={styles.menuDetail}>{account.detail}</span>}</span>
          </div>
          <MenuItems items={account.menu} onDone={() => closeMenu(true)} />
        </MenuList>}
      </AnimatePresence>
    </div>
  </ShellContext.Provider>;
}

/* ------------------------------------------------------------------------------------------------
 * Parts
 * ---------------------------------------------------------------------------------------------- */

/** Keeps an exiting panel sheet mounted while its CSS transition slides it out, then lets AnimatePresence remove it. */
function PresenceHold({ ms, children }: { ms: number; children: ReactNode }) {
  const [present, safeToRemove] = usePresence();
  useEffect(() => {
    if (present || !safeToRemove) return;
    const timer = window.setTimeout(safeToRemove, ms);
    return () => window.clearTimeout(timer);
  }, [present, safeToRemove, ms]);
  return children;
}

/**
 * The panel's scroller. With a contentKey, a new key crossfades the content in place (the old one fades out on top, out of
 * the flow) and scrolls back to the top, so picking another item never closes and reopens the panel.
 */
function PanelBody({ contentKey, reduce, children }: { contentKey?: string | number; reduce: boolean; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { if (contentKey !== undefined) ref.current?.scrollTo({ top: 0 }); }, [contentKey]);
  return <div ref={ref} className={styles.panelInner}>
    {contentKey === undefined ? children : <AnimatePresence initial={false} mode="popLayout">
      <motion.div key={contentKey} className={styles.panelSwap} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
        transition={reduce ? instant : { duration: motionTokens.duration.fast, ease: [...motionTokens.ease.standard] }}>{children}</motion.div>
    </AnimatePresence>}
  </div>;
}

function SidebarScroll({ children }: { children: ReactNode }) {
  const ref = useEdgeFade<HTMLDivElement>();
  return <div ref={ref} className={styles.sidebarScroll}><div className={styles.sidebarScrollInner}>{children}</div></div>;
}

function MainScroll({ padding, children }: { padding: "default" | "none"; children: ReactNode }) {
  const ref = useEdgeFade<HTMLDivElement>();
  return <div ref={ref} className={styles.scroll} data-padding={padding}><div className={styles.content}>{children}</div></div>;
}

/** Keeps app specific content mounted (so its own state survives the rail) and folds it away on the smooth spring while collapsed. */
function RailFold({ hidden, reduce, className, children }: { hidden: boolean; reduce: boolean; className?: string; children: ReactNode }) {
  return <motion.div className={styles.fold} initial={false} animate={{ height: hidden ? 0 : "auto", opacity: hidden ? 0 : 1 }} inert={hidden || undefined} aria-hidden={hidden || undefined}
    transition={reduce ? instant : { height: motionTokens.spring.snappy, opacity: { duration: motionTokens.duration.fast } }}>
    <div className={cx(styles.foldInner, className)}>{children}</div>
  </motion.div>;
}

function SidebarSubmenu({ item, activeId, collapsed, reduce, expand, showTip, hideTip, renderItem }: {
  item: AnyItem; activeId?: string; collapsed: boolean; reduce: boolean; expand: () => void;
  showTip: (label: string, element: HTMLElement) => void; hideTip: () => void;
  renderItem: (item: ScreenShellSectionItem) => ReactNode;
}) {
  const id = useId();
  const selected = destinations(item.children ?? []).some(child => child.id === activeId);
  const [open, setOpen] = useState(item.defaultOpen ?? selected);
  const expanded = open && !collapsed;
  const Glyph = item.icon;
  return <div className={styles.branch}>
    <button type="button" className={styles.item} aria-expanded={expanded} aria-controls={id}
      data-ss-item="" aria-label={collapsed ? item.label : undefined} data-current={selected && !expanded || undefined}
      onPointerEnter={event => showTip(item.label, event.currentTarget)} onPointerLeave={hideTip}
      onClick={() => { if (collapsed) expand(); setOpen(collapsed || !open); }}>
      <span className={styles.itemMarker}>{Glyph ? <Glyph size={16} className={styles.itemIcon} /> : <ShellIcon icon={HashtagIcon} />}</span>
      <span className={styles.itemLabel}>{item.label}</span>
      {item.count !== undefined && <span className={styles.itemCount}>{item.count}</span>}
      <ShellIcon icon={ArrowRight01Icon} size={14} className={styles.sectionChevron} />
    </button>
    <motion.div id={id} initial={false} className={styles.submenu} role="group" aria-label={item.label} inert={!expanded || undefined}
      animate={{ height: expanded ? "auto" : 0, opacity: expanded ? 1 : 0 }}
      transition={reduce ? instant : { height: motionTokens.spring.snappy, opacity: { duration: motionTokens.duration.fast } }}>
      {item.children?.map(renderItem)}
    </motion.div>
  </div>;
}

type SectionProps = {
  section: ScreenShellSection; hidden: boolean; reduce: boolean; renderItem: (item: ScreenShellSectionItem) => ReactNode;
  onExpand: () => void; onTip: (label: string, element: HTMLElement) => void; onTipEnd: () => void;
};

function SidebarSection({ section, hidden, reduce, renderItem, onExpand, onTip, onTipEnd }: SectionProps) {
  const [open, setOpen] = useState(section.defaultOpen ?? true);
  const collapsible = section.collapsible !== false;
  const bodyId = useId();
  const Action = section.action?.icon ?? Add;
  const Icon = section.icon;
  // In the rail a section with an icon keeps it as a row that expands the sidebar; everything else in the section hides.
  const railRow = hidden && Boolean(Icon);
  const heading = <>
    {Icon && <Icon size={16} strokeWidth={1.75} className={styles.sectionIcon} aria-hidden="true" />}
    <span className={styles.sectionText}>{section.label}</span>
  </>;
  return <div className={styles.section} data-hidden={hidden ? "" : undefined} data-icon={Icon ? "" : undefined} inert={(hidden && !Icon) || undefined}>
    <div className={styles.sectionHead}>
      {railRow
        ? <button type="button" className={styles.sectionToggle} aria-label={`${section.label}, expand sidebar`} onClick={onExpand}
          onPointerEnter={event => onTip(section.label, event.currentTarget)} onPointerLeave={onTipEnd}
          onFocus={event => { if (event.currentTarget.matches(":focus-visible")) onTip(section.label, event.currentTarget); }} onBlur={onTipEnd}>{heading}</button>
        : collapsible
          ? <button type="button" className={styles.sectionToggle} aria-expanded={open} aria-controls={bodyId} onClick={() => setOpen(value => !value)}>
            {heading}
            <ShellIcon icon={ArrowRight01Icon} size={14} className={styles.sectionChevron} />
          </button>
          : <span className={styles.sectionLabel}>{heading}</span>}
      {section.action && <Button variant="ghost" size="sm" type="button" className={styles.sectionAction} aria-label={section.action.label} title={section.action.label} onClick={section.action.onSelect} inert={hidden || undefined}><Action size={14} strokeWidth={1.75} aria-hidden="true" /></Button>}
    </div>
    <AnimatePresence initial={false}>
      {open && <motion.div id={bodyId} key="body" className={styles.sectionBody} role="group" aria-label={section.label} inert={hidden || undefined}
        initial={{ height: 0, opacity: 0 }} animate={{ height: railRow ? 0 : "auto", opacity: 1 }}
        exit={{ height: 0, opacity: 0, transition: reduce ? instant : { height: motionTokens.spring.snappy, opacity: { duration: motionTokens.duration.exit } } }}
        transition={reduce ? instant : { height: motionTokens.spring.snappy, opacity: { duration: motionTokens.duration.standard } }}>
        {section.content != null && section.content !== false ? <div className={styles.sectionContent}>{section.content}</div> : section.items.map(renderItem)}
      </motion.div>}
    </AnimatePresence>
  </div>;
}

function SidebarCards({ cards, hidden, reduce }: { cards: ScreenShellCards; hidden: boolean; reduce: boolean }) {
  const [dismissed, setDismissed] = useState(false);
  const { whatsNew, progress } = cards;
  const share = progress ? Math.max(0, Math.min(1, progress.value / (progress.total ?? 100))) : 0;
  const show = !hidden && ((whatsNew && !dismissed) || progress);
  const fold: Transition = reduce ? instant : { height: motionTokens.spring.snappy, opacity: { duration: motionTokens.duration.fast } };
  const progressBody = progress && <>
    <span className={styles.cardRow}>
      <span className={styles.cardTitle}>{progress.title}</span>
      {progress.onSelect && <ShellIcon icon={ArrowRight01Icon} size={14} className={styles.cardArrow} />}
    </span>
    <span className={styles.cardBody}>{progress.detail ?? `${progress.value} of ${progress.total ?? 100}`}</span>
    <span className={styles.bar} role="progressbar" aria-label={progress.title} aria-valuemin={0} aria-valuemax={progress.total ?? 100} aria-valuenow={progress.value}>
      <motion.span className={styles.barFill} initial={false} animate={{ scaleX: share }} transition={reduce ? instant : motionTokens.spring.smooth} />
    </span>
  </>;
  return <AnimatePresence initial={false}>
    {show && <motion.div key="cards" className={styles.cards} initial={{ height: 0, opacity: 0 }} animate={{ height: "auto", opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={fold}>
      <div className={styles.cardsInner}>
        <AnimatePresence initial={false}>
          {whatsNew && !dismissed && <motion.div key="new" className={styles.cardFold} initial={{ height: 0, opacity: 0 }} animate={{ height: "auto", opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={fold}>
            <div className={styles.card}>
              <span className={styles.cardRow}>
                <span className={styles.cardTitle}><span className={styles.cardDot} aria-hidden="true" />{whatsNew.title}</span>
                <Button variant="ghost" size="sm" type="button" className={styles.cardClose} aria-label={`Dismiss ${whatsNew.title}`} onClick={() => { setDismissed(true); whatsNew.onDismiss?.(); }}><ShellIcon icon={Cancel01Icon} size={14} /></Button>
              </span>
              {whatsNew.body && <span className={styles.cardBody}>{whatsNew.body}</span>}
              {whatsNew.action && <Button variant="ghost" size="sm" type="button" className={styles.cardLink} onClick={whatsNew.action.onSelect}>{whatsNew.action.label}<ShellIcon icon={ArrowRight01Icon} size={14} /></Button>}
            </div>
          </motion.div>}
        </AnimatePresence>
        {progress && (progress.onSelect
          ? <Button type="button" variant="secondary" size="sm" className={styles.cardButton} onClick={progress.onSelect}>
              <span className={styles.progressContent}>{progressBody}</span>
            </Button>
          : <div className={styles.card}>{progressBody}</div>)}
      </div>
    </motion.div>}
  </AnimatePresence>;
}

function HeaderBar({ header, panelToggle }: { header: ScreenShellHeader; panelToggle: { open: boolean; onToggle: () => void; label: string } | null }) {
  return <header className={styles.header}>
    <div className={styles.headerRow}>
      <ScreenShellMenuButton />
      <nav className={styles.crumbs} aria-label="Breadcrumb">
        {header.breadcrumbs?.map(crumb => <span key={crumb.id} className={styles.crumb}>
          {crumb.onSelect ? <Button variant="ghost" size="sm" type="button" className={styles.crumbButton} onClick={crumb.onSelect}>{crumb.label}</Button> : <span className={styles.crumbText}>{crumb.label}</span>}
          <ShellIcon icon={ArrowRight01Icon} size={14} className={styles.crumbSep} />
        </span>)}
        <span className={styles.title} aria-current="page">{header.title}</span>
        {header.meta && <span className={styles.meta}>{header.meta}</span>}
      </nav>
      {(header.actions || panelToggle) && <div className={styles.headerActions}>
        {header.actions}
        {panelToggle && <Button variant="ghost" size="sm" type="button" className={styles.iconButton} aria-label={panelToggle.open ? `Hide ${panelToggle.label.toLowerCase()}` : `Show ${panelToggle.label.toLowerCase()}`} aria-pressed={panelToggle.open} onClick={panelToggle.onToggle}><ShellIcon icon={PanelRightIcon} size={16} /></Button>}
      </div>}
    </div>
    {header.below && <div className={styles.headerBelow}>{header.below}</div>}
  </header>;
}

export default ScreenShell;
