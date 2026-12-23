/** A picker row: a key and, optionally, how often it occurs. */
export type FreqItem = { key: string; count?: number };

/** A row with its count (0 where none was given). */
export type CountedItem = { key: string; count: number };

/** Picker rows: items, a count per key, or names only. */
export type FreqItems = FreqItem[] | Record<string, number> | string[];

export function normalizeItems(items: FreqItems): CountedItem[] {
  if (Array.isArray(items)) {
    return items.map((i) =>
      typeof i === "string" ? { key: i, count: 0 } : { key: i.key, count: i.count ?? 0 },
    );
  }
  return Object.entries(items).map(([key, count]) => ({ key, count }));
}

/** Whether every item has a count: a record, or items that all carry one. */
export function itemsHaveCounts(items: FreqItems): boolean {
  if (!Array.isArray(items)) return true;
  return items.every((i) => typeof i !== "string" && i.count != null);
}

export function sortByCountDesc(items: CountedItem[]): CountedItem[] {
  return [...items].sort((a, b) => b.count - a.count || a.key.localeCompare(b.key));
}

export function sortByName(items: CountedItem[]): CountedItem[] {
  return [...items].sort((a, b) => a.key.localeCompare(b.key));
}

export function filterByQuery(items: CountedItem[], query: string): CountedItem[] {
  const q = query.trim().toLowerCase();
  if (q === "") return items;
  return items.filter((i) => i.key.toLowerCase().includes(q));
}

export function selectTopN(items: CountedItem[], n: number): Set<string> {
  return new Set(
    sortByCountDesc(items)
      .slice(0, Math.max(0, n))
      .map((i) => i.key),
  );
}

export function toggle(set: Set<string>, key: string): Set<string> {
  const next = new Set(set);
  if (next.has(key)) next.delete(key);
  else next.add(key);
  return next;
}
