"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { readRunLog } from "./trace-actions";

/**
 * A run's log, followed live: polls every 2 seconds while the run (or its fix cycle or review)
 * is working, keeps the view scrolled to the end unless the reader scrolled up, and refreshes the
 * page once when the run settles.
 */
export function LiveRunLog(props: {
  orgId: string;
  runId: string;
  initialLog: string;
  active: boolean;
}) {
  const router = useRouter();
  const [log, setLog] = useState(props.initialLog);
  const [active, setActive] = useState(props.active);
  const [error, setError] = useState<string | null>(null);
  const box = useRef<HTMLPreElement>(null);
  const follow = useRef(true);

  useEffect(() => {
    if (!active) return;
    let stopped = false;
    const tick = async () => {
      const r = await readRunLog(props.orgId, props.runId);
      if (stopped) return;
      if ("error" in r) {
        setError(r.error);
        return;
      }
      setError(null);
      setLog(r.log);
      if (!r.active) {
        setActive(false);
        router.refresh();
      }
    };
    void tick();
    const id = setInterval(() => void tick(), 2000);
    return () => {
      stopped = true;
      clearInterval(id);
    };
  }, [active, props.orgId, props.runId, router]);

  useEffect(() => {
    const el = box.current;
    if (el && follow.current) el.scrollTop = el.scrollHeight;
  }, [log]);

  return (
    <div aria-label="Run log">
      <p>
        {active ? (
          <span className="tag" data-testid="live">
            live
          </span>
        ) : (
          <span className="tag">finished</span>
        )}
        {error && <span className="error"> {error}</span>}
      </p>
      <pre
        ref={box}
        className="adr log"
        data-testid="run-log"
        onScroll={(e) => {
          const el = e.currentTarget;
          follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
        }}
      >
        {log || (active ? "Waiting for output…" : "No log.")}
      </pre>
    </div>
  );
}
