import { ChevronRight, Trophy } from "lucide-react";
import { circleResultText } from "../lib/circleResults.js";

// The winner of a finished Circle week, shown wherever a Circle is listed.
// Shared by Home and Circles so both surfaces report the same name, score and
// week from the same server rows.
export default function CircleResultSummary({ summary, userId, weekLabel = "", compact = false, onOpen = null }) {
  if (!summary) return null;
  const text = circleResultText(summary, userId);
  const detail = [weekLabel, summary.challengeTitle].filter(Boolean).join(" · ");
  const content = (
    <>
      <span aria-hidden="true" style={{ width:28, height:28, display:"grid", placeItems:"center", flexShrink:0, borderRadius:"50%", background:"var(--color-surface)", color:"var(--color-warning-gold)" }}><Trophy size={15} /></span>
      <span style={{ flex:1, minWidth:0, textAlign:"left" }}>
        <strong style={{ display:"block", overflow:"hidden", textOverflow:"ellipsis", whiteSpace:"nowrap", color:"var(--color-text-primary)", fontSize:"var(--text-body-secondary-size)", fontWeight:700 }}>{text}</strong>
        {detail && <span style={{ display:"block", overflow:"hidden", textOverflow:"ellipsis", whiteSpace:"nowrap", color:"var(--color-text-secondary)", fontSize:"var(--text-caption-size)" }}>{detail}</span>}
      </span>
      {onOpen && <ChevronRight size={15} style={{ flexShrink:0, color:"var(--color-icon-subtle)" }} />}
    </>
  );
  const style = {
    display:"flex", alignItems:"center", gap:"var(--space-2)", width:"100%",
    padding: compact ? "6px 0 0" : "var(--space-3) var(--space-4)",
    border:"none", borderRadius:"var(--radius-md)", background:"transparent",
    font:"inherit", color:"inherit", textAlign:"left",
  };
  if (!onOpen) return <div style={style} data-circle-result="summary">{content}</div>;
  return (
    <button type="button" onClick={onOpen} aria-label={`${text}. View the final standings`} className="circle-result-summary-button" style={{ ...style, cursor:"pointer" }} data-circle-result="summary">
      {content}
    </button>
  );
}
