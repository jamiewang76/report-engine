/** Small stroke icons (24×24, currentColor) for the reports library. Decorative unless given a title. */
const PATHS = {
  jobs: "M4 8h16v11H4zM9 8V5h6v3M4 13h16",
  invoices: "M6 3h9l3 3v15H6zM9 10h6M9 14h6M9 18h4",
  purchase_orders: "M3 4h2l2.5 11h10L20 7H6.5M9 20h.01M17 20h.01",
  work_orders: "M9 3h6v3H9zM7 4.5H5V21h14V4.5h-2M8.5 13.5l2.5 2.5 4.5-4.5",
  summary: "M12 3v9h9A9 9 0 1 1 12 3zM15 3.5A9 9 0 0 1 20.5 9H15z",
  search: "M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM20 20l-4-4",
  grid: "M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z",
  list: "M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01",
  shield: "M12 3l8 3v6c0 4.5-3.4 8-8 9-4.6-1-8-4.5-8-9V6z",
  layers: "M12 3l9 5-9 5-9-5zM3 13l9 5 9-5",
  user: "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21a8 8 0 0 1 16 0",
  dots: "M5 12h.01M12 12h.01M19 12h.01",
  arrow: "M5 12h14M13 6l6 6-6 6",
  plus: "M12 5v14M5 12h14",
  lock: "M6 11h12v9H6zM8 11V8a4 4 0 0 1 8 0v3",
  sync: "M20 11a8 8 0 0 0-14.9-3M4 4v4h4M4 13a8 8 0 0 0 14.9 3M20 20v-4h-4",
  back: "M19 12H5M11 6l-6 6 6 6",
  columns: "M4 4h16v16H4zM10 4v16M15 4v16",
  filter: "M3 5h18l-7 8v6l-4 2v-8z",
  rows: "M4 5h16M4 10h16M8 15h12M8 20h12",
  split: "M4 4h16v16H4zM4 9h16M10 9v11M15 9v11",
  sigma: "M18 5H6l6 7-6 7h12",
  fx: "M10 5H8a2 2 0 0 0-2 2v12M4 11h6M14 11l6 8M20 11l-6 8",
  sort: "M7 4v16M3 16l4 4 4-4M17 20V4M13 8l4-4 4 4",
  chart: "M4 20h16M7 16v-5M12 16V6M17 16v-8",
  download: "M12 4v11M7 10l5 5 5-5M5 20h14",
  eye: "M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z",
  table: "M4 4h16v16H4zM4 10h16M4 15h16M10 10v10",
  calendar: "M4 6h16v14H4zM4 10h16M8 3v5M16 3v5",
  chevron: "M9 6l6 6-6 6",
  save: "M5 4h11l3 3v13H5zM8 4v5h7V4M8 20v-6h8v6",
  expand: "M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5",
  shrink: "M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5",
} as const;
export type IconName = keyof typeof PATHS;

export function Icon({ name, size = 18, strokeWidth = 2, title }: { name: IconName; size?: number; strokeWidth?: number; title?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={name === "dots" ? 3 : strokeWidth}
      strokeLinecap="round" strokeLinejoin="round" role={title ? "img" : undefined} aria-hidden={title ? undefined : true} style={{ flex: "none" }}>
      {title && <title>{title}</title>}
      <path d={PATHS[name]} />
    </svg>
  );
}
