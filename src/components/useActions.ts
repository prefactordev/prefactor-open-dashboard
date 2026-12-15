import { useMemo } from "react";
import { useDashboard } from "../dashboardContext";
import { summarizeActions, type ActionsSummary } from "../lib/actions";

export function useActions(): ActionsSummary {
  const { spans, instances, windowStart, windowEnd } = useDashboard();
  return useMemo(() => summarizeActions(spans, instances, windowStart, windowEnd), [spans, instances, windowStart, windowEnd]);
}
