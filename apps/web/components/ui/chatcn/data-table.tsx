"use client"

import { useVirtualizer } from "@tanstack/react-virtual"
import * as React from "react"
import { Button } from "@/components/ui/chatcn/button"
import { Spinner } from "@/components/ui/chatcn/spinner"
import { StreamingCaret } from "@/components/ui/chatcn/streaming-caret"
import { Tooltip } from "@/components/ui/chatcn/tooltip"
import {
  AlignJustifyIcon,
  ArrowDownIcon,
  ArrowUpDownIcon,
  ArrowUpIcon,
  CheckIcon,
  CircleXIcon,
  MinusIcon,
  RotateCcwIcon,
  Rows2Icon,
  TableIcon,
} from "@/lib/chatcn-icons"
import { cn } from "@/lib/utils"

/* -------------------------------------------------------------------------------------------------
 * Types
 * -----------------------------------------------------------------------------------------------*/

type DataTableColumnType = "text" | "number" | "currency" | "percent" | "date" | "status"
type DataTableStatusTone = "green" | "red" | "amber" | "blue" | "neutral"
type DataTableDensity = "compact" | "comfortable"
type DataTableSortDirection = "asc" | "desc"
type DataTableRow = Record<string, unknown>

interface DataTableSort {
  columnId: string
  direction: DataTableSortDirection
}

interface DataTableColumn<Row extends DataTableRow = DataTableRow> {
  /** Key in each row object, unless `accessor` reads the value. */
  id: string
  /** Sentence case header label. */
  header: string
  /** Picks formatting, alignment and sorting. Defaults to `text`. */
  type?: DataTableColumnType
  /** Width in px. Reserved up front, so streaming rows never reflow the table. */
  width?: number
  /** Smallest width a resize can reach. Defaults to 72. */
  minWidth?: number
  /** Override the alignment. Numbers, currency and percent align to the end. */
  align?: "start" | "end"
  /** ISO 4217 code for `currency` columns. Defaults to `USD`. */
  currency?: string
  /** Fraction digits for numbers, currency and percent. */
  decimals?: number
  /** Show a plus sign on positive numbers and percents, for changes. */
  signed?: boolean
  /** `Intl.DateTimeFormat` options for `date` columns. */
  dateFormat?: Intl.DateTimeFormatOptions
  /** Labels and tones for `status` values, keyed by the raw value. */
  statuses?: Record<string, { label: string; tone?: DataTableStatusTone }>
  /** Defaults to true. */
  sortable?: boolean
  /** Defaults to true. */
  resizable?: boolean
  /** Reads the cell value from the row. Defaults to `row[id]`. */
  accessor?: (row: Row) => unknown
  /** Custom cell content. The raw value still drives sorting. */
  cell?: (value: unknown, row: Row) => React.ReactNode
  /**
   * Wrap long text onto more lines instead of truncating with an ellipsis. Rows grow to fit and
   * every cell aligns to the first line.
   */
  wrap?: boolean
}

interface DataTableProps<Row extends DataTableRow = DataTableRow>
  extends Omit<React.ComponentProps<"div">, "title" | "children"> {
  columns: DataTableColumn<Row>[]
  rows: Row[]
  /** Stable id per row. Defaults to `row.id`, then the index. */
  getRowId?: (row: Row, index: number) => string
  /** Header title. Pass `null` to hide the header row. */
  title?: React.ReactNode
  /** Name for the table region when the title is not a string. */
  label?: string
  /** Extra header controls, before the density toggle. */
  actions?: React.ReactNode
  /** Locale for numbers and dates. Defaults to `en-US`. */
  locale?: string
  /** The model is still writing rows: shows a trailing "Generating rows…" row. */
  streaming?: boolean
  /** Skeleton rows while the first result loads. */
  loading?: boolean
  /** Replaces the rows with this message. Say how to fix it. */
  error?: React.ReactNode
  onRetry?: () => void
  /** Shown when there are no rows. Defaults to "No rows". */
  emptyText?: React.ReactNode
  sort?: DataTableSort | null
  defaultSort?: DataTableSort | null
  onSortChange?: (sort: DataTableSort | null) => void
  /** Adds a checkbox column, a select all box and a selected count in the header. */
  selectable?: boolean
  selectedIds?: string[]
  defaultSelectedIds?: string[]
  onSelectedIdsChange?: (ids: string[]) => void
  /** Header controls shown while rows are selected, for example Export or Draft emails. */
  selectionActions?: (ids: string[]) => React.ReactNode
  density?: DataTableDensity
  defaultDensity?: DataTableDensity
  onDensityChange?: (density: DataTableDensity) => void
  /** Show the density toggle in the header. Defaults to true. */
  densityToggle?: boolean
  columnWidths?: Record<string, number>
  defaultColumnWidths?: Record<string, number>
  onColumnWidthsChange?: (widths: Record<string, number>) => void
  /** Keep the first column in view while scrolling sideways. Defaults to true. */
  stickyFirstColumn?: boolean
  /** Height before the body scrolls under the sticky header. Number means px. Default 440. */
  maxHeight?: number | string
  /** Virtualize above this many rows. `false` turns it off. Default 200. */
  virtualizeAfter?: number | false
  /** `plain` sits inside a surface you already have. */
  variant?: "card" | "plain"
}

/* -------------------------------------------------------------------------------------------------
 * Helpers
 * -----------------------------------------------------------------------------------------------*/

const DEFAULT_WIDTH: Record<DataTableColumnType, number> = {
  text: 200,
  number: 112,
  currency: 128,
  percent: 104,
  date: 132,
  status: 136,
}

const ROW_HEIGHT: Record<DataTableDensity, number> = { compact: 32, comfortable: 40 }
const SELECT_WIDTH = 40
const MIN_WIDTH = 72
const RESIZE_STEP = 16

const isNumeric = (type: DataTableColumnType) =>
  type === "number" || type === "currency" || type === "percent"

const isEmpty = (value: unknown) => value === null || value === undefined || value === ""

function useControllable<T>(value: T | undefined, initial: T, onChange?: (v: T) => void) {
  const [inner, setInner] = React.useState(initial)
  const controlled = value !== undefined
  const current = controlled ? value : inner
  const set = React.useCallback(
    (next: T) => {
      if (!controlled) setInner(next)
      onChange?.(next)
    },
    [controlled, onChange],
  )
  return [current, set] as const
}

function readValue<Row extends DataTableRow>(column: DataTableColumn<Row>, row: Row) {
  return column.accessor ? column.accessor(row) : row[column.id]
}

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/

function toTime(value: unknown) {
  if (value instanceof Date) return value.getTime()
  if (typeof value === "number") return value
  if (typeof value === "string") return Date.parse(value)
  return Number.NaN
}

function toNumber(value: unknown) {
  if (typeof value === "number") return value
  if (typeof value === "string" && value.trim() !== "") return Number(value)
  return Number.NaN
}

function statusLabel<Row extends DataTableRow>(column: DataTableColumn<Row>, value: unknown) {
  const key = String(value)
  return column.statuses?.[key]?.label ?? key
}

/** Sorts a copy. NULLs always sink to the bottom, whatever the direction. */
function sortRows<Row extends DataTableRow>(
  rows: Row[],
  column: DataTableColumn<Row> | undefined,
  direction: DataTableSortDirection,
  collator: Intl.Collator,
) {
  if (!column) return rows
  const type = column.type ?? "text"
  const sign = direction === "asc" ? 1 : -1
  const key = (row: Row): number | string | null => {
    const value = readValue(column, row)
    if (isEmpty(value)) return null
    if (isNumeric(type)) {
      const n = toNumber(value)
      return Number.isNaN(n) ? null : n
    }
    if (type === "date") {
      const t = toTime(value)
      return Number.isNaN(t) ? null : t
    }
    if (type === "status") return statusLabel(column, value)
    return String(value)
  }
  const keyed = rows.map((row) => ({ row, key: key(row) }))
  keyed.sort((a, b) => {
    if (a.key === null && b.key === null) return 0
    if (a.key === null) return 1
    if (b.key === null) return -1
    if (typeof a.key === "number" && typeof b.key === "number") return (a.key - b.key) * sign
    return collator.compare(String(a.key), String(b.key)) * sign
  })
  return keyed.map((k) => k.row)
}

function useFormatters(locale: string) {
  return React.useMemo(() => {
    const cache = new Map<string, Intl.NumberFormat | Intl.DateTimeFormat>()
    const number = (options: Intl.NumberFormatOptions) => {
      const id = `n${JSON.stringify(options)}`
      let f = cache.get(id) as Intl.NumberFormat | undefined
      if (!f) {
        f = new Intl.NumberFormat(locale, options)
        cache.set(id, f)
      }
      return f
    }
    const date = (options: Intl.DateTimeFormatOptions) => {
      const id = `d${JSON.stringify(options)}`
      let f = cache.get(id) as Intl.DateTimeFormat | undefined
      if (!f) {
        f = new Intl.DateTimeFormat(locale, options)
        cache.set(id, f)
      }
      return f
    }
    return { number, date }
  }, [locale])
}

type Formatters = ReturnType<typeof useFormatters>

/** Cell text for a typed value. Returns null for values that render the NULL badge. */
function formatValue<Row extends DataTableRow>(
  column: DataTableColumn<Row>,
  value: unknown,
  f: Formatters,
): string | null {
  if (isEmpty(value)) return null
  const type = column.type ?? "text"
  const sign = column.signed ? ("exceptZero" as const) : ("auto" as const)
  if (type === "number" || type === "currency" || type === "percent") {
    const n = toNumber(value)
    if (Number.isNaN(n)) return String(value)
    if (type === "currency") {
      const digits = column.decimals ?? 0
      return f
        .number({
          style: "currency",
          currency: column.currency ?? "USD",
          minimumFractionDigits: digits,
          maximumFractionDigits: digits,
          signDisplay: sign,
        })
        .format(n)
    }
    if (type === "percent") {
      const digits = column.decimals ?? 0
      return f
        .number({
          style: "percent",
          minimumFractionDigits: digits,
          maximumFractionDigits: digits,
          signDisplay: sign,
        })
        .format(n)
    }
    return f.number({ maximumFractionDigits: column.decimals ?? 2, signDisplay: sign }).format(n)
  }
  if (type === "date") {
    const t = toTime(value)
    if (Number.isNaN(t)) return String(value)
    // A bare date is a calendar day, not an instant: format it in UTC so it never shifts a day.
    const utc = typeof value === "string" && DATE_ONLY.test(value)
    return f
      .date({
        ...(column.dateFormat ?? { month: "short", day: "numeric", year: "numeric" }),
        ...(utc ? { timeZone: "UTC" } : {}),
      })
      .format(t)
  }
  if (type === "status") return statusLabel(column, value)
  return String(value)
}

const TONE_DOT: Record<DataTableStatusTone, string> = {
  green: "bg-chatcn-green",
  red: "bg-chatcn-red",
  amber: "bg-chatcn-amber",
  blue: "bg-chatcn-blue",
  neutral: "bg-chatcn-fg-faint",
}

/* -------------------------------------------------------------------------------------------------
 * Small parts
 * -----------------------------------------------------------------------------------------------*/

function NullBadge() {
  return (
    <span className="rounded-chatcn-xs bg-chatcn-fill text-chatcn-fg-subtle chatcn-text-12 px-1 font-mono">
      <span aria-hidden="true">NULL</span>
      <span className="sr-only">null</span>
    </span>
  )
}

function SelectBox({
  checked,
  indeterminate,
  label,
  onCheckedChange,
}: {
  checked: boolean
  indeterminate?: boolean
  label: string
  /** `shift` is true when the toggle came from a shift click, for range selection. */
  onCheckedChange: (checked: boolean, shift: boolean) => void
}) {
  return (
    // A plain checkbox button: Base UI and Radix checkboxes differ on indeterminate and on
    // passing the click event, and shift click range selection needs the event.
    // biome-ignore lint/a11y/useSemanticElements: an input cannot report a shift click or a mixed state the same way across browsers
    <button
      type="button"
      role="checkbox"
      aria-checked={indeterminate ? "mixed" : checked}
      aria-label={label}
      data-checked={checked && !indeterminate ? "" : undefined}
      data-indeterminate={indeterminate ? "" : undefined}
      onClick={(event) => onCheckedChange(indeterminate ? true : !checked, event.shiftKey)}
      className={cn(
        "chatcn-focus rounded-chatcn-xs relative grid size-4 shrink-0 place-items-center outline-none",
        "text-chatcn-accent-fg shadow-[inset_0_0_0_1px_var(--chatcn-border-strong)]",
        "ease-chatcn-out transition-[background-color,box-shadow] duration-150",
        "data-[checked]:bg-chatcn-accent data-[indeterminate]:bg-chatcn-accent data-[checked]:shadow-none data-[indeterminate]:shadow-none",
        // 32 px hit area around a 16 px box, 44 px on touch.
        "after:absolute after:-inset-2 after:content-[''] pointer-coarse:after:-inset-3.5",
        "forced-colors:outline-1 forced-colors:outline-solid",
      )}
    >
      {checked || indeterminate ? (
        <span aria-hidden="true" className="grid place-items-center [&_svg]:size-3">
          {indeterminate ? <MinusIcon strokeWidth={2} /> : <CheckIcon strokeWidth={2} />}
        </span>
      ) : null}
    </button>
  )
}

function DensityToggle({
  density,
  onChange,
}: {
  density: DataTableDensity
  onChange: (density: DataTableDensity) => void
}) {
  const options = [
    { value: "compact", label: "Compact rows", icon: <AlignJustifyIcon /> },
    { value: "comfortable", label: "Comfortable rows", icon: <Rows2Icon /> },
  ] as const
  return (
    <fieldset
      aria-label="Row density"
      data-slot="data-table-density"
      className="bg-chatcn-fill rounded-chatcn-md flex h-7 shrink-0 items-center gap-0.5 p-0.5"
    >
      {options.map((option) => (
        <Tooltip key={option.value} content={option.label}>
          <button
            type="button"
            aria-label={option.label}
            aria-pressed={density === option.value}
            onClick={() => onChange(option.value)}
            className={cn(
              "chatcn-focus rounded-chatcn-sm grid h-full w-7 place-items-center [&_svg]:size-3.5",
              "text-chatcn-fg-subtle ease-chatcn-standard hover:text-chatcn-fg transition-colors duration-150",
              "aria-pressed:bg-chatcn-card aria-pressed:text-chatcn-fg aria-pressed:shadow-chatcn-xs",
            )}
          >
            {option.icon}
          </button>
        </Tooltip>
      ))}
    </fieldset>
  )
}

/** Header glyph. Swaps with the kit's blur crossfade as the table loads, streams or fails. */
function DataTableGlyph({ state }: { state: "idle" | "busy" | "error" }) {
  const glyph = state === "busy" ? <Spinner /> : state === "error" ? <CircleXIcon /> : <TableIcon />
  return (
    <span
      className={cn(
        "grid size-4 shrink-0 place-items-center [&_svg]:size-4",
        state === "busy"
          ? "text-chatcn-blue"
          : state === "error"
            ? "text-chatcn-red"
            : "text-chatcn-fg-subtle",
      )}
    >
      <span
        key={state}
        className="grid place-items-center motion-safe:animate-[chatcn-swap_150ms_var(--chatcn-ease-out)]"
      >
        {glyph}
      </span>
    </span>
  )
}

function ResizeHandle({
  label,
  width,
  min,
  onResize,
  onReset,
}: {
  label: string
  width: number
  min: number
  onResize: (width: number) => void
  onReset: () => void
}) {
  const [dragging, setDragging] = React.useState(false)
  const start = React.useRef({ x: 0, width: 0, rtl: false })

  return (
    // biome-ignore lint/a11y/useSemanticElements: a focusable separator is the APG pattern for a splitter
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuenow={Math.round(width)}
      aria-valuemin={min}
      tabIndex={0}
      data-slot="data-table-resize"
      data-dragging={dragging ? "" : undefined}
      onPointerDown={(event) => {
        if (event.button !== 0) return
        event.preventDefault()
        event.stopPropagation()
        const el = event.currentTarget
        el.setPointerCapture(event.pointerId)
        start.current = {
          x: event.clientX,
          width,
          rtl: getComputedStyle(el).direction === "rtl",
        }
        setDragging(true)
      }}
      onPointerMove={(event) => {
        if (!dragging) return
        const delta = event.clientX - start.current.x
        onResize(Math.max(min, start.current.width + (start.current.rtl ? -delta : delta)))
      }}
      onPointerUp={(event) => {
        event.currentTarget.releasePointerCapture(event.pointerId)
        setDragging(false)
      }}
      onPointerCancel={() => setDragging(false)}
      onDoubleClick={onReset}
      onClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        const rtl = getComputedStyle(event.currentTarget).direction === "rtl"
        const step = event.shiftKey ? RESIZE_STEP * 4 : RESIZE_STEP
        let next: number | undefined
        if (event.key === "ArrowRight") next = width + (rtl ? -step : step)
        else if (event.key === "ArrowLeft") next = width + (rtl ? step : -step)
        else if (event.key === "Home") next = min
        else if (event.key === "Enter") {
          event.preventDefault()
          onReset()
          return
        }
        if (next === undefined) return
        event.preventDefault()
        onResize(Math.max(min, next))
      }}
      className={cn(
        "group/resize absolute inset-y-0 -end-0.5 z-[1] w-1 cursor-col-resize touch-none outline-none select-none",
        "before:absolute before:inset-y-1.5 before:start-1/2 before:w-px before:-translate-x-1/2 before:content-['']",
        "before:bg-transparent before:transition-colors before:duration-150",
        "hover:before:bg-chatcn-border-strong focus-visible:before:bg-chatcn-accent data-[dragging]:before:bg-chatcn-accent",
        "pointer-coarse:w-3",
      )}
    />
  )
}

/* -------------------------------------------------------------------------------------------------
 * DataTable
 * -----------------------------------------------------------------------------------------------*/

/**
 * A table the model generates: typed columns that format themselves, sort, resize and a sticky
 * first column. Rows stream in under widths reserved up front, so nothing reflows while the
 * model writes. Selection, density and virtualization above 200 rows are built in.
 */
function DataTable<Row extends DataTableRow = DataTableRow>({
  columns,
  rows,
  getRowId,
  title = "Results",
  label,
  actions,
  locale = "en-US",
  streaming = false,
  loading = false,
  error,
  onRetry,
  emptyText = "No rows",
  sort: sortProp,
  defaultSort = null,
  onSortChange,
  selectable = false,
  selectedIds: selectedProp,
  defaultSelectedIds = [],
  onSelectedIdsChange,
  selectionActions,
  density: densityProp,
  defaultDensity = "compact",
  onDensityChange,
  densityToggle = true,
  columnWidths: widthsProp,
  defaultColumnWidths = {},
  onColumnWidthsChange,
  stickyFirstColumn = true,
  maxHeight = 440,
  virtualizeAfter = 200,
  variant = "card",
  className,
  ...props
}: DataTableProps<Row>) {
  const [sort, setSort] = useControllable<DataTableSort | null>(sortProp, defaultSort, onSortChange)
  const [selected, setSelected] = useControllable(
    selectedProp,
    defaultSelectedIds,
    onSelectedIdsChange,
  )
  const [density, setDensity] = useControllable(densityProp, defaultDensity, onDensityChange)
  const [widths, setWidths] = useControllable(widthsProp, defaultColumnWidths, onColumnWidthsChange)

  const f = useFormatters(locale)
  const collator = React.useMemo(
    () => new Intl.Collator(locale, { numeric: true, sensitivity: "base" }),
    [locale],
  )

  const idOf = React.useCallback(
    (row: Row, index: number) =>
      getRowId ? getRowId(row, index) : row.id !== undefined ? String(row.id) : String(index),
    [getRowId],
  )

  // Ids are taken from the original order, so sorting never changes which row is which.
  const entries = React.useMemo(
    () => rows.map((row, index) => ({ row, id: idOf(row, index) })),
    [rows, idOf],
  )
  const sortColumn = sort ? columns.find((c) => c.id === sort.columnId) : undefined
  const sorted = React.useMemo(() => {
    if (!sort || !sortColumn) return entries
    const order = sortRows(
      entries.map((e) => e.row),
      sortColumn,
      sort.direction,
      collator,
    )
    const byRow = new Map(entries.map((e) => [e.row, e]))
    return order.map((row) => byRow.get(row) as { row: Row; id: string })
  }, [entries, sort, sortColumn, collator])

  // Rows that arrive after mount fade in; rows that were already there never animate again.
  const [seen] = React.useState(() => new Set(entries.map((e) => e.id)))
  React.useEffect(() => {
    for (const e of entries) seen.add(e.id)
  }, [entries, seen])

  const widthOf = (column: DataTableColumn<Row>) =>
    widths[column.id] ?? column.width ?? DEFAULT_WIDTH[column.type ?? "text"]
  const minOf = (column: DataTableColumn<Row>) => column.minWidth ?? MIN_WIDTH
  const resize = (column: DataTableColumn<Row>, width: number) =>
    setWidths({ ...widths, [column.id]: Math.round(width) })
  const resetWidth = (column: DataTableColumn<Row>) => {
    const { [column.id]: _, ...rest } = widths
    setWidths(rest)
  }
  const tableWidth =
    columns.reduce((sum, c) => sum + widthOf(c), 0) + (selectable ? SELECT_WIDTH : 0)

  // Selection
  const selectedSet = React.useMemo(() => new Set(selected), [selected])
  const allIds = React.useMemo(() => entries.map((e) => e.id), [entries])
  const selectedCount = allIds.reduce((n, id) => n + (selectedSet.has(id) ? 1 : 0), 0)
  const allSelected = allIds.length > 0 && selectedCount === allIds.length
  const lastToggled = React.useRef<string | null>(null)
  const toggle = (id: string, checked: boolean) => {
    lastToggled.current = id
    const next = new Set(selectedSet)
    if (checked) next.add(id)
    else next.delete(id)
    setSelected(allIds.filter((x) => next.has(x)))
  }
  const selectRange = (id: string) => {
    const anchor = lastToggled.current
    if (!anchor || anchor === id) return false
    const order = sorted.map((e) => e.id)
    const a = order.indexOf(anchor)
    const b = order.indexOf(id)
    if (a === -1 || b === -1) return false
    const next = new Set(selectedSet)
    for (const x of order.slice(Math.min(a, b), Math.max(a, b) + 1)) next.add(x)
    lastToggled.current = id
    setSelected(allIds.filter((x) => next.has(x)))
    return true
  }

  const cycleSort = (column: DataTableColumn<Row>) => {
    if (!sort || sort.columnId !== column.id) setSort({ columnId: column.id, direction: "asc" })
    else if (sort.direction === "asc") setSort({ columnId: column.id, direction: "desc" })
    else setSort(null)
  }

  const wraps = columns.some((c) => c.wrap)

  // Horizontal scroll shows the sticky column's edge, and the end edge fades while more columns
  // sit beyond it, so a clipped column reads as scrollable rather than cut off.
  const scrollRef = React.useRef<HTMLElement>(null)
  const [scrolledX, setScrolledX] = React.useState(false)
  const [edge, setEdge] = React.useState({ more: false, rtl: false, bar: 0 })
  const measureEdge = React.useCallback(() => {
    const el = scrollRef.current
    if (!el) return
    const rtl = getComputedStyle(el).direction === "rtl"
    const scrolled = Math.abs(el.scrollLeft)
    const next = {
      more: scrolled + el.clientWidth < el.scrollWidth - 1,
      rtl,
      // A classic vertical scrollbar stays opaque; only the content fades.
      bar: el.offsetWidth - el.clientWidth,
    }
    setScrolledX(scrolled > 0)
    setEdge((prev) =>
      prev.more === next.more && prev.rtl === next.rtl && prev.bar === next.bar ? prev : next,
    )
  }, [])
  React.useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    measureEdge()
    const observer = new ResizeObserver(measureEdge)
    observer.observe(el)
    const table = el.querySelector("table")
    if (table) observer.observe(table)
    return () => observer.disconnect()
  }, [measureEdge])
  const FADE = 32
  const mask = edge.more
    ? `linear-gradient(to ${edge.rtl ? "left" : "right"}, black 0, black calc(100% - ${
        FADE + edge.bar
      }px), transparent calc(100% - ${edge.bar}px)${
        edge.bar ? `, black calc(100% - ${edge.bar}px)` : ""
      })`
    : undefined

  const rowHeight = ROW_HEIGHT[density]
  const virtual = virtualizeAfter !== false && sorted.length > virtualizeAfter && !loading && !error
  const virtualizer = useVirtualizer({
    count: virtual ? sorted.length : 0,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => rowHeight,
    overscan: 10,
  })
  // Re-measure when the row height changes with the density.
  React.useEffect(() => {
    if (virtual) virtualizer.measure()
  }, [rowHeight, virtual, virtualizer])

  const items = virtual ? virtualizer.getVirtualItems() : []
  const visible = virtual
    ? items.map((item) => ({ entry: sorted[item.index], index: item.index }))
    : sorted.map((entry, index) => ({ entry, index }))
  const padTop = virtual ? (items[0]?.start ?? 0) : 0
  const padBottom = virtual ? virtualizer.getTotalSize() - (items.at(-1)?.end ?? 0) : 0

  // Announce the end of a stream and sort changes, never each row.
  const [announcement, setAnnouncement] = React.useState("")
  const wasStreaming = React.useRef(streaming)
  React.useEffect(() => {
    if (wasStreaming.current && !streaming) {
      setAnnouncement(`${rows.length.toLocaleString(locale)} ${rows.length === 1 ? "row" : "rows"}`)
    }
    wasStreaming.current = streaming
  }, [streaming, rows.length, locale])
  const sortAnnounced = React.useRef(sort)
  React.useEffect(() => {
    if (sortAnnounced.current === sort) return
    sortAnnounced.current = sort
    const column = sort ? columns.find((c) => c.id === sort.columnId) : undefined
    setAnnouncement(
      column && sort
        ? `Sorted by ${column.header}, ${sort.direction === "asc" ? "ascending" : "descending"}`
        : "Sort cleared",
    )
  }, [sort, columns])

  const busy = loading || streaming
  const state = error ? "error" : loading ? "loading" : streaming ? "streaming" : "ready"
  const colCount = columns.length + (selectable ? 1 : 0) + 1
  const regionLabel = label ?? (typeof title === "string" ? title : "Data table")
  const rowCountText = `${rows.length.toLocaleString(locale)} ${rows.length === 1 ? "row" : "rows"}`

  // The edge of the sticky column appears only once the body has scrolled under it.
  const stickyEdge =
    "group-data-[scrolled-x]/data-table:shadow-[1px_0_0_var(--chatcn-border)] rtl:group-data-[scrolled-x]/data-table:shadow-[-1px_0_0_var(--chatcn-border)]"
  const stickyCell = (first: boolean) =>
    stickyFirstColumn && first ? cn("sticky z-[1] bg-inherit", stickyEdge) : undefined
  const firstOffset = selectable ? SELECT_WIDTH : 0

  const headCell = cn(
    "border-chatcn-border bg-chatcn-bg-subtle sticky top-0 z-[2] h-8 border-b p-0 text-start font-medium whitespace-nowrap",
    "chatcn-text-12 text-chatcn-fg-muted",
  )

  return (
    <div
      data-slot="data-table"
      data-data-table-state={state}
      data-density={density}
      data-variant={variant}
      data-scrolled-x={scrolledX ? "" : undefined}
      aria-busy={busy || undefined}
      className={cn(
        "group/data-table chatcn-text-14 text-chatcn-fg flex min-w-0 flex-col",
        variant === "card" &&
          "rounded-chatcn-lg bg-chatcn-card shadow-chatcn-sm overflow-hidden forced-colors:outline-1 forced-colors:outline-solid",
        className,
      )}
      {...props}
    >
      {title !== null ? (
        <div
          data-slot="data-table-header"
          className="flex h-10 min-w-0 items-center gap-2.5 ps-3.5 pe-2 pointer-coarse:h-11"
        >
          <DataTableGlyph state={error ? "error" : busy ? "busy" : "idle"} />
          <div className="flex min-w-0 flex-1 items-baseline gap-2">
            <h3 className="chatcn-text-14 truncate font-medium">{title}</h3>
            {loading || error || rows.length === 0 ? null : (
              <span className="chatcn-text-12 text-chatcn-fg-subtle shrink-0 tabular-nums">
                {/* Isolated so "24 rows" keeps its order inside a right to left page. */}
                <bdi>{rowCountText}</bdi>
              </span>
            )}
          </div>
          {selectable && selectedCount > 0 ? (
            <div className="flex shrink-0 items-center gap-1.5">
              <span
                aria-live="polite"
                className="chatcn-text-12 text-chatcn-fg-muted font-medium tabular-nums"
              >
                <bdi>{selectedCount.toLocaleString(locale)} selected</bdi>
              </span>
              <Button size="xs" onClick={() => setSelected([])}>
                Clear
              </Button>
              {selectionActions?.(allIds.filter((id) => selectedSet.has(id)))}
            </div>
          ) : null}
          {actions}
          {densityToggle ? <DensityToggle density={density} onChange={setDensity} /> : null}
        </div>
      ) : null}

      <section
        ref={scrollRef}
        aria-label={regionLabel}
        // biome-ignore lint/a11y/noNoninteractiveTabindex: scrollable regions must be reachable by keyboard
        tabIndex={0}
        onScroll={measureEdge}
        style={{ maxHeight, maskImage: mask, WebkitMaskImage: mask }}
        className={cn(
          "chatcn-scroll relative overflow-auto overscroll-contain outline-none [overflow-anchor:none]",
          "focus-visible:shadow-[inset_0_0_0_2px_var(--chatcn-accent)]",
        )}
      >
        <table
          aria-rowcount={loading || error ? undefined : sorted.length + 1}
          aria-colcount={columns.length + (selectable ? 1 : 0)}
          className={cn(
            "chatcn-text-13 table-fixed border-separate border-spacing-0",
            // The card edge closes the last row; a second hairline would double it.
            "[&_tbody>tr:last-child>td]:border-b-0",
          )}
          style={{ width: tableWidth, minWidth: "100%" }}
        >
          <colgroup>
            {selectable ? <col style={{ width: SELECT_WIDTH }} /> : null}
            {columns.map((column) => (
              <col key={column.id} style={{ width: widthOf(column) }} />
            ))}
            {/* Takes whatever width is left, so the defined columns keep their exact size. */}
            <col />
          </colgroup>
          <thead>
            <tr aria-rowindex={1}>
              {selectable ? (
                <th
                  scope="col"
                  className={cn(headCell, stickyFirstColumn && "start-0 z-[3]")}
                  style={stickyFirstColumn ? { insetInlineStart: 0 } : undefined}
                >
                  <span className="flex h-8 items-center justify-center">
                    <SelectBox
                      checked={allSelected}
                      indeterminate={selectedCount > 0 && !allSelected}
                      label={allSelected ? "Deselect all rows" : "Select all rows"}
                      onCheckedChange={(checked) => setSelected(checked ? allIds : [])}
                    />
                  </span>
                </th>
              ) : null}
              {columns.map((column, c) => {
                const type = column.type ?? "text"
                const end = (column.align ?? (isNumeric(type) ? "end" : "start")) === "end"
                const sortable = column.sortable !== false && !loading && !error
                const direction = sort?.columnId === column.id ? sort.direction : undefined
                const first = c === 0
                return (
                  <th
                    key={column.id}
                    scope="col"
                    aria-sort={
                      direction === "asc"
                        ? "ascending"
                        : direction === "desc"
                          ? "descending"
                          : undefined
                    }
                    data-column={column.id}
                    className={cn(headCell, stickyFirstColumn && first && cn("z-[3]", stickyEdge))}
                    style={
                      stickyFirstColumn && first ? { insetInlineStart: firstOffset } : undefined
                    }
                  >
                    {sortable ? (
                      <button
                        type="button"
                        onClick={() => cycleSort(column)}
                        className={cn(
                          "group/sort flex h-8 w-full min-w-0 items-center gap-1 px-3 outline-none select-none",
                          "focus-visible:outline-chatcn-accent focus-visible:outline-2 focus-visible:-outline-offset-2",
                          "ease-chatcn-standard hover:text-chatcn-fg transition-colors duration-150",
                          end && "flex-row-reverse",
                          direction && "text-chatcn-fg",
                        )}
                      >
                        <span className="truncate">{column.header}</span>
                        <span
                          aria-hidden="true"
                          className={cn(
                            "grid size-3.5 shrink-0 place-items-center [&_svg]:size-3",
                            direction
                              ? "text-chatcn-fg"
                              : "text-chatcn-fg-faint opacity-0 group-hover/sort:opacity-100 group-focus-visible/sort:opacity-100",
                          )}
                        >
                          {direction === "asc" ? (
                            <ArrowUpIcon />
                          ) : direction === "desc" ? (
                            <ArrowDownIcon />
                          ) : (
                            <ArrowUpDownIcon />
                          )}
                        </span>
                      </button>
                    ) : (
                      <span className={cn("flex h-8 items-center px-3", end && "justify-end")}>
                        <span className="truncate">{column.header}</span>
                      </span>
                    )}
                    {column.resizable !== false ? (
                      <ResizeHandle
                        label={`Resize ${column.header} column`}
                        width={widthOf(column)}
                        min={minOf(column)}
                        onResize={(width) => resize(column, width)}
                        onReset={() => resetWidth(column)}
                      />
                    ) : null}
                  </th>
                )
              })}
              {/* biome-ignore lint/a11y/noAriaHiddenOnFocusable: a spacer with no content and nothing focusable */}
              <th aria-hidden="true" className={headCell} />
            </tr>
          </thead>
          <tbody>
            {loading ? (
              Array.from({ length: 6 }, (_, r) => (
                // biome-ignore lint/a11y/noAriaHiddenOnFocusable: skeleton rows hold nothing focusable
                <tr
                  key={r}
                  aria-hidden="true"
                  className="bg-chatcn-card"
                  style={{ height: rowHeight }}
                >
                  {selectable ? (
                    <td className="border-chatcn-border border-b">
                      <span className="bg-chatcn-fill rounded-chatcn-xs mx-auto block size-4" />
                    </td>
                  ) : null}
                  {columns.map((column, c) => {
                    const type = column.type ?? "text"
                    const pct = [62, 48, 74, 40, 56, 68][(r + c) % 6] ?? 50
                    return (
                      <td key={column.id} className="border-chatcn-border border-b px-3">
                        <span
                          className={cn(
                            "bg-chatcn-fill rounded-chatcn-xs block h-2.5",
                            isNumeric(type) && "ms-auto",
                          )}
                          style={{ width: `${isNumeric(type) ? Math.min(pct, 50) : pct}%` }}
                        />
                      </td>
                    )
                  })}
                  <td className="border-chatcn-border border-b" />
                </tr>
              ))
            ) : error ? (
              <tr>
                <td colSpan={colCount} className="p-0">
                  {/* The header glyph already says it failed; the body says why and how to fix it. */}
                  <div
                    role="alert"
                    className="sticky start-0 flex max-w-xl flex-col items-start gap-2.5 px-3 py-4"
                  >
                    <p className="chatcn-text-13 text-chatcn-fg text-pretty">{error}</p>
                    {onRetry ? (
                      <Button size="sm" variant="outline" onClick={onRetry}>
                        <RotateCcwIcon />
                        Retry
                      </Button>
                    ) : null}
                  </div>
                </td>
              </tr>
            ) : sorted.length === 0 && !streaming ? (
              <tr>
                <td colSpan={colCount} className="p-0">
                  <p className="chatcn-text-13 text-chatcn-fg-subtle sticky start-0 w-fit px-3 py-6">
                    {emptyText}
                  </p>
                </td>
              </tr>
            ) : (
              <>
                {padTop > 0 ? (
                  // biome-ignore lint/a11y/noAriaHiddenOnFocusable: a spacer with no content and nothing focusable
                  <tr aria-hidden="true">
                    <td colSpan={colCount} style={{ height: padTop, padding: 0 }} />
                  </tr>
                ) : null}
                {visible.map(({ entry, index }) => {
                  if (!entry) return null
                  const isSelected = selectedSet.has(entry.id)
                  const fresh = !seen.has(entry.id)
                  return (
                    <tr
                      key={entry.id}
                      ref={virtual ? virtualizer.measureElement : undefined}
                      data-index={virtual ? index : undefined}
                      aria-rowindex={index + 2}
                      aria-selected={selectable ? isSelected : undefined}
                      data-slot="data-table-row"
                      data-selected={isSelected ? "" : undefined}
                      style={{ height: rowHeight }}
                      className={cn(
                        isSelected ? "bg-chatcn-fill" : "bg-chatcn-card",
                        selectable && !isSelected && "hover:bg-chatcn-bg-subtle",
                        fresh &&
                          "ease-chatcn-out transition-opacity duration-150 starting:opacity-0",
                      )}
                    >
                      {selectable ? (
                        <td
                          className={cn(
                            "border-chatcn-border border-b p-0",
                            wraps && "align-top",
                            stickyFirstColumn && "sticky z-[1] bg-inherit",
                          )}
                          style={stickyFirstColumn ? { insetInlineStart: 0 } : undefined}
                        >
                          <span
                            className={cn(
                              "flex items-center justify-center",
                              wraps && (density === "compact" ? "mt-1.5 h-5" : "mt-2.5 h-5"),
                            )}
                          >
                            <SelectBox
                              checked={isSelected}
                              label={`Select row ${index + 1}`}
                              onCheckedChange={(checked, shift) => {
                                if (!(shift && selectRange(entry.id))) toggle(entry.id, checked)
                              }}
                            />
                          </span>
                        </td>
                      ) : null}
                      {columns.map((column, c) => {
                        const type = column.type ?? "text"
                        const value = readValue(column, entry.row)
                        const end = (column.align ?? (isNumeric(type) ? "end" : "start")) === "end"
                        const text = formatValue(column, value, f)
                        const first = c === 0
                        const content = column.cell ? (
                          column.cell(value, entry.row)
                        ) : text === null ? (
                          <NullBadge />
                        ) : type === "status" ? (
                          <span className="flex min-w-0 items-center gap-2">
                            <span
                              aria-hidden="true"
                              className={cn(
                                "size-1.5 shrink-0 rounded-full",
                                TONE_DOT[column.statuses?.[String(value)]?.tone ?? "neutral"],
                              )}
                            />
                            <span className="truncate">{text}</span>
                          </span>
                        ) : isNumeric(type) || type === "date" ? (
                          // Figures read left to right in every page direction.
                          <span dir="ltr">{text}</span>
                        ) : (
                          text
                        )
                        return (
                          <td
                            key={column.id}
                            data-column={column.id}
                            title={
                              text !== null && type === "text" && !column.wrap ? text : undefined
                            }
                            className={cn(
                              "border-chatcn-border border-b px-3",
                              column.wrap
                                ? "text-pretty [overflow-wrap:anywhere] whitespace-normal"
                                : "truncate whitespace-nowrap",
                              wraps &&
                                (density === "compact" ? "py-1.5 align-top" : "py-2.5 align-top"),
                              end && "text-end tabular-nums",
                              type === "date" && "tabular-nums",
                              first ? "text-chatcn-fg font-medium" : "text-chatcn-fg",
                              stickyCell(first),
                            )}
                            style={
                              stickyFirstColumn && first
                                ? { insetInlineStart: firstOffset }
                                : undefined
                            }
                          >
                            {content}
                          </td>
                        )
                      })}
                      <td className="border-chatcn-border border-b" />
                    </tr>
                  )
                })}
                {padBottom > 0 ? (
                  // biome-ignore lint/a11y/noAriaHiddenOnFocusable: a spacer with no content and nothing focusable
                  <tr aria-hidden="true">
                    <td colSpan={colCount} style={{ height: padBottom, padding: 0 }} />
                  </tr>
                ) : null}
                {streaming ? (
                  <tr data-slot="data-table-streaming" style={{ height: rowHeight }}>
                    <td colSpan={colCount} className="p-0">
                      <span className="chatcn-text-13 text-chatcn-fg-subtle sticky start-0 flex w-fit items-center gap-1.5 px-3">
                        Generating rows…
                        <StreamingCaret activity={rows.length} />
                      </span>
                    </td>
                  </tr>
                ) : null}
              </>
            )}
          </tbody>
        </table>
      </section>

      <span aria-live="polite" className="sr-only">
        {announcement}
      </span>
    </div>
  )
}

export type {
  DataTableColumn,
  DataTableColumnType,
  DataTableDensity,
  DataTableProps,
  DataTableRow,
  DataTableSort,
  DataTableSortDirection,
  DataTableStatusTone,
}
export { DataTable, sortRows as sortDataTableRows }
