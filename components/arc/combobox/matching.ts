import type { ComboboxOption } from "./combobox";

/**
 * What a list shows for what somebody typed: every option with it in its label or in one of its keywords. Whoever types
 * "India" means the country and not Indiana, so what is called exactly that comes first, then what begins with it.
 * Options with headings keep their order, because each heading stands once.
 */
export function matching(options: ComboboxOption[], typed: string): ComboboxOption[] {
  const query = typed.trim().toLocaleLowerCase();
  if (!query) return options;
  const found = options.flatMap((option) => {
    const terms = [option.label, ...(option.keywords ?? [])].map((term) => term.toLocaleLowerCase());
    if (!terms.some((term) => term.includes(query))) return [];
    return [{ option, rank: terms.includes(query) ? 0 : terms.some((term) => term.startsWith(query)) ? 1 : 2 }];
  });
  return (found.some(({ option }) => option.group) ? found : found.sort((a, b) => a.rank - b.rank)).map(({ option }) => option);
}
