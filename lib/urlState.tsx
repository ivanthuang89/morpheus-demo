'use client';

import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';

// Shared URL-state layer — Stage 1 adoption is Placement Performance only (see
// PartnershipsTab.tsx and the pp_issuer wiring in app/page.tsx). This REPLACES the old
// deepKeys array + VIEW_DEEP switch in page.tsx for whichever tabs have migrated onto it.
// Newsletter Library, Matchmaker, Content Repository, and Pacing still read/write their own
// params through the old mechanism in page.tsx — untouched by this file, coexisting with it.
// A key here is written to the URL only while its `scope` matches the provider's current
// activeScope; every param not owned by this schema (tab, account, range/start/end, and every
// old-mechanism deep key) is left completely alone by the write effect below.

export interface UrlParamDef {
  key: string;
  scope: string;
  /** Older/bare param names this key should still be READ from if `key` itself is absent —
   * e.g. pp_issuer's predecessor was a bare `issuer` param, and a live shared link already
   * uses that name. Never written going forward; read-only fallback. */
  legacyKeys?: string[];
}

export const URL_PARAM_SCHEMA: UrlParamDef[] = [
  { key: 'pp_issuer', scope: 'placement-performance', legacyKeys: ['issuer'] },
  { key: 'pp_range', scope: 'placement-performance' },
  { key: 'pp_start', scope: 'placement-performance' },
  { key: 'pp_end', scope: 'placement-performance' },
  { key: 'pp_publisher', scope: 'placement-performance' },
  { key: 'pp_category', scope: 'placement-performance' },
  { key: 'pp_search', scope: 'placement-performance' },
  { key: 'pp_sort', scope: 'placement-performance' },
  { key: 'pp_group', scope: 'placement-performance' },

  // Newsletter Library — scope 'newsletter' matches the canonical `tab` value (disTabMap's
  // library -> 'newsletter' in app/page.tsx), same convention as placement-performance above.
  // nl_lens is a first-class param: nl_sort's column set is interpreted against whichever lens
  // it names (Performance's SortKey vs Consistency's own ConsistencySortKey) rather than each
  // lens getting its own separate sort key. legacyKeys cover this tab's old bare-name params
  // (publisher/sort/date) that were already live before this migration; nl_start/nl_end
  // deliberately do NOT alias bare start/end — those names are already owned by the Morpheus
  // global date range (Pacing/Overview), and aliasing them here would leak a stray Morpheus
  // ?start=&end= into Newsletter Library's own custom-range restore.
  // nl_client (issuer search) was removed — Newsletter Library is publisher-level; issuer-first
  // analysis belongs in Placement Performance (pp_issuer, below). Dropping the schema entry is
  // itself the no-op: an old ?nl_client=/?issuer= link just sits unread, never erroring.
  { key: 'nl_lens', scope: 'newsletter' },
  { key: 'nl_year', scope: 'newsletter', legacyKeys: ['date'] },
  { key: 'nl_start', scope: 'newsletter' },
  { key: 'nl_end', scope: 'newsletter' },
  { key: 'nl_publisher', scope: 'newsletter', legacyKeys: ['publisher'] },
  { key: 'nl_sort', scope: 'newsletter', legacyKeys: ['sort'] },
  // nl_category — Send Category Include/Exclude filter, same encoding as Placement
  // Performance's pp_category (leading `!` = exclude, values comma-joined). New: this
  // dimension had no URL representation before.
  { key: 'nl_category', scope: 'newsletter' },
  // The drilled-into publisher detail dashboard — distinct from nl_publisher (the list's own
  // search-box filter, which happens to also open detail as a pre-existing side effect). No
  // legacy alias: this view wasn't URL-addressable before this key existed.
  { key: 'nl_detail', scope: 'newsletter' },

  // Content Repository — scope 'content-repo' matches the canonical `tab` value (disTabMap's
  // content-repo -> 'content-repo', same name on both sides). cr_publisher/cr_placement/
  // cr_issuer/cr_sort were already live on the old deepKeys/VIEW_DEEP mechanism under these
  // exact names before this migration — no rename, so no legacyKeys needed for them. cr_type,
  // cr_view, cr_year/cr_start/cr_end, and cr_search are new: this view had no URL
  // representation for send-type, the Sends/Insights toggle, its date filter, or free-text
  // search before now.
  { key: 'cr_publisher', scope: 'content-repo' },
  { key: 'cr_placement', scope: 'content-repo' },
  { key: 'cr_issuer', scope: 'content-repo' },
  { key: 'cr_sort', scope: 'content-repo' },
  { key: 'cr_type', scope: 'content-repo' },
  { key: 'cr_view', scope: 'content-repo' },
  { key: 'cr_year', scope: 'content-repo' },
  { key: 'cr_start', scope: 'content-repo' },
  { key: 'cr_end', scope: 'content-repo' },
  { key: 'cr_search', scope: 'content-repo' },
  // cr_category — Send Category Include/Exclude, same leading-`!`-for-exclude + comma-joined
  // encoding as Placement Performance's pp_category and Newsletter Library's nl_category. New:
  // Content Repository had no send-category dimension at all before this.
  { key: 'cr_category', scope: 'content-repo' },

  // Matchmaker — scope 'dis' matches the canonical `tab` value (disTabMap's matchmaker ->
  // 'dis'). dis_mode is a first-class param: 'issuer' (Plan a Campaign) or 'publisher' (Fill a
  // Placement) — which mode is active decides which of dis_issuer/dis_stage vs dis_publisher
  // means anything. dis_issuer/dis_stage/dis_publisher were already live on the old
  // deepKeys/VIEW_DEEP mechanism under these exact names — no rename, so no legacyKeys needed.
  // dis_mode itself is new: the mode toggle had no URL representation before (its own local
  // state default was actually a dead ternary that always evaluated to 'issuer' regardless of
  // props — see DISTab.tsx).
  { key: 'dis_mode', scope: 'dis' },
  { key: 'dis_issuer', scope: 'dis' },
  { key: 'dis_stage', scope: 'dis' },
  { key: 'dis_publisher', scope: 'dis' },

  // Pacing — scope 'pacing' matches the canonical `tab` value (tabUrlMap's pacing -> 'pacing').
  // pc_type/pc_status/pc_channel are RENAMED from the old bare channel_type/channel_status/
  // channel (already live on the old mechanism) — legacyKeys alias those exact names so
  // existing shared links keep reading correctly. pc_sort/pc_view are new: the chart's own
  // sort column/direction and performance/funnel toggle had no URL representation before.
  { key: 'pc_type', scope: 'pacing', legacyKeys: ['channel_type'] },
  { key: 'pc_status', scope: 'pacing', legacyKeys: ['channel_status'] },
  { key: 'pc_channel', scope: 'pacing', legacyKeys: ['channel'] },
  { key: 'pc_sort', scope: 'pacing' },
  { key: 'pc_view', scope: 'pacing' },

  // New Biz — scope 'new-biz' matches the canonical `tab` value (disTabMap's new-biz ->
  // 'new-biz'). nb_lens is the Executive | Team | By manager segmented toggle (?lens= per the
  // New Biz Command Center port spec Part A1/A2).
  { key: 'nb_lens', scope: 'new-biz' },
];

function parseInitialParams(): Record<string, string> {
  if (typeof window === 'undefined') return {};
  const p = new URLSearchParams(window.location.search);
  const result: Record<string, string> = {};
  for (const def of URL_PARAM_SCHEMA) {
    const direct = p.get(def.key);
    if (direct != null) { result[def.key] = direct; continue; }
    const legacy = def.legacyKeys?.map(k => p.get(k)).find(v => v != null);
    if (legacy != null) result[def.key] = legacy;
  }
  return result;
}

interface UrlStateContextValue {
  /** Values present on the URL at first load (post legacy-alias resolution). Read this once,
   * inside a post-mount effect — never window.location directly. */
  initialParams: Record<string, string>;
  setParam: (key: string, value: string | null) => void;
}

const UrlStateContext = createContext<UrlStateContextValue | null>(null);

export function UrlStateProvider({ activeScope, children }: { activeScope: string | null; children: ReactNode }) {
  // ONE mount-time parse — a lazy useState initializer, not an effect, so every consumer's
  // own post-mount restore effect (which only ever runs once, on ITS first commit) sees the
  // real values immediately instead of racing a parent effect that populates this one commit
  // later. That exact race is what silently broke Newsletter Library's deep links before
  // nl_lens surfaced it — this layer makes the bug class impossible by construction.
  const [initialParams] = useState<Record<string, string>>(parseInitialParams);
  const paramsRef = useRef<Record<string, string>>({ ...initialParams });
  const [tick, setTick] = useState(0);

  const setParam = useCallback((key: string, value: string | null) => {
    if (!value) delete paramsRef.current[key];
    else paramsRef.current[key] = value;
    setTick(t => t + 1);
  }, []);

  // ONE write effect. Merges onto the CURRENT address bar — never rebuilt from scratch — so
  // this layer only ever touches the keys its schema owns for the active scope, and never
  // clobbers `tab`, or any param the old mechanism in page.tsx still owns for other tabs.
  useEffect(() => {
    const current = new URLSearchParams(window.location.search);
    for (const def of URL_PARAM_SCHEMA) {
      const isActive = activeScope !== null && def.scope === activeScope;
      const value = isActive ? paramsRef.current[def.key] : undefined;
      if (value) current.set(def.key, value);
      else current.delete(def.key);
      // Once this layer owns a key, retire its legacy/bare alias so the URL doesn't carry
      // both names for the same value going forward — old links still READ correctly via
      // parseInitialParams above, this only affects what gets WRITTEN from here on. Gated on
      // isActive: if two schema entries in different scopes ever alias the same bare legacy
      // name, an unconditional delete here would strip a DIFFERENT, currently-inactive scope's
      // legacy key on every write — e.g. wiping some other tab's own deep link the moment the
      // user merely visits this one, since this effect re-runs on every activeScope change.
      if (isActive) {
        for (const legacy of def.legacyKeys ?? []) current.delete(legacy);
      }
    }
    const query = current.toString();
    const newPath = query ? `/?${query}` : '/';
    const currentPath = window.location.pathname + window.location.search;
    if (newPath !== currentPath) window.history.replaceState(null, '', newPath);
  }, [activeScope, tick]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <UrlStateContext.Provider value={{ initialParams, setParam }}>
      {children}
    </UrlStateContext.Provider>
  );
}

export function useUrlState(): UrlStateContextValue {
  const ctx = useContext(UrlStateContext);
  if (!ctx) throw new Error('useUrlState must be used within a UrlStateProvider');
  return ctx;
}

/**
 * Reads `key` from the URL once, post-mount (never a lazy initializer — the hydration-mismatch
 * bug class this whole layer exists to make impossible), and hands the raw string to
 * `onRestore` to apply to local state. Returns `setValue` to push local state changes back to
 * the URL, and the raw `initialValue` for callers whose restore isn't a simple one-shot (e.g.
 * pp_issuer's name→id match has to retry as an async account list loads).
 */
export function useDeepLink(key: string, onRestore: (raw: string) => void) {
  const { initialParams, setParam } = useUrlState();
  const initialValue = initialParams[key];
  useEffect(() => {
    if (initialValue !== undefined) onRestore(initialValue);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const setValue = useCallback((v: string | null) => setParam(key, v), [key, setParam]);
  return { initialValue, setValue };
}
