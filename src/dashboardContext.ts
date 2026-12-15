// The dashboard context and its hook, kept out of state.tsx (the provider) so
// React Fast Refresh can hot-reload the provider component.

import { createContext, useContext } from "react";
import type { Agent, InstanceDetail, InstanceSummary, RiskProfile, Span, TimeRangeKey } from "./types";

/**
 * Agent filter scope: a specific agent id, or the literal "all".
 * `string & {}` keeps "all" a distinct, autocompletable member of the union
 * instead of being absorbed into `string`.
 */
export type AgentScope = "all" | (string & {});

export interface DashboardData {
  agents: Agent[];
  agentName: (id: string | null | undefined) => string;
  spans: Span[];
  /** True when backfill hasn't reached the requested window start yet. */
  spansTruncated: boolean;
  instances: InstanceSummary[];
  details: InstanceDetail[]; // instances whose quality fields have been read
  detailCapped: boolean;
  riskProfiles: RiskProfile[];
  alerts: number | null;
  windowStart: string; // effective (possibly clipped) start
  windowEnd: string;
  range: TimeRangeKey;
  setRange: (r: TimeRangeKey) => void;
  agentId: AgentScope;
  setAgentId: (id: AgentScope) => void;
  loading: boolean;
  refetching: boolean; // filter changed — dim the previous render
  backfilling: boolean; // server still walking history for this scope
  /** The start of the range the user asked for (may predate what's cached). */
  requestedStart: string;
  /** Spans held locally — the reason repeat loads are instant. */
  cachedSpans: number;
  /** Range is short because of the fetch horizon, not because it's still loading. */
  horizonLimited: boolean;
  horizonDays: number;
  lastSyncAt: string | null;
  /** False when the live event stream is down — the UI must stop claiming "live". */
  live: boolean;
  error: string | null;
  /** No API token configured yet — first-run state, not an error. */
  needsToken: boolean;
  reload: () => void;
}

export const Ctx = createContext<DashboardData | null>(null);

export function useDashboard(): DashboardData {
  const v = useContext(Ctx);
  if (!v) throw new Error("useDashboard outside provider");
  return v;
}
