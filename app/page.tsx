"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { AttributePane } from "@/components/AttributePane";
import type { DiffItem, DiffResult, DiffStatus, IfcModelData } from "@/lib/types";
import type { DiffViewer, SceneStatus } from "@/lib/viewer";

const STATUS_LABEL: Record<DiffStatus, string> = {
  removed: "Removed",
  added: "Added",
  modified: "Modified",
};
const STATUS_CSS: Record<DiffStatus, string> = {
  removed: "var(--removed)",
  added: "var(--added)",
  modified: "var(--modified)",
};
const MAX_RENDERED_PER_GROUP = 500;
const PANE_MIN = 220;
const PANE_MAX = 800;

type Phase = "idle" | "working" | "ready" | "error";

const clampPane = (w: number) => Math.min(PANE_MAX, Math.max(PANE_MIN, w));

/** Draggable vertical divider; reports horizontal deltas from drag start. */
function Resizer({ onStart, onDrag }: { onStart: () => void; onDrag: (dx: number) => void }) {
  return (
    <div
      className="resizer"
      onPointerDown={(e) => {
        e.preventDefault();
        onStart();
        const startX = e.clientX;
        const target = e.currentTarget;
        target.setPointerCapture(e.pointerId);
        const move = (ev: PointerEvent) => onDrag(ev.clientX - startX);
        const up = () => {
          target.removeEventListener("pointermove", move);
          target.classList.remove("dragging");
        };
        target.classList.add("dragging");
        target.addEventListener("pointermove", move);
        target.addEventListener("pointerup", up, { once: true });
      }}
    />
  );
}

export default function Home() {
  const canvasHostRef = useRef<HTMLDivElement>(null);
  const viewerRef = useRef<DiffViewer | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const modelsRef = useRef<{ before: IfcModelData; after: IfcModelData } | null>(null);

  const [beforeFile, setBeforeFile] = useState<File | null>(null);
  const [afterFile, setAfterFile] = useState<File | null>(null);
  const [phase, setPhase] = useState<Phase>("idle");
  const [statusMsg, setStatusMsg] = useState("");
  const [diff, setDiff] = useState<DiffResult | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [visible, setVisible] = useState<Record<SceneStatus, boolean>>({
    added: true,
    removed: true,
    modified: true,
    unchanged: true,
  });
  const [sidebarWidth, setSidebarWidth] = useState(340);
  const [detailWidth, setDetailWidth] = useState(420);
  const dragStartRef = useRef({ sidebar: 340, detail: 420 });

  // Restore pane widths after mount (not in the initializer - SSR has no window).
  useEffect(() => {
    const saved = localStorage.getItem("ifcdiff-pane-widths");
    if (!saved) return;
    try {
      const { sidebar, detail } = JSON.parse(saved);
      if (typeof sidebar === "number") setSidebarWidth(clampPane(sidebar));
      if (typeof detail === "number") setDetailWidth(clampPane(detail));
    } catch {}
  }, []);
  useEffect(() => {
    localStorage.setItem(
      "ifcdiff-pane-widths",
      JSON.stringify({ sidebar: sidebarWidth, detail: detailWidth }),
    );
  }, [sidebarWidth, detailWidth]);

  useEffect(() => {
    let viewer: DiffViewer | null = null;
    let disposed = false;
    (async () => {
      const { DiffViewer } = await import("@/lib/viewer");
      if (disposed || !canvasHostRef.current) return;
      viewer = new DiffViewer(canvasHostRef.current);
      viewer.onPick = (globalId) => selectFromViewer(globalId);
      viewerRef.current = viewer;
    })();
    return () => {
      disposed = true;
      viewer?.dispose();
      viewerRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const selectFromViewer = useCallback((globalId: string | null) => {
    setSelectedId(globalId);
    viewerRef.current?.select(globalId);
    if (globalId) {
      document
        .getElementById(`diff-${globalId}`)
        ?.scrollIntoView({ block: "nearest", behavior: "smooth" });
    }
  }, []);

  const compare = useCallback(async () => {
    if (!beforeFile || !afterFile || !viewerRef.current) return;
    setPhase("working");
    setDiff(null);
    setSelectedId(null);
    const step = async (msg: string) => {
      setStatusMsg(msg);
      await new Promise((r) => setTimeout(r, 30)); // let the UI paint
    };
    try {
      const { loadIfcModel } = await import("@/lib/loadIfc");
      const { computeDiff } = await import("@/lib/diff");
      const wasmPath = `${window.location.origin}/wasm/`;

      await step(`Parsing ${beforeFile.name}…`);
      const before = await loadIfcModel(new Uint8Array(await beforeFile.arrayBuffer()), {
        wasmPath,
      });
      await step(`Parsing ${afterFile.name}…`);
      const after = await loadIfcModel(new Uint8Array(await afterFile.arrayBuffer()), {
        wasmPath,
      });
      await step("Comparing models…");
      const result = computeDiff(before, after);
      await step("Building 3D scene…");
      viewerRef.current.buildScene(before, after, result.items);
      modelsRef.current = { before, after };
      setDiff(result);
      setPhase("ready");
      setStatusMsg("");
    } catch (err) {
      console.error(err);
      setPhase("error");
      setStatusMsg(err instanceof Error ? err.message : String(err));
    }
  }, [beforeFile, afterFile]);

  const onItemClick = (item: DiffItem) => {
    setSelectedId(item.globalId);
    viewerRef.current?.select(item.globalId);
    if (item.hasGeometry) viewerRef.current?.zoomTo(item.globalId);
  };

  const toggleVisible = (status: SceneStatus) => {
    setVisible((prev) => {
      const next = { ...prev, [status]: !prev[status] };
      viewerRef.current?.setStatusVisible(status, next[status]);
      return next;
    });
  };

  const clearSelection = () => {
    setSelectedId(null);
    viewerRef.current?.select(null);
  };

  const selBefore = selectedId
    ? modelsRef.current?.before.elements.get(selectedId)
    : undefined;
  const selAfter = selectedId
    ? modelsRef.current?.after.elements.get(selectedId)
    : undefined;
  const selStatus = selectedId
    ? (diff?.items.find((i) => i.globalId === selectedId)?.status ?? "unchanged")
    : "unchanged";

  const query = search.trim().toLowerCase();
  const matches = (item: DiffItem) =>
    !query ||
    item.name.toLowerCase().includes(query) ||
    item.ifcType.toLowerCase().includes(query) ||
    item.globalId.toLowerCase().includes(query) ||
    item.changes.some((c) => c.toLowerCase().includes(query));

  const groups = (["removed", "added", "modified"] as const)
    .map((status) => ({
      status,
      items: diff ? diff.items.filter((i) => i.status === status && matches(i)) : [],
    }))
    .filter((g) => g.items.length > 0);

  return (
    <div className="app">
      <header className="topbar">
        <h1>IFC Diff Viewer</h1>
        <FilePick tag="before" file={beforeFile} onChange={setBeforeFile} />
        <FilePick tag="after" file={afterFile} onChange={setAfterFile} />
        <button onClick={compare} disabled={!beforeFile || !afterFile || phase === "working"}>
          {phase === "working" ? "Working…" : "Compare"}
        </button>
        {diff && (
          <button className="secondary" onClick={() => viewerRef.current?.zoomAll()}>
            Zoom all
          </button>
        )}
        <span className={`status-msg${phase === "error" ? " error" : ""}`}>{statusMsg}</span>
      </header>

      <div className="main">
        <aside className="sidebar" style={{ width: sidebarWidth }}>
          {diff && (
            <>
              <div className="summary">
                <span style={{ color: "var(--added)" }}>+{diff.counts.added} added</span>
                <span style={{ color: "var(--removed)" }}>−{diff.counts.removed} removed</span>
                <span style={{ color: "var(--modified)" }}>~{diff.counts.modified} modified</span>
                <span style={{ color: "var(--text-dim)" }}>
                  {diff.unchangedCount} unchanged
                </span>
              </div>
              <div className="search">
                <input
                  placeholder="Filter by name, type, GlobalId, change…"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
              </div>
            </>
          )}
          <div className="diff-list" ref={listRef}>
            {!diff && (
              <div className="truncated-note">
                Pick a <b>before</b> and an <b>after</b> IFC file, then press Compare. Differences
                will be listed here.
              </div>
            )}
            {diff && diff.items.length === 0 && (
              <div className="truncated-note">No differences found — the models are identical.</div>
            )}
            {groups.map((group) => (
              <div key={group.status}>
                <div className="group-header" style={{ color: STATUS_CSS[group.status] }}>
                  <span className="dot" style={{ background: STATUS_CSS[group.status] }} />
                  {STATUS_LABEL[group.status]}
                  <span className="count">({group.items.length})</span>
                  <button
                    className="vis-toggle"
                    title={`Toggle ${group.status} elements in 3D`}
                    onClick={() => toggleVisible(group.status)}
                  >
                    {visible[group.status] ? "👁" : "🚫"}
                  </button>
                </div>
                {group.items.slice(0, MAX_RENDERED_PER_GROUP).map((item) => (
                  <DiffRow
                    key={item.globalId}
                    item={item}
                    selected={selectedId === item.globalId}
                    onClick={() => onItemClick(item)}
                  />
                ))}
                {group.items.length > MAX_RENDERED_PER_GROUP && (
                  <div className="truncated-note">
                    Showing {MAX_RENDERED_PER_GROUP} of {group.items.length} — use the filter to
                    narrow down.
                  </div>
                )}
              </div>
            ))}
          </div>
        </aside>

        <Resizer
          onStart={() => {
            dragStartRef.current.sidebar = sidebarWidth;
          }}
          onDrag={(dx) => setSidebarWidth(clampPane(dragStartRef.current.sidebar + dx))}
        />

        <div className="viewer-wrap">
          <div className="canvas-host" ref={canvasHostRef} />
          {!diff && phase !== "working" && (
            <div className="empty-hint">
              <span>
                Load two IFC files to see their differences in 3D.
                <br />
                Click a difference in the list to zoom to it; click an element in the scene to find
                it in the list.
              </span>
            </div>
          )}
          {diff && (
            <div className="legend">
              {(
                [
                  ["added", "Added", "var(--added)"],
                  ["removed", "Removed", "var(--removed)"],
                  ["modified", "Modified", "var(--modified)"],
                  ["unchanged", "Unchanged", "var(--text-dim)"],
                ] as const
              ).map(([status, label, color]) => (
                <label key={status}>
                  <input
                    type="checkbox"
                    checked={visible[status]}
                    onChange={() => toggleVisible(status)}
                  />
                  <span className="dot" style={{ background: color }} />
                  {label}
                </label>
              ))}
            </div>
          )}
        </div>

        {selectedId && (selBefore || selAfter) && (
          <>
            <Resizer
              onStart={() => {
                dragStartRef.current.detail = detailWidth;
              }}
              onDrag={(dx) => setDetailWidth(clampPane(dragStartRef.current.detail - dx))}
            />
            <AttributePane
              key={selectedId}
              width={detailWidth}
              status={selStatus}
              before={selBefore}
              after={selAfter}
              onClose={clearSelection}
            />
          </>
        )}
      </div>
    </div>
  );
}

function FilePick({
  tag,
  file,
  onChange,
}: {
  tag: string;
  file: File | null;
  onChange: (f: File) => void;
}) {
  return (
    <label className="file-pick" title={file?.name}>
      <span className="tag">{tag}</span>
      <span className="fname">{file ? file.name : "choose .ifc"}</span>
      <input
        type="file"
        accept=".ifc"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) onChange(f);
          e.target.value = "";
        }}
      />
    </label>
  );
}

function DiffRow({
  item,
  selected,
  onClick,
}: {
  item: DiffItem;
  selected: boolean;
  onClick: () => void;
}) {
  return (
    <div
      id={`diff-${item.globalId}`}
      className={`diff-item${selected ? " selected" : ""}`}
      onClick={onClick}
    >
      <div className="row1">
        <span className="dot" style={{ background: STATUS_CSS[item.status] }} />
        <span className="type">{item.ifcType}</span>
        <span className="name">{item.name || "(unnamed)"}</span>
      </div>
      <div className="gid">
        {item.globalId}
        {!item.hasGeometry && " · no geometry"}
        {item.status === "modified" &&
          ` · ${item.changes.length} change${item.changes.length === 1 ? "" : "s"}`}
      </div>
    </div>
  );
}
