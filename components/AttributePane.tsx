"use client";

import { useMemo, useState } from "react";
import { buildComparison } from "@/lib/elementView";
import type { ElementData } from "@/lib/types";

const STATUS_INFO: Record<string, { label: string; color: string }> = {
  added: { label: "Added", color: "var(--added)" },
  removed: { label: "Removed", color: "var(--removed)" },
  modified: { label: "Modified", color: "var(--modified)" },
  unchanged: { label: "Unchanged", color: "var(--text-dim)" },
};

export function AttributePane({
  width,
  status,
  before,
  after,
  onClose,
}: {
  width: number;
  status: string;
  before: ElementData | undefined;
  after: ElementData | undefined;
  onClose: () => void;
}) {
  const [onlyChanged, setOnlyChanged] = useState(false);
  const sections = useMemo(() => buildComparison(before, after), [before, after]);
  const el = after ?? before;
  if (!el) return null;
  const info = STATUS_INFO[status] ?? STATUS_INFO.unchanged;
  const totalChanged = sections.reduce((n, s) => n + s.changedCount, 0);

  return (
    <aside className="detail-pane" style={{ width }}>
      <div className="detail-header">
        <span className="chip" style={{ background: info.color }}>
          {info.label}
        </span>
        <div className="detail-title">
          <div className="type">{el.ifcType}</div>
          <div className="name">{el.name || "(unnamed)"}</div>
          <div className="gid">{el.globalId}</div>
        </div>
        <button className="close" onClick={onClose} title="Close">
          ✕
        </button>
      </div>
      <label className="detail-filter">
        <input
          type="checkbox"
          checked={onlyChanged}
          onChange={(e) => setOnlyChanged(e.target.checked)}
          disabled={totalChanged === 0}
        />
        Only changed ({totalChanged})
      </label>
      <div className="detail-body">
        {sections.map((s, si) => {
          const rows = onlyChanged ? s.rows.filter((r) => r.state !== "same") : s.rows;
          if (rows.length === 0) return null;
          return (
            <section key={`${si}:${s.title}`}>
              <div className="section-title">
                {s.title}
                {s.changedCount > 0 && <span className="badge">{s.changedCount}</span>}
              </div>
              <table>
                <thead>
                  <tr>
                    <th />
                    <th>before</th>
                    <th>after</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r, i) => (
                    <tr key={i} className={r.state}>
                      <td className="key" title={r.label}>
                        {r.label}
                      </td>
                      <td className="val before" title={r.before ?? ""}>
                        {r.before ?? ""}
                      </td>
                      <td className="val after" title={r.after ?? ""}>
                        {r.after ?? ""}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          );
        })}
      </div>
    </aside>
  );
}
