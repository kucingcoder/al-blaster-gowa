import { useCallback, useEffect, useRef, useState } from 'react';
import type { PaginatedResponse } from '../types';

export interface ServerTableOptions<T, F> {
  initialLimit?: number;
  initialSortBy?: string;
  initialSortDir?: 'asc' | 'desc';
  filters: F;
  externalSearch?: string;
  refreshTick?: number;
  fetcher: (params: {
    limit: number;
    offset: number;
    search: string;
    sort_by: string;
    sort_dir: 'asc' | 'desc';
    filters: F;
  }) => Promise<PaginatedResponse<T>>;
}

export function useServerTable<T, F>({
  initialLimit = 25,
  initialSortBy = 'id',
  initialSortDir = 'desc',
  filters,
  externalSearch,
  refreshTick = 0,
  fetcher,
}: ServerTableOptions<T, F>) {
  const [items, setItems] = useState<T[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [limit, setLimit] = useState(initialLimit);
  const [offset, setOffset] = useState(0);
  const [sortBy, setSortBy] = useState(initialSortBy);
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>(initialSortDir);
  const [search, setSearch] = useState(externalSearch ?? '');
  const [debouncedSearch, setDebouncedSearch] = useState(externalSearch ?? '');
  const [localTick, setLocalTick] = useState(0);

  const reqSeqRef = useRef(0);
  const fetcherRef = useRef(fetcher);
  fetcherRef.current = fetcher;

  useEffect(() => {
    if (externalSearch !== undefined && externalSearch !== search) {
      setSearch(externalSearch);
      setDebouncedSearch(externalSearch);
      setOffset(0);
    }
  }, [externalSearch]);

  useEffect(() => {
    if (search === '') {
      setDebouncedSearch('');
      setOffset(0);
      return;
    }
    const timer = window.setTimeout(() => {
      setDebouncedSearch(search);
      setOffset(0);
    }, 260);
    return () => window.clearTimeout(timer);
  }, [search]);

  const filtersKey = JSON.stringify(filters);
  const prevFiltersKeyRef = useRef(filtersKey);
  useEffect(() => {
    if (prevFiltersKeyRef.current !== filtersKey) {
      prevFiltersKeyRef.current = filtersKey;
      setOffset(0);
    }
  }, [filtersKey]);

  const load = useCallback(async () => {
    const seq = ++reqSeqRef.current;
    setLoading(true);
    try {
      const res = await fetcherRef.current({
        limit,
        offset,
        search: debouncedSearch.trim(),
        sort_by: sortBy,
        sort_dir: sortDir,
        filters,
      });
      if (seq !== reqSeqRef.current) return;
      if (res.total > 0 && offset >= res.total) {
        const lastOffset = Math.max(0, Math.floor((res.total - 1) / limit) * limit);
        setOffset(lastOffset);
        return;
      }
      setItems(res.items);
      setTotal(res.total);
    } catch {
      // keep previous rows on transient error
    } finally {
      if (seq === reqSeqRef.current) {
        setLoading(false);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [limit, offset, debouncedSearch, sortBy, sortDir, filtersKey, refreshTick, localTick]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleSortChange = useCallback((nextSortBy: string, nextSortDir: 'asc' | 'desc') => {
    setSortBy(nextSortBy);
    setSortDir(nextSortDir);
    setOffset(0);
  }, []);

  const handleLimitChange = useCallback((nextLimit: number) => {
    setLimit(nextLimit);
    setOffset(0);
  }, []);

  const refresh = useCallback(() => {
    setLocalTick((t) => t + 1);
  }, []);

  return {
    items,
    total,
    loading,
    limit,
    offset,
    sortBy,
    sortDir,
    search,
    setSearch,
    setOffset,
    handleSortChange,
    handleLimitChange,
    refresh,
  };
}
