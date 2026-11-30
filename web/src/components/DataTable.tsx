import { useId, type ReactNode } from 'react';

export interface DataTableColumn<T> {
  key: string;
  label: string;
  width?: string;
  sortable?: boolean;
  sortKey?: string;
  isRowHeader?: boolean;
  cellClassName?: string;
  render: (row: T) => ReactNode;
}

interface DataTableProps<T> {
  ariaLabel: string;
  labelledBy?: string;
  columns: Array<DataTableColumn<T>>;
  rows: T[];
  getRowKey: (row: T) => string | number;
  total: number;
  limit: number;
  offset: number;
  loading?: boolean;
  sortBy?: string;
  sortDir?: 'asc' | 'desc';
  onSortChange?: (sortBy: string, sortDir: 'asc' | 'desc') => void;
  onPageChange: (nextOffset: number) => void;
  onLimitChange: (nextLimit: number) => void;
  pageSizeOptions?: number[];
  searchValue?: string;
  searchPlaceholder?: string;
  onSearchChange?: (next: string) => void;
  filters?: ReactNode;
  emptyText?: string;
}

function pageNumbers(current: number, totalPages: number): Array<number | 'ellipsis'> {
  if (totalPages <= 7) {
    return Array.from({ length: totalPages }, (_, i) => i + 1);
  }
  const pages: Array<number | 'ellipsis'> = [1];
  const left = Math.max(2, current - 1);
  const right = Math.min(totalPages - 1, current + 1);

  if (left > 2) pages.push('ellipsis');
  for (let p = left; p <= right; p++) pages.push(p);
  if (right < totalPages - 1) pages.push('ellipsis');
  pages.push(totalPages);
  return pages;
}

export function DataTable<T>({
  ariaLabel,
  labelledBy,
  columns,
  rows,
  getRowKey,
  total,
  limit,
  offset,
  loading = false,
  sortBy,
  sortDir = 'desc',
  onSortChange,
  onPageChange,
  onLimitChange,
  pageSizeOptions = [10, 25, 50, 100],
  searchValue,
  searchPlaceholder = 'Search...',
  onSearchChange,
  filters,
  emptyText = 'No records found.',
}: DataTableProps<T>) {
  const searchId = useId();
  const limitId = useId();

  const safeLimit = Math.max(1, limit);
  const totalPages = Math.max(1, Math.ceil(total / safeLimit));
  const currentPage = Math.min(totalPages, Math.floor(offset / safeLimit) + 1);
  const startItem = total === 0 ? 0 : offset + 1;
  const endItem = Math.min(total, offset + rows.length);

  const handleSort = (col: DataTableColumn<T>) => {
    if (!col.sortable || !onSortChange) return;
    const key = col.sortKey ?? col.key;
    const nextDir: 'asc' | 'desc' =
      sortBy === key && sortDir === 'asc' ? 'desc' : 'asc';
    onSortChange(key, nextDir);
  };

  return (
    <div className="datatable-stack">
      {filters || onSearchChange ? (
        <div className="datatable-toolbar">
          {filters ? <div className="datatable-filters">{filters}</div> : <div />}
          {onSearchChange ? (
            <search>
              <form
                className="search-form"
                onSubmit={(e) => {
                  e.preventDefault();
                }}
              >
                <label htmlFor={searchId} className="visually-hidden">
                  {searchPlaceholder}
                </label>
                <input
                  id={searchId}
                  type="search"
                  placeholder={searchPlaceholder}
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  value={searchValue ?? ''}
                  onChange={(e) => onSearchChange(e.target.value)}
                />
              </form>
            </search>
          ) : null}
        </div>
      ) : null}

      <div
        tabIndex={0}
        role="region"
        aria-label={labelledBy ? undefined : ariaLabel}
        aria-labelledby={labelledBy}
        className={`table-wrapper${loading ? ' is-loading' : ''}`}
      >
        {rows.length === 0 ? (
          <div className="datatable-empty">
            {!loading ? (
              <img
                src="/illu-empty.webp"
                alt=""
                width={480}
                height={480}
                decoding="async"
                className="illu-empty-img"
              />
            ) : null}
            <span>{loading ? 'Loading...' : emptyText}</span>
          </div>
        ) : (
          <table className="data-table">
            <thead>
              <tr>
                {columns.map((col) => {
                  const colSortKey = col.sortKey ?? col.key;
                  const isSorted = Boolean(col.sortable && sortBy === colSortKey);
                  return (
                    <th
                      key={col.key}
                      scope="col"
                      style={col.width ? { inlineSize: col.width } : undefined}
                      aria-sort={
                        isSorted
                          ? sortDir === 'asc'
                            ? 'ascending'
                            : 'descending'
                          : undefined
                      }
                    >
                      {col.sortable && onSortChange ? (
                        <button
                          type="button"
                          className="th-sort-btn"
                          onClick={() => handleSort(col)}
                        >
                          <span>{col.label}</span>
                          <span className="th-sort-icon" aria-hidden="true">
                            {isSorted ? (sortDir === 'asc' ? '↑' : '↓') : '↕'}
                          </span>
                        </button>
                      ) : (
                        col.label
                      )}
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={getRowKey(row)}>
                  {columns.map((col) =>
                    col.isRowHeader ? (
                      <th
                        key={col.key}
                        scope="row"
                        className={col.cellClassName}
                      >
                        {col.render(row)}
                      </th>
                    ) : (
                      <td
                        key={col.key}
                        data-label={col.label}
                        className={col.cellClassName}
                      >
                        {col.render(row)}
                      </td>
                    ),
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <div className="datatable-footer">
        <div className="datatable-meta">
          <span>
            {total === 0
              ? '0 results'
              : `Showing ${startItem}–${endItem} of ${total}`}
          </span>
          <label className="datatable-pagesize" htmlFor={limitId}>
            <span>Rows</span>
            <select
              id={limitId}
              value={safeLimit}
              onChange={(e) => onLimitChange(Number(e.target.value))}
            >
              {pageSizeOptions.map((opt) => (
                <option key={opt} value={opt}>
                  {opt}
                </option>
              ))}
            </select>
          </label>
        </div>

        <nav className="datatable-pagination" aria-label={`${ariaLabel} pagination`}>
          <button
            type="button"
            className="btn btn-sm"
            disabled={currentPage <= 1 || loading}
            onClick={() => onPageChange(Math.max(0, (currentPage - 2) * safeLimit))}
          >
            Prev
          </button>

          {pageNumbers(currentPage, totalPages).map((item, idx) =>
            item === 'ellipsis' ? (
              <span key={`e-${idx}`} className="datatable-ellipsis" aria-hidden="true">
                …
              </span>
            ) : (
              <button
                key={item}
                type="button"
                className={`btn btn-sm ${item === currentPage ? 'btn-primary' : ''}`}
                aria-current={item === currentPage ? 'page' : undefined}
                disabled={loading && item !== currentPage}
                onClick={() => onPageChange((item - 1) * safeLimit)}
              >
                {item}
              </button>
            ),
          )}

          <button
            type="button"
            className="btn btn-sm"
            disabled={currentPage >= totalPages || loading}
            onClick={() => onPageChange(currentPage * safeLimit)}
          >
            Next
          </button>
        </nav>
      </div>
    </div>
  );
}
