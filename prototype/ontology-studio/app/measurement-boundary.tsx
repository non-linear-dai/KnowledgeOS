"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useStoreApi } from "@xyflow/react";
import { createMeasurementBatch } from "./measurement-batch";

/** Install before React Flow creates its node ResizeObserver. Deferring only
 * onNodesChange is too late: React Flow already wrote its internal store inside
 * the observer, which can re-layout ancestors (especially when a sidebar opens).
 * This is scoped to this whiteboard's provider; other observers stay native.
 */
export function MeasurementBoundary({ children }: { children: ReactNode }) {
  const store = useStoreApi();
  const [ready, setReady] = useState(false);
  type Updates = Parameters<ReturnType<typeof store.getState>["updateNodeInternals"]>[0];
  const pending = useRef<{ update: (updates: Updates) => void } | null>(null);
  // React Flow's observer captures this function when it mounts. Keep it stable
  // when effects reconnect (Strict Mode or hot reload), and replace its queue.
  const update = useCallback((updates: Updates) => pending.current?.update(updates), []);
  useEffect(() => {
    const original = store.getState().updateNodeInternals;
    const batch = createMeasurementBatch(original, requestAnimationFrame, cancelAnimationFrame);
    pending.current = batch;
    store.setState({ updateNodeInternals: update });
    const frame = requestAnimationFrame(() => setReady(true));
    return () => {
      cancelAnimationFrame(frame);
      batch.dispose();
      pending.current = null;
      if (store.getState().updateNodeInternals === update) store.setState({ updateNodeInternals: original });
    };
  }, [store, update]);
  return ready ? children : null;
}
