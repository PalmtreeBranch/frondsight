"use client";
import { useEffect, useRef, useState } from "react";
import { SearchField } from "@/components/arc/search-field/search-field";
import { useQuery } from "./controls";

export function SearchBox({ label, placeholder }: { label: string; placeholder: string }) {
  const { search, set } = useQuery(), current = search.get("q") ?? "", [value, setValue] = useState(current), timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  return <SearchField label={label} placeholder={placeholder} value={value} onValueChange={next => {
    setValue(next); clearTimeout(timer.current);
    timer.current = setTimeout(() => set({ q: next.trim() || null, page: null }, { replace: true }), 300);
  }} />;
}
