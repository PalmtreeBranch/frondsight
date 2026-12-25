"use client";

import { useEffect, useState, useTransition, type CSSProperties, type ReactNode } from "react";
import dynamic from "next/dynamic";
import { useSearchParams } from "next/navigation";
import { ArrowDown02Icon, ArrowUp02Icon } from "@hugeicons/core-free-icons";
import { Button } from "@/components/arc/button/button";
import { Dialog, DialogContent } from "@/components/arc/dialog/dialog";
import { Icon } from "@/components/arc/lib/icons";
import { SearchField } from "@/components/arc/search-field/search-field";
import SegmentedControl from "@/components/arc/segmented-control/segmented-control";
import { useAim, useQuery } from "@/components/app/controls";
import { Download } from "@/components/app/download";
import { useRemembered } from "@/components/app/use-remembered.ts";
import type { Result } from "@/lib/aim.ts";
import { count, money, percent, several, short } from "@/lib/format.ts";
import { flagOf, valueLabel } from "@/lib/labels.ts";
import { UNKNOWN } from "@/lib/query/attribution-math.ts";
import { humanEvent } from "@/lib/query/conditions.ts";
import type { ListRow } from "@/lib/query/outcomes.ts";
import type { BreakdownKey } from "@/lib/query/web.ts";
import { rateOf } from "./metric-board";
import styles from "./analytics.module.css";

const EXTRA_LABELS: Record<string, string> = { page: "Views", event: "Times" };
const displayLabel = (by: BreakdownKey, value: string) => (by === "event" && value !== UNKNOWN ? humanEvent(value) : valueLabel(by, value));
const resultOf = (row: ListRow, result: Result) => row.brought?.[result.key] ?? 0;
const resultWidth = ({ label, unit }: Result) => Math.min(104, Math.max(unit === "money" ? 72 : 64, Math.ceil(label.length * 6.6)));

interface LoadedList {
  id: string;
  rows?: ListRow[];
  failed?: boolean;
}

const CountryMap = dynamic(() => import("@/components/map/country-map").then(mod => mod.CountryMap), {
  ssr: false,
  loading: () => <p className={styles.empty} aria-busy="true">Loading…</p>,
});

const LOOKS = ["list", "map"] as const;

export interface BreakdownTab {
  key: BreakdownKey;
  label: string;
}

export function BreakdownCard({
  siteId,
  title,
  tabs,
  first,
  empty,
  results = [],
  aim = null,
  currency = "EUR",
  map = false,
}: {
  siteId: string;
  title: string;
  tabs: BreakdownTab[];
  first: ListRow[];
  empty: string;
  results?: Result[];
  aim?: string | null;
  currency?: string;
  map?: boolean;
}) {
  const search = useSearchParams();
  const [chosenTab, setChosenTab] = useState<BreakdownKey>(tabs[0].key);
  const [look, setLook] = useRemembered("countries", "list", LOOKS);
  const mapped = map && look === "map";
  const tab: BreakdownKey = mapped ? "country" : chosenTab;
  const [open, setOpen] = useState(false);
  const [result] = useAim(results, aim);
  const [byResult, setByResult] = useState(false);
  const [loaded, setLoaded] = useState<LoadedList>({ id: "" });
  const [all, setAll] = useState<LoadedList>({ id: "" });

  const queryParams = new URLSearchParams(search);
  queryParams.delete("aim");
  queryParams.set("by", tab);
  if (results.length) queryParams.set("results", "1");
  const queryId = queryParams.toString();
  const needsFetch = mapped || tab !== tabs[0].key;
  const fetchLimit = mapped ? 300 : 6;

  const fetchList = async (limit: number) => {
    const response = await fetch(`/api/app/${siteId}/breakdown?${queryId}&limit=${limit}`);
    if (!response.ok) throw new Error();
    return response.json() as Promise<ListRow[]>;
  };

  useEffect(() => {
    if (!needsFetch) return;
    let active = true;
    fetchList(fetchLimit).then(
      rows => { if (active) setLoaded({ id: `${fetchLimit} ${queryId}`, rows }); },
      () => { if (active) setLoaded({ id: `${fetchLimit} ${queryId}`, failed: true }); },
    );
    return () => { active = false; };
  }, [queryId, needsFetch, fetchLimit]); // eslint-disable-line react-hooks/exhaustive-deps

  const state: LoadedList = needsFetch
    ? loaded.id === `${fetchLimit} ${queryId}`
      ? loaded
      : { id: queryId, rows: tab === tabs[0].key ? first : undefined }
    : { id: queryId, rows: first };

  const sortedByResult = byResult && result ? result : undefined;
  const rows = sortedByResult
    ? state.rows && [...state.rows].filter(row => resultOf(row, sortedByResult)).sort((a, b) => resultOf(b, sortedByResult) - resultOf(a, sortedByResult) || b.visitors - a.visitors)
    : state.rows?.filter(row => row.visitors);

  const openModal = () => {
    setOpen(true);
    if (all.id !== queryId || !all.rows) {
      setAll({ id: queryId });
      fetchList(500).then(
        list => setAll({ id: queryId, rows: list }),
        () => setAll({ id: queryId, failed: true }),
      );
    }
  };

  const tabLabel = tabs.find(item => item.key === tab)!.label;
  const emptyText = sortedByResult && state.rows?.length ? `No ${sortedByResult.label.toLowerCase()} in this period.` : empty;

  return (
    <section
      className={styles.card}
      aria-label={title}
      style={result ? ({ "--beside": `${resultWidth(result)}px` } as CSSProperties) : undefined}
    >
      <div className={styles.cardHead}>
        <h2 className={styles.cardTitle}>{title}</h2>
        {(tabs.length > 1 || map) && (
          <SegmentedControl
            label={title}
            options={[
              ...tabs.map(item => ({ value: item.key as string, label: tabs.length > 1 ? item.label : "List" })),
              ...(map ? [{ value: "map", label: "Map" }] : []),
            ]}
            value={mapped ? "map" : tab}
            onValueChange={next => {
              if (map) setLook(next === "map" ? "map" : "list");
              if (next !== "map") setChosenTab(next as BreakdownKey);
            }}
          />
        )}
      </div>

      <div className={styles.insightCols}>
        <span>{mapped ? "Shaded by" : tabLabel}</span>
        {result ? (
          [
            { label: "Visitors", active: !sortedByResult, onClick: () => setByResult(false) },
            { label: result.label, active: Boolean(sortedByResult), onClick: () => setByResult(true) },
          ].map(col => (
            <button
              key={col.label}
              type="button"
              className={styles.colSort}
              aria-pressed={col.active}
              title={`${mapped ? "Shade" : "Sort"} by ${col.label.toLowerCase()}`}
              onClick={col.onClick}
            >
              {col.label}
            </button>
          ))
        ) : (
          <>
            <span>Visitors</span>
            <span>{EXTRA_LABELS[tab] ?? "Share"}</span>
          </>
        )}
      </div>

      {mapped && !state.failed ? (
        <MapPanel rows={rows ?? []} empty={emptyText} loading={!rows} title={title} result={result} sorted={Boolean(sortedByResult)} currency={currency} />
      ) : (
        <CompactRows rows={rows?.slice(0, 5)} failed={state.failed} by={tab} empty={emptyText} result={result} sorted={Boolean(sortedByResult)} currency={currency} />
      )}

      {(state.rows?.length ?? 0) > 0 && ((rows?.length ?? 0) > 5 || result) && (
        <Button variant="ghost" size="sm" type="button" className={styles.cardFoot} aria-label={`Show all: ${title.toLowerCase()}`} onClick={openModal}>
          Show all
        </Button>
      )}

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent title={title} description="Choose a row to filter the whole page by it." className={styles.wideDialog}>
          <div className={styles.screen}>
            <FullBreakdownTable
              list={all.id === queryId ? all : { id: queryId }}
              by={tab}
              label={tabLabel}
              empty={empty}
              results={results}
              result={result}
              currency={currency}
              href={`/api/app/${siteId}/export?${queryId}&report=breakdown`}
              onPick={() => setOpen(false)}
            />
          </div>
        </DialogContent>
      </Dialog>
    </section>
  );
}

function useToggleFilter(by: BreakdownKey, onPick?: () => void) {
  const { search, set } = useQuery();
  const [, start] = useTransition();
  return (value: string) => {
    const active = search.getAll(by).includes(value);
    return {
      active,
      hint: active ? "Remove this filter" : "Filter by this",
      toggle: () => {
        onPick?.();
        start(() => set({ [by]: active ? null : value }));
      },
    };
  };
}

function CompactRows({
  rows,
  failed,
  by,
  empty,
  result,
  sorted,
  currency,
}: {
  rows?: ListRow[];
  failed?: boolean;
  by: BreakdownKey;
  empty: string;
  result?: Result;
  sorted: boolean;
  currency: string;
}) {
  const toggleFilter = useToggleFilter(by);
  const measure = (row: ListRow) => (sorted && result ? resultOf(row, result) : row.visitors);
  const peak = Math.max(...(rows ?? []).map(measure), 0) || 1;

  if (failed) return <p className={styles.empty} role="alert">This list could not be read. Reload the page to try again.</p>;
  return (
    <ul className={styles.list} aria-busy={!rows}>
      {!rows ? (
        <li className={styles.empty}>Loading…</li>
      ) : !rows.length ? (
        <li className={styles.empty}>{empty}</li>
      ) : (
        rows.map(row => {
          const { active, hint, toggle } = toggleFilter(row.value);
          const label = displayLabel(by, row.value);
          const val = result ? resultOf(row, result) : undefined;
          const fullVal = val !== undefined ? (result!.unit === "money" ? money(Math.round(val), currency) : count(val)) : undefined;
          const flag = flagOf(by, row.value);
          const inner = (
            <>
              <span className={styles.bar} data-tone={sorted ? "bars" : undefined} style={{ transform: `scaleX(${Math.max(0, measure(row) / peak).toFixed(4)})` }} aria-hidden="true" />
              <span className={styles.rowTitle}>
                {flag && <span className={styles.flag} aria-hidden="true">{flag}</span>}
                <span className={styles.rowName} title={label}>{label}</span>
              </span>
              <span className={styles.rowValue}>{count(row.visitors)}</span>
              {val !== undefined ? (
                <span className={styles.rowValue} title={fullVal}>
                  {!val ? <i>–</i> : result!.unit === "money" ? short(Math.abs(val) < 10 ? val : Math.round(val)) : fullVal}
                </span>
              ) : (
                <span className={styles.rowValue}>{row.extra !== undefined ? count(row.extra) : percent(row.share)}</span>
              )}
            </>
          );
          return (
            <li key={row.value}>
              {row.value === UNKNOWN ? (
                <div className={styles.listRow} data-still="">{inner}</div>
              ) : (
                <button
                  type="button"
                  className={styles.listRow}
                  aria-current={active ? "true" : undefined}
                  aria-label={`${label}: ${several(row.visitors, "visitor")}${fullVal ? `, ${result!.label.toLowerCase()} ${fullVal}` : ""}. ${hint}`}
                  onClick={toggle}
                >
                  {inner}
                </button>
              )}
            </li>
          );
        })
      )}
    </ul>
  );
}

function MapPanel({
  rows,
  empty,
  loading,
  title,
  result,
  sorted,
  currency,
}: {
  rows: ListRow[];
  empty: string;
  loading: boolean;
  title: string;
  result?: Result;
  sorted: boolean;
  currency: string;
}) {
  const toggleFilter = useToggleFilter("country");
  const { search } = useQuery();
  const known = rows.filter(row => /^[A-Z]{2}$/.test(row.value));
  if (!known.length) return <p className={styles.empty} aria-busy={loading}>{loading ? "Loading…" : empty}</p>;
  const amount = (row: ListRow) => (result!.unit === "money" ? money(Math.round(resultOf(row, result!)), currency) : count(resultOf(row, result!)));
  return (
    <div className={styles.world}>
      <CountryMap
        label={sorted ? `${title} by ${result!.label.toLowerCase()}` : title}
        picked={search.getAll("country")}
        onPick={code => toggleFilter(code).toggle()}
        unit={sorted ? result!.label.toLowerCase() : "visitors"}
        write={sorted && result!.unit === "money" ? value => money(Math.round(value), currency) : undefined}
        rows={known.map(row => ({
          country: row.value,
          value: sorted ? resultOf(row, result!) : row.visitors,
          said: [`${several(row.visitors, "visitor")}, ${percent(row.share)}`, ...(result && resultOf(row, result) ? [`${result.label}: ${amount(row)}`] : [])].join(" · "),
        }))}
      />
    </div>
  );
}

interface ColumnDef {
  key: string;
  label: string;
  hint?: string;
  value: (row: ListRow) => number | null;
  write: (value: number) => string;
}

function FullBreakdownTable({
  list,
  by,
  label,
  empty,
  results,
  result,
  currency,
  href,
  onPick,
}: {
  list: LoadedList;
  by: BreakdownKey;
  label: string;
  empty: string;
  results: Result[];
  result?: Result;
  currency: string;
  href: string;
  onPick: () => void;
}) {
  const [sort, setSort] = useState<{ key: string; up: boolean }>({ key: "visitors", up: false });
  const [searchText, setSearchText] = useState("");
  const toggleFilter = useToggleFilter(by, onPick);

  const amount = (value: number) => money(Math.round(value), currency);
  const toCol = (item: Result): ColumnDef => ({
    key: item.key,
    label: item.label,
    hint: item.hint,
    value: row => resultOf(row, item) || null,
    write: item.unit === "money" ? amount : count,
  });

  const columns: ColumnDef[] = [
    { key: "visitors", label: "Visitors", value: row => row.visitors, write: count },
    ...(result
      ? [
          toCol(result),
          {
            key: "rate",
            label: result.unit === "money" ? "Per visitor" : "Conversion",
            hint: `${result.label} for each visitor`,
            value: (row: ListRow) => {
              const rate = rateOf(result, { visitors: row.visitors, imported: row.imported ?? 0, [result.key]: resultOf(row, result) });
              return !rate || rate < 0 || (result.unit === "count" && rate > 1) ? null : rate;
            },
            write: (value: number) => (result.unit === "money" ? money(Math.round(value * 100) / 100, currency) : percent(value, 1)),
          },
        ]
      : []),
    EXTRA_LABELS[by]
      ? { key: "extra", label: EXTRA_LABELS[by], value: row => row.extra ?? null, write: count }
      : { key: "share", label: "Share", value: row => row.share, write: percent },
    ...results.filter(item => item !== result).map(toCol),
  ];

  if (list.failed) return <p className={styles.empty} role="alert">This list could not be read. Close it and try again.</p>;
  if (!list.rows) return <p className={styles.empty} aria-busy="true">Loading…</p>;

  const q = searchText.trim().toLowerCase();
  const filtered = list.rows.filter(row => !q || displayLabel(by, row.value).toLowerCase().includes(q) || row.value.toLowerCase().includes(q));
  const sortCol = columns.find(c => c.key === sort.key);
  const dir = sort.up ? 1 : -1;
  const sortedRows = [...filtered].sort((a, b) => {
    if (!sortCol) return dir * displayLabel(by, a.value).localeCompare(displayLabel(by, b.value), "en");
    const x = sortCol.value(a);
    const y = sortCol.value(b);
    return x === y ? b.visitors - a.visitors : x === null ? 1 : y === null ? -1 : dir * (x - y);
  });

  const headerBtn = (key: string, name: string, hint?: string) => {
    const active = sort.key === key;
    return (
      <button
        type="button"
        className={styles.sortButton}
        data-on={active ? "" : undefined}
        title={hint}
        onClick={() => setSort({ key, up: active ? !sort.up : key === "name" })}
      >
        <span>{name}</span>
        <span className={styles.sortIcon} aria-hidden="true">
          <Icon icon={active && sort.up ? ArrowUp02Icon : ArrowDown02Icon} size={14} />
        </span>
      </button>
    );
  };
  const ariaSort = (key: string) => (sort.key === key ? (sort.up ? "ascending" : "descending") : undefined);

  return (
    <div className={styles.fullList}>
      <div className={styles.tableTools}>
        <SearchField label={`Find in ${label.toLowerCase()}`} value={searchText} onValueChange={setSearchText} />
        <span className={styles.tableCount}>
          {q ? `${count(sortedRows.length)} of ${count(list.rows.length)}` : list.rows.length >= 500 ? "The 500 with the most visitors, and those that brought the most" : several(sortedRows.length, "row")}
        </span>
        <div className={styles.tableGet}><Download href={href} /></div>
      </div>

      {!sortedRows.length ? (
        <p className={styles.empty}>{q ? "Nothing here is called that." : empty}</p>
      ) : (
        <div className={styles.tableScroll} tabIndex={0} role="region" aria-label={label}>
          <table className={styles.table}>
            <thead>
              <tr>
                <th scope="col" className={styles.colName} aria-sort={ariaSort("name")}>{headerBtn("name", label)}</th>
                {columns.map(col => (
                  <th key={col.key} scope="col" aria-sort={ariaSort(col.key)}>{headerBtn(col.key, col.label, col.hint)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {sortedRows.map(row => {
                const { active, hint, toggle } = toggleFilter(row.value);
                const name = displayLabel(by, row.value);
                const flag = flagOf(by, row.value);
                const content = (
                  <>
                    {flag && <span className={styles.flag} aria-hidden="true">{flag}</span>}
                    <span className={styles.rowName} title={name}>{name}</span>
                  </>
                );
                const isUnknown = row.value === UNKNOWN;
                return (
                  <tr key={row.value} className={isUnknown ? undefined : styles.tr} aria-current={active ? "true" : undefined} onClick={isUnknown ? undefined : toggle}>
                    <td className={styles.colName}>
                      {isUnknown ? (
                        <span className={styles.cellButton} data-still="">{content}</span>
                      ) : (
                        <button
                          type="button"
                          className={styles.cellButton}
                          aria-label={`${name}. ${hint}`}
                          onClick={event => {
                            event.stopPropagation();
                            toggle();
                          }}
                        >
                          {content}
                        </button>
                      )}
                    </td>
                    {columns.map(col => {
                      const val = col.value(row);
                      return <td key={col.key}>{val === null ? <span className={styles.cellMuted}>–</span> : col.write(val)}</td>;
                    })}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export function BreakdownGrid({ children }: { children: ReactNode }) {
  return (
    <div className={styles.screen}>
      <div className={styles.insights}>{children}</div>
    </div>
  );
}
