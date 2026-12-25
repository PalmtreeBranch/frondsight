"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentType,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from "react";
import {
  ArrowDown01Icon,
  ArrowRight01Icon,
  ArrowUpDownIcon,
  Cancel01Icon,
  Menu01Icon,
  PanelLeftIcon,
  Tick02Icon,
} from "@hugeicons/core-free-icons";
import { Avatar } from "@/components/arc/avatar/avatar";
import { Icon as ArcIcon } from "@/components/arc/lib/icons";
import styles from "./app-frame.module.css";

export type ScreenShellIcon = ComponentType<{ size?: number | string; strokeWidth?: number | string; className?: string }>;

export interface ScreenShellMenuItem {
  id: string;
  label: string;
  icon?: ScreenShellIcon;
  shortcut?: string;
  danger?: boolean;
  checked?: boolean;
  separatorBefore?: boolean;
  onSelect?: () => void;
}

export interface ScreenShellWorkspaceOption {
  id: string;
  name: string;
  detail?: string;
  mark?: ReactNode;
  group?: string;
  badge?: string;
}

export interface ScreenShellWorkspace {
  name: string;
  detail?: string;
  mark?: ReactNode;
  options?: ScreenShellWorkspaceOption[];
  activeId?: string;
  onSelect?: (id: string) => void;
  actions?: ScreenShellMenuItem[];
}

export interface ScreenShellNavItem {
  id: string;
  label: string;
  icon?: ScreenShellIcon;
  count?: number | string;
}

export interface ScreenShellSectionItem {
  id: string;
  label: string;
  icon?: ScreenShellIcon;
  count?: number | string;
}

export interface ScreenShellSection {
  id: string;
  label: string;
  items: ScreenShellSectionItem[];
  collapsible?: boolean;
  defaultOpen?: boolean;
}

export interface ScreenShellAccount {
  name: string;
  detail?: string;
  avatar?: string;
  menu?: ScreenShellMenuItem[];
}

export interface ScreenShellProps {
  workspace: ScreenShellWorkspace;
  nav: ScreenShellNavItem[];
  sections?: ScreenShellSection[];
  activeId?: string;
  defaultActiveId?: string;
  onNavigate?: (id: string, item: ScreenShellNavItem | ScreenShellSectionItem) => void;
  itemHref?: (id: string) => string;
  account?: ScreenShellAccount;
  sidebarHeader?: ReactNode;
  sidebarFooter?: ReactNode;
  search?: false;
  collapsed?: boolean;
  defaultCollapsed?: boolean;
  onCollapsedChange?: (collapsed: boolean) => void;
  children?: ReactNode;
  className?: string;
  style?: CSSProperties;
  "aria-label"?: string;
}

export type ScreenShellSize = "full" | "compact" | "phone";

export interface ScreenShellContextValue {
  size: ScreenShellSize;
  compact: boolean;
  collapsed: boolean;
  setCollapsed: (collapsed: boolean) => void;
  openSidebar: () => void;
  closeSidebar: () => void;
  activeId: string | undefined;
  navigate: (id: string) => void;
}

const ShellContext = createContext<ScreenShellContextValue | null>(null);

export function useScreenShell(): ScreenShellContextValue {
  const ctx = useContext(ShellContext);
  if (!ctx) throw new Error("useScreenShell must be used inside <ScreenShell>.");
  return ctx;
}

type PopoverState = { kind: "workspace" | "account"; left: number; top?: number; bottom?: number; width: number } | null;

const COMPACT_BP = 900;
const PHONE_BP = 600;

export function ScreenShell({
  workspace,
  nav,
  sections = [],
  activeId: activeProp,
  defaultActiveId,
  onNavigate,
  itemHref,
  account,
  sidebarHeader,
  sidebarFooter,
  collapsed: collapsedProp,
  defaultCollapsed = false,
  onCollapsedChange,
  children,
  className,
  style,
  "aria-label": ariaLabel = "Workspace",
}: ScreenShellProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLElement | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const [frameWidth, setFrameWidth] = useState(1440);
  useLayoutEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    setFrameWidth(el.clientWidth);
    if (typeof ResizeObserver === "undefined") return;
    const obs = new ResizeObserver(([entry]) => setFrameWidth(entry.contentRect.width));
    obs.observe(el);
    return () => obs.disconnect();
  }, []);

  const size: ScreenShellSize = frameWidth < PHONE_BP ? "phone" : frameWidth < COMPACT_BP ? "compact" : "full";
  const compact = size !== "full";

  const [localCollapsed, setLocalCollapsed] = useState(defaultCollapsed);
  const collapsedValue = collapsedProp ?? localCollapsed;
  const setCollapsed = useCallback(
    (next: boolean) => {
      if (collapsedProp === undefined) setLocalCollapsed(next);
      onCollapsedChange?.(next);
    },
    [collapsedProp, onCollapsedChange],
  );
  const collapsed = !compact && collapsedValue;

  const [localActive, setLocalActive] = useState(defaultActiveId ?? nav[0]?.id);
  const activeId = activeProp ?? localActive;
  const [sheetOpen, setSheetOpen] = useState(false);
  const [closedSections, setClosedSections] = useState<Record<string, boolean>>({});
  const [popover, setPopover] = useState<PopoverState>(null);

  const [prevCompact, setPrevCompact] = useState(compact);
  if (prevCompact !== compact) {
    setPrevCompact(compact);
    if (!compact) setSheetOpen(false);
  }

  const allItems = useMemo(
    () => [...nav, ...sections.flatMap(section => section.items)],
    [nav, sections],
  );

  const openSidebar = useCallback(() => setSheetOpen(true), []);
  const closeSidebar = useCallback(() => setSheetOpen(false), []);

  const navigate = useCallback(
    (id: string) => {
      const item = allItems.find(entry => entry.id === id);
      if (!item) return;
      if (activeProp === undefined) setLocalActive(id);
      onNavigate?.(id, item);
      if (compact) setSheetOpen(false);
    },
    [allItems, activeProp, onNavigate, compact],
  );

  useEffect(() => {
    if (!sheetOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !popover) setSheetOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [sheetOpen, popover]);

  useEffect(() => {
    if (!popover) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (menuRef.current?.contains(target) || triggerRef.current?.contains(target)) return;
      setPopover(null);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setPopover(null);
        triggerRef.current?.focus({ preventScroll: true });
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [popover]);

  const togglePopover = (kind: "workspace" | "account", trigger: HTMLElement) => {
    if (popover?.kind === kind) {
      setPopover(null);
      return;
    }
    const root = rootRef.current;
    if (!root) return;
    const rootBox = root.getBoundingClientRect();
    const box = trigger.getBoundingClientRect();
    triggerRef.current = trigger;
    const width = Math.min(rootBox.width - 16, Math.max(240, box.width));
    const narrow = box.width < 120;
    const left = Math.max(8, Math.min(rootBox.width - width - 8, narrow ? box.right - rootBox.left + 8 : box.left - rootBox.left));
    if (kind === "account") {
      setPopover({ kind, left, bottom: Math.max(8, rootBox.bottom - (narrow ? box.bottom : box.top - 6)), width });
    } else {
      setPopover({ kind, left, top: Math.max(8, (narrow ? box.top : box.bottom + 6) - rootBox.top), width });
    }
  };

  const onMenuKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const items = [...(menuRef.current?.querySelectorAll<HTMLElement>("[role^=menuitem]") ?? [])];
    if (!items.length) return;
    const idx = items.indexOf(document.activeElement as HTMLElement);
    const next =
      event.key === "ArrowDown" ? items[(idx + 1) % items.length]
      : event.key === "ArrowUp" ? items[(idx - 1 + items.length) % items.length]
      : event.key === "Home" ? items[0]
      : event.key === "End" ? items[items.length - 1]
      : undefined;
    if (next) {
      event.preventDefault();
      next.focus({ preventScroll: true });
    }
  };

  const options = workspace.options ?? [];
  const hasWorkspaceMenu = options.length > 1 || Boolean(workspace.actions?.length);
  const activeOption = options.find(opt => opt.id === workspace.activeId);
  const currentName = activeOption?.name ?? workspace.name;
  const currentMark = activeOption?.mark ?? workspace.mark;

  const renderItem = (item: ScreenShellNavItem | ScreenShellSectionItem) => {
    const isActive = item.id === activeId;
    const ItemIcon = item.icon;
    const href = itemHref?.(item.id);
    const content = (
      <>
        {ItemIcon && <span className={styles.itemIcon} aria-hidden="true"><ItemIcon size={16} strokeWidth={1.75} /></span>}
        <span className={styles.itemLabel}>{item.label}</span>
        {item.count !== undefined && <span className={styles.itemCount}>{item.count}</span>}
      </>
    );

    if (href) {
      return (
        <a
          key={item.id}
          href={href}
          className={styles.item}
          aria-current={isActive ? "page" : undefined}
          title={collapsed ? item.label : undefined}
          onClick={event => {
            if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
            event.preventDefault();
            navigate(item.id);
          }}
        >
          {content}
        </a>
      );
    }

    return (
      <button
        key={item.id}
        type="button"
        className={styles.item}
        aria-current={isActive ? "page" : undefined}
        title={collapsed ? item.label : undefined}
        onClick={() => navigate(item.id)}
      >
        {content}
      </button>
    );
  };

  const contextValue = useMemo<ScreenShellContextValue>(
    () => ({ size, compact, collapsed, setCollapsed, openSidebar, closeSidebar, activeId, navigate }),
    [size, compact, collapsed, setCollapsed, openSidebar, closeSidebar, activeId, navigate],
  );

  return (
    <ShellContext.Provider value={contextValue}>
      <div
        ref={rootRef}
        className={[styles.shell, className].filter(Boolean).join(" ")}
        style={style}
        data-compact={compact ? "" : undefined}
        data-collapsed={collapsed ? "" : undefined}
        data-sheet-open={sheetOpen ? "" : undefined}
      >
        {compact && sheetOpen && <div className={styles.backdrop} onClick={closeSidebar} aria-hidden="true" />}

        <aside className={styles.sidebar} aria-label={ariaLabel} aria-hidden={compact && !sheetOpen ? true : undefined}>
          <div className={styles.topBar}>
            {hasWorkspaceMenu ? (
              <button
                type="button"
                className={styles.workspaceBtn}
                aria-haspopup="menu"
                aria-expanded={popover?.kind === "workspace"}
                title={collapsed ? currentName : undefined}
                onClick={event => togglePopover("workspace", event.currentTarget)}
              >
                {currentMark}
                <span className={styles.workspaceName}>{currentName}</span>
                <span className={styles.caret} aria-hidden="true"><ArcIcon icon={ArrowUpDownIcon} size={14} /></span>
              </button>
            ) : (
              <div className={styles.workspaceBtn} style={{ cursor: "default" }}>
                {currentMark}
                <span className={styles.workspaceName}>{currentName}</span>
              </div>
            )}

            {compact ? (
              <button type="button" className={styles.collapseBtn} aria-label="Close navigation" onClick={closeSidebar}>
                <ArcIcon icon={Cancel01Icon} size={16} />
              </button>
            ) : (
              <button
                type="button"
                className={styles.collapseBtn}
                aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
                onClick={() => setCollapsed(!collapsed)}
              >
                <ArcIcon icon={PanelLeftIcon} size={16} />
              </button>
            )}
          </div>

          {sidebarHeader && !collapsed && <div className={styles.headerSlot}>{sidebarHeader}</div>}

          <nav className={styles.scroll} aria-label={ariaLabel}>
            {nav.length > 0 && <div className={styles.list}>{nav.map(renderItem)}</div>}
            {sections.map(section => {
              const isOpen = !(closedSections[section.id] ?? (section.defaultOpen === false));
              return (
                <div key={section.id} className={styles.section}>
                  {section.collapsible === false ? (
                    <span className={styles.sectionHeading}>{section.label}</span>
                  ) : (
                    <button
                      type="button"
                      className={styles.sectionHeading}
                      aria-expanded={isOpen}
                      onClick={() => setClosedSections(prev => ({ ...prev, [section.id]: isOpen }))}
                    >
                      <span>{section.label}</span>
                      <ArcIcon icon={isOpen ? ArrowDown01Icon : ArrowRight01Icon} size={14} />
                    </button>
                  )}
                  {(isOpen || collapsed) && <div className={styles.list}>{section.items.map(renderItem)}</div>}
                </div>
              );
            })}
          </nav>

          {sidebarFooter && <div className={styles.footerSlot}>{sidebarFooter}</div>}

          {account && (
            <div className={styles.accountWrap}>
              {account.menu?.length ? (
                <button
                  type="button"
                  className={styles.accountBtn}
                  aria-haspopup="menu"
                  aria-expanded={popover?.kind === "account"}
                  title={collapsed ? account.name : undefined}
                  onClick={event => togglePopover("account", event.currentTarget)}
                >
                  <Avatar name={account.name} src={account.avatar} size="sm" aria-hidden="true" />
                  <span className={styles.accountMeta}>
                    <span className={styles.accountName}>{account.name}</span>
                    {account.detail && <span className={styles.accountDetail}>{account.detail}</span>}
                  </span>
                </button>
              ) : (
                <div className={styles.accountBtn} style={{ cursor: "default" }}>
                  <Avatar name={account.name} src={account.avatar} size="sm" aria-hidden="true" />
                  <span className={styles.accountMeta}>
                    <span className={styles.accountName}>{account.name}</span>
                    {account.detail && <span className={styles.accountDetail}>{account.detail}</span>}
                  </span>
                </div>
              )}
            </div>
          )}
        </aside>

        <div className={styles.viewport}>
          <div className={styles.mobileBar}>
            <button type="button" className={styles.collapseBtn} aria-label="Open navigation" onClick={openSidebar}>
              <ArcIcon icon={Menu01Icon} size={18} />
            </button>
            {currentMark}
            <span className={styles.mobileTitle}>{currentName}</span>
          </div>
          <div className={styles.content}>{children}</div>
        </div>

        {popover && (
          <div
            ref={menuRef}
            role="menu"
            aria-label={popover.kind === "workspace" ? "Switch site or workspace" : "Account menu"}
            className={styles.menu}
            onKeyDown={onMenuKeyDown}
            style={{
              left: popover.left,
              width: popover.width,
              ...(popover.top !== undefined ? { top: popover.top } : {}),
              ...(popover.bottom !== undefined ? { bottom: popover.bottom } : {}),
            }}
          >
            {popover.kind === "workspace" && (
              <>
                {options.map((opt, idx) => {
                  const prevGroup = idx > 0 ? options[idx - 1]?.group : undefined;
                  const showGroup = Boolean(opt.group && opt.group !== prevGroup);
                  return (
                    <div key={opt.id}>
                      {showGroup && <div className={styles.menuGroup}>{opt.group}</div>}
                      <button
                        type="button"
                        role="menuitemradio"
                        aria-checked={opt.id === workspace.activeId}
                        className={styles.menuItem}
                        onClick={() => {
                          setPopover(null);
                          workspace.onSelect?.(opt.id);
                        }}
                      >
                        {opt.mark}
                        <span className={styles.menuText}>
                          <span className={styles.menuLabelRow}>
                            <span className={styles.menuLabel}>{opt.name}</span>
                            {opt.badge && <span className={styles.menuBadge}>{opt.badge}</span>}
                          </span>
                          {opt.detail && <span className={styles.menuSub}>{opt.detail}</span>}
                        </span>
                        {opt.id === workspace.activeId && (
                          <span className={styles.menuCheck} aria-hidden="true"><ArcIcon icon={Tick02Icon} size={14} /></span>
                        )}
                      </button>
                    </div>
                  );
                })}
                {options.length > 0 && workspace.actions?.length ? <div className={styles.menuDivider} role="separator" /> : null}
                {workspace.actions?.map(action => {
                  const ActionIcon = action.icon;
                  return (
                    <div key={action.id}>
                      {action.separatorBefore && <div className={styles.menuDivider} role="separator" />}
                      <button
                        type="button"
                        role="menuitem"
                        className={styles.menuItem}
                        data-danger={action.danger ? "" : undefined}
                        onClick={() => {
                          setPopover(null);
                          action.onSelect?.();
                        }}
                      >
                        {ActionIcon && <ActionIcon size={16} strokeWidth={1.75} />}
                        <span className={styles.menuLabel}>{action.label}</span>
                      </button>
                    </div>
                  );
                })}
              </>
            )}

            {popover.kind === "account" &&
              account?.menu?.map(item => {
                const MenuIcon = item.icon;
                const isToggle = item.checked !== undefined;
                return (
                  <div key={item.id}>
                    {item.separatorBefore && <div className={styles.menuDivider} role="separator" />}
                    <button
                      type="button"
                      role={isToggle ? "menuitemcheckbox" : "menuitem"}
                      aria-checked={item.checked}
                      className={styles.menuItem}
                      data-danger={item.danger ? "" : undefined}
                      onClick={() => {
                        if (!isToggle) setPopover(null);
                        item.onSelect?.();
                      }}
                    >
                      {MenuIcon && <MenuIcon size={16} strokeWidth={1.75} />}
                      <span className={styles.menuLabel}>{item.label}</span>
                      {isToggle && <span className={styles.menuSwitch} aria-hidden="true" />}
                    </button>
                  </div>
                );
              })}
          </div>
        )}
      </div>
    </ShellContext.Provider>
  );
}
