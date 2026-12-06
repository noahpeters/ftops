import { color } from "@from-trees/ui/tokens.stylex";
import stylex from "~/lib/stylex";
export const styles = stylex.create({
  dashboard: {
    padding: { default: "32px", "@media (max-width: 540px)": "20px 14px" },
    maxWidth: "1560px",
    margin: "auto",
    color: color.ink,
  },
  intro: {
    color: color.muted,
    margin: "4px 0",
    fontSize: "14px",
  },
  constructionGrid: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 180px), 1fr))",
    gap: "14px",
    marginTop: "14px",
    marginBottom: "18px",
  },
  exportActions: {
    display: "flex",
    flexWrap: "wrap",
    gap: "10px",
  },
  button: {
    fontFamily: "inherit",
    fontSize: "inherit",
    cursor: "pointer",
    ":disabled": {
      opacity: "0.5",
      cursor: "default",
    },
  },
  controlButton: {
    backgroundColor: color.surface,
    border: `1px solid ${color.border}`,
    borderRadius: "6px",
    padding: "9px 14px",
    color: color.ink,
  },
  metrics: {
    display: "grid",
    gridTemplateColumns: {
      default: "repeat(6, minmax(0, 1fr))",
      "@media (max-width: 1200px)": "repeat(3, minmax(0, 1fr))",
      "@media (max-width: 540px)": "repeat(2, minmax(0, 1fr))",
    },
    gap: { default: "12px", "@media (max-width: 540px)": "8px" },
  },
  metricValue: {
    fontSize: "32px",
    fontWeight: "500",
    letterSpacing: "-0.04em",
  },
  metricNote: {
    fontSize: "11px",
    color: color.muted,
    lineHeight: "1.5",
    margin: "8px 0 0",
  },
  coverage: {
    fontSize: "12px",
    color: color.muted,
    lineHeight: "1.65",
    margin: "14px 0 24px",
  },
  grid: {
    display: "grid",
    gridTemplateColumns: {
      default: "minmax(0, 1fr) minmax(0, 1.2fr)",
      "@media (max-width: 900px)": "1fr",
    },
    gap: "18px",
  },
  cardMeta: {
    fontSize: "11px",
    color: color.muted,
    whiteSpace: "nowrap",
  },
  chart: {
    display: "flex",
    gap: "3px",
    height: "170px",
    alignItems: "end",
    borderBottom: `1px solid ${color.border}`,
  },
  barColumn: {
    flex: "1",
    minWidth: "1px",
    height: "100%",
    display: "flex",
    alignItems: "end",
  },
  bar: {
    backgroundColor: color.accent,
    width: "100%",
    borderRadius: "3px 3px 0 0",
  },
  chartLabels: {
    display: "flex",
    justifyContent: "space-between",
    fontSize: "11px",
    color: color.muted,
    marginTop: "10px",
  },
  footnote: {
    fontSize: "11px",
    color: color.muted,
    lineHeight: "1.6",
  },
  designs: {
    display: "grid",
    gridTemplateColumns: {
      default: "repeat(4, minmax(0, 1fr))",
      "@media (max-width: 1200px)": "repeat(3, minmax(0, 1fr))",
      "@media (max-width: 900px)": "repeat(2, minmax(0, 1fr))",
      "@media (max-width: 540px)": "1fr",
    },
    gap: "16px",
  },
  plan: {
    display: "block",
    width: "100%",
    height: "185px",
    padding: "18px",
    boxSizing: "border-box",
  },
  designInfo: {
    padding: "12px 14px",
    backgroundColor: color.surface,
  },
  designTitle: {
    fontSize: "12px",
    fontWeight: "500",
    display: "block",
  },
  designMeta: {
    fontSize: "10px",
    color: color.muted,
    display: "block",
    marginTop: "5px",
  },
  planEmpty: {
    height: "185px",
    display: "grid",
    placeItems: "center",
    fontSize: "12px",
    color: color.muted,
  },
  empty: {
    padding: "24px 0",
    color: color.muted,
    fontSize: "13px",
  },
  pagination: {
    display: "flex",
    justifyContent: "space-between",
    alignItems: "center",
    gap: "12px",
    fontSize: "12px",
    color: color.muted,
  },
  dialogPlan: {
    height: "min(58vh, 500px)",
    backgroundColor: color.subtle,
    borderRadius: "8px",
  },
  focus: {
    ":focus-visible": {
      outline: `2px solid ${color.focus}`,
      outlineOffset: "3px",
    },
  },
  paginationMeta: {
    display: { default: null, "@media (max-width: 540px)": "none" },
  },
});
