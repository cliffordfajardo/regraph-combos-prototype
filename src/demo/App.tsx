import { Cpu, Laptop, Monitor, Network, Printer, Router, Server, Smartphone } from "lucide-react";
import { useMemo, useRef, useState, type ReactNode } from "react";
import {
  Chart,
  CombineBy,
  Combo,
  Link,
  Node,
  shortestPath,
  type ChartHandle,
  type ChartModel,
  type ComboArrange,
  type DashStyle,
  type Glyph,
  type Id,
  type LinkStyle,
  type TopArrange,
} from "../lib";
import {
  CENTRAL,
  cities,
  devices,
  links,
  type City,
  type Device,
  type DeviceType,
  type Subnet,
} from "./data";

const ICONS: Record<DeviceType, ReactNode> = {
  laptop: <Laptop />,
  desktop: <Monitor />,
  phone: <Smartphone />,
  printer: <Printer />,
  server: <Server />,
  iot: <Cpu />,
  router: <Router />,
};

const ALERT: Glyph[] = [{ position: "ne", content: "!", color: "#e5484d" }];

function DeviceNode({ d }: { d: Device }) {
  return (
    <Node
      id={d.id}
      label={d.ip}
      icon={ICONS[d.type]}
      glyphs={d.alert ? ALERT : undefined}
      data={{ type: d.type, city: d.city, subnet: d.subnet, alert: d.alert }}
    />
  );
}

function SubnetCombo({ subnet, arrange }: { subnet: Subnet; arrange: ComboArrange }) {
  return (
    <Combo
      id={subnet.id}
      label={subnet.cidr}
      icon={<Network />}
      arrange={arrange}
      glyphs={subnet.devices.some((d) => d.alert) ? ALERT : undefined}
      data={{ type: "subnet", cidr: subnet.cidr }}
    >
      {subnet.devices.map((d) => (
        <DeviceNode key={d.id} d={d} />
      ))}
    </Combo>
  );
}

function CityCombo({ city, arrange }: { city: City; arrange: ComboArrange }) {
  return (
    <Combo
      id={city.id}
      label={city.name}
      sublabel={city.ip}
      icon={<Network />}
      arrange={arrange}
      defaultOpen={city.name === "Edinburgh"}
      data={{ type: "city", ip: city.ip }}
    >
      {city.subnets.map((s) => (
        <SubnetCombo key={s.id} subnet={s} arrange={arrange} />
      ))}
    </Combo>
  );
}

const DURATION = typeof location !== "undefined" && location.search.includes("slow") ? 4000 : 700;

const SWATCHES = ["#9db8dc", "#8793a1", "#3aa57a", "#8a63d2", "#e0843a"];

function Seg<T extends string>({
  value,
  options,
  onChange,
}: {
  value: T;
  options: T[];
  onChange: (v: T) => void;
}) {
  return (
    <div className="seg" role="group">
      {options.map((o) => (
        <button key={o} type="button" aria-pressed={o === value} onClick={() => onChange(o)}>
          {o}
        </button>
      ))}
    </div>
  );
}

function Toggle({ on, onChange, label }: { on: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button type="button" className="btn" aria-pressed={on} onClick={() => onChange(!on)}>
      {label}: {on ? "on" : "off"}
    </button>
  );
}

const API_SNIPPET = `<Chart ref={chart} arrange="organic"
  linkDefaults={{ dash: "dashed", flow: true }}
  focus="neighbours" highlight={path}>
  <Combo id="edinburgh" label="Edinburgh"
         sublabel="151.44.89.160"
         icon={<Network />} defaultOpen>
    <Combo id="subnet-91" label="192.168.91.0">
      <Node id="d-91-109" label="192.168.91.109"
            icon={<Laptop />}
            glyphs={[{ position: "ne",
                       content: "!" }]} />
    </Combo>
  </Combo>
  <Node id="central" label="Central Server" />
  <Link id="l1" from="central"
        to="d-91-109" label="120 Mbps" />
</Chart>`;

function Inspector({ model, id }: { model: ChartModel | null; id: Id | undefined }) {
  if (!model || !id) return <div className="empty">Click an item to inspect it.</div>;
  const item = model.store.items.get(id);
  const link = model.store.links.get(id);
  const summary = model.links.find((l) => l.id === id && l.kind === "summary");
  const rows: [string, ReactNode][] = [["id", id]];
  if (item) {
    rows.push(["type", item.kind === "combo" ? `combo (${item.open ? "open" : "closed"})` : "node"]);
    if (item.props.label) rows.push(["label", item.props.label]);
    if (item.props.sublabel) rows.push(["sublabel", item.props.sublabel]);
    rows.push(["parent", item.parentId ?? "none"]);
    if (item.kind === "combo") {
      const kids = model.store.childrenOf.get(id) ?? [];
      rows.push(["children", String(kids.length)]);
    }
    rows.push(["links", String(model.adjacency.get(model.visibility.rep.get(id) ?? id)?.size ?? 0)]);
    if (item.props.data) rows.push(["data", JSON.stringify(item.props.data)]);
  } else if (link) {
    rows.push(["type", "link"], ["from", link.from], ["to", link.to]);
    if (link.props.label) rows.push(["label", link.props.label]);
  } else if (summary && summary.kind === "summary") {
    rows.push(
      ["type", "summary link"],
      ["from", summary.from],
      ["to", summary.to],
      ["carries", `${summary.count} links`],
    );
  } else {
    return <div className="empty">{id} is not visible.</div>;
  }
  return (
    <dl className="kv">
      {rows.map(([k, v]) => (
        <FragmentRow key={k} k={k} v={v} />
      ))}
    </dl>
  );
}

function FragmentRow({ k, v }: { k: string; v: ReactNode }) {
  return (
    <>
      <dt>{k}</dt>
      <dd>{v}</dd>
    </>
  );
}

function NetworkDemo() {
  const chart = useRef<ChartHandle>(null);
  const [dash, setDash] = useState<Exclude<DashStyle, number[]>>("dashed");
  const [width, setWidth] = useState(1.4);
  const [flow, setFlow] = useState(true);
  const [arrow, setArrow] = useState<"none" | "end" | "both">("none");
  const [curve, setCurve] = useState(0);
  const [color, setColor] = useState(SWATCHES[0]!);
  const [arrange, setArrange] = useState<ComboArrange>("concentric");
  const [topArrange, setTopArrange] = useState<TopArrange>("organic");
  const [focus, setFocus] = useState(true);
  const [pathMode, setPathMode] = useState(false);
  const [traverse, setTraverse] = useState<"nodes" | "combos">("nodes");
  const [ends, setEnds] = useState<{ start?: Id; end?: Id }>({});
  const [selection, setSelection] = useState<Id[]>([]);
  const [model, setModel] = useState<ChartModel | null>(null);

  const linkDefaults = useMemo<LinkStyle>(
    () => ({ color, width, dash, flow: flow ? { speed: 34 } : false, arrow, curve }),
    [color, width, dash, flow, arrow, curve],
  );

  const path = useMemo(() => {
    if (!pathMode || !ends.start || !ends.end || !model) return null;
    return shortestPath(model, ends.start, ends.end, { traverse });
  }, [pathMode, ends, traverse, model]);

  const highlight = useMemo(() => {
    if (!pathMode || !ends.start) return null;
    if (path) return { nodes: path.nodes, links: path.links };
    return { nodes: ends.end ? [ends.start, ends.end] : [ends.start] };
  }, [pathMode, ends, path]);

  const labelOf = (id: Id | undefined) => (id ? (model?.store.items.get(id)?.props.label ?? id) : "—");

  return (
    <>
      <div className="stage">
        <Chart
          ref={chart}
          arrange={topArrange}
          linkDefaults={linkDefaults}
          selection={selection}
          onSelectionChange={setSelection}
          focus={focus ? "neighbours" : "none"}
          highlight={highlight}
          animation={{ duration: DURATION, easing: "smooth" }}
          onModelChange={setModel}
          onItemClick={({ id, kind }) => {
            if (!pathMode || kind === "link") return;
            setEnds((e) => (!e.start || e.end ? { start: id } : { start: e.start, end: id }));
          }}
          onBackgroundClick={() => pathMode && setEnds({})}
          aria-label="Network topology"
        >
          <Node
            id={CENTRAL.id}
            label={CENTRAL.name}
            sublabel={CENTRAL.ip}
            icon={<Network />}
            data={{ type: "hub" }}
          />
          {cities.map((c) => (
            <CityCombo key={c.id} city={c} arrange={arrange} />
          ))}
          {links.map((l) => (
            <Link key={l.id} id={l.id} from={l.from} to={l.to} label={l.label} data={{ kind: l.kind }} />
          ))}
        </Chart>
        <div className="hint">
          Double-click a combo to open or close it · drag to move · scroll to zoom · shift-click to
          multi-select
        </div>
      </div>

      <aside className="panel">
        <h1>Network combos</h1>
        <div className="sub">
          {devices.length + 1} nodes in {cities.length} cities. Nested combos, summary links, flowing traffic.
        </div>

        <div className="section">
          <h2>Combos</h2>
          <div className="btns">
            <button type="button" className="btn" onClick={() => chart.current?.openAll()}>
              Open all
            </button>
            <button type="button" className="btn" onClick={() => chart.current?.closeAll()}>
              Close all
            </button>
            <button type="button" className="btn" onClick={() => chart.current?.fit()}>
              Fit
            </button>
          </div>
          <div className="row">
            <span>Arrange combos</span>
            <select value={arrange} onChange={(e) => setArrange(e.target.value as ComboArrange)}>
              <option value="concentric">concentric</option>
              <option value="grid">grid</option>
              <option value="lens">lens</option>
              <option value="circle">circle</option>
            </select>
          </div>
          <div className="row">
            <span>Top level</span>
            <select value={topArrange} onChange={(e) => setTopArrange(e.target.value as TopArrange)}>
              <option value="organic">organic</option>
              <option value="grid">grid</option>
              <option value="circle">circle</option>
            </select>
          </div>
        </div>

        <div className="section">
          <h2>Links</h2>
          <div className="row">
            <span>Dash</span>
            <Seg value={dash} options={["solid", "dashed", "dotted"]} onChange={setDash} />
          </div>
          <div className="row">
            <span>Width {width.toFixed(1)}</span>
            <input
              type="range"
              min={0.5}
              max={4}
              step={0.1}
              value={width}
              onChange={(e) => setWidth(+e.target.value)}
            />
          </div>
          <div className="row">
            <span>Curve {curve.toFixed(2)}</span>
            <input
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={curve}
              onChange={(e) => setCurve(+e.target.value)}
            />
          </div>
          <div className="row">
            <span>Arrows</span>
            <Seg value={arrow} options={["none", "end", "both"]} onChange={setArrow} />
          </div>
          <div className="row">
            <span>Colour</span>
            <div className="swatches">
              {SWATCHES.map((c) => (
                <button
                  key={c}
                  type="button"
                  className="swatch"
                  style={{ background: c }}
                  aria-label={`Link colour ${c}`}
                  aria-pressed={c === color}
                  onClick={() => setColor(c)}
                />
              ))}
            </div>
          </div>
          <div className="row">
            <span>Traffic</span>
            <Toggle on={flow} onChange={setFlow} label="Flow" />
          </div>
        </div>

        <div className="section">
          <h2>Focus</h2>
          <div className="row">
            <span>Fade non-neighbours</span>
            <Toggle on={focus} onChange={setFocus} label="Focus" />
          </div>
        </div>

        <div className="section">
          <h2>Path finding</h2>
          <div className="row">
            <Toggle
              on={pathMode}
              onChange={(v) => {
                setPathMode(v);
                setEnds({});
              }}
              label="Path mode"
            />
          </div>
          <div className="row">
            <span>Traverse</span>
            <Seg value={traverse} options={["nodes", "combos"]} onChange={setTraverse} />
          </div>
          {pathMode && (
            <div className="path-status" data-testid="path-status">
              {!ends.start && "Click a start item."}
              {ends.start && !ends.end && (
                <>
                  From <b>{labelOf(ends.start)}</b>. Click an end item.
                </>
              )}
              {ends.start && ends.end && (
                <>
                  <b>{labelOf(ends.start)}</b> → <b>{labelOf(ends.end)}</b>:{" "}
                  {path ? `${path.links.length} hops via ${path.nodes.length} items` : "no path"}
                </>
              )}
            </div>
          )}
        </div>

        <div className="section">
          <h2>Selected</h2>
          <Inspector model={model} id={selection[selection.length - 1]} />
        </div>

        <div className="section">
          <details>
            <summary>API</summary>
            <pre className="code">{API_SNIPPET}</pre>
          </details>
        </div>
      </aside>
    </>
  );
}

function CombineDemo() {
  const chart = useRef<ChartHandle>(null);
  const [level, setLevel] = useState(2);
  const nodes = useMemo(
    () => devices.map((d) => ({ id: d.id, data: { city: d.city, subnet: d.subnet }, device: d })),
    [],
  );
  const deviceLinks = useMemo(() => links.filter((l) => l.from !== CENTRAL.id), []);

  return (
    <>
      <div className="stage">
        <Chart
          ref={chart}
          linkDefaults={{ flow: { speed: 30 } }}
          focus="neighbours"
          animation={{ duration: DURATION }}
          aria-label="Devices combined by city and subnet"
        >
          <CombineBy
            nodes={nodes}
            properties={["city", "subnet"]}
            level={level}
            renderNode={(n) => <DeviceNode d={n.device} />}
            renderCombo={(key, value, children, depth) => (
              <Combo
                id={key}
                label={value}
                icon={<Network />}
                defaultOpen={depth === 0 && value === "Edinburgh"}
                data={{ groupedBy: depth === 0 ? "city" : "subnet", value }}
              >
                {children}
              </Combo>
            )}
          />
          {deviceLinks.map((l) => (
            <Link key={l.id} id={l.id} from={l.from} to={l.to} />
          ))}
        </Chart>
        <div className="hint">Combos here are generated from node data with &lt;CombineBy&gt;</div>
      </div>
      <aside className="panel">
        <h1>CombineBy</h1>
        <div className="sub">
          The same {devices.length} devices, grouped from their <code>city</code> and <code>subnet</code>{" "}
          properties instead of hand-written JSX nesting.
        </div>
        <div className="section">
          <h2>Grouping level</h2>
          <div className="row">
            <span>
              Level {level}: {level === 1 ? "city" : "city → subnet"}
            </span>
            <input
              type="range"
              min={1}
              max={2}
              step={1}
              value={level}
              aria-label="Grouping level"
              onChange={(e) => setLevel(+e.target.value)}
            />
          </div>
          <div className="btns">
            <button type="button" className="btn" onClick={() => chart.current?.openAll()}>
              Open all
            </button>
            <button type="button" className="btn" onClick={() => chart.current?.closeAll()}>
              Close all
            </button>
            <button type="button" className="btn" onClick={() => chart.current?.fit()}>
              Fit
            </button>
          </div>
        </div>
        <div className="section">
          <pre className="code">{`<CombineBy
  nodes={devices}
  properties={["city", "subnet"]}
  level={${level}}
  renderNode={(n) => <Node … />}
  renderCombo={(key, value, kids) =>
    <Combo id={key} label={value}>
      {kids}
    </Combo>}
/>`}</pre>
        </div>
      </aside>
    </>
  );
}

export function App() {
  const [tab, setTab] = useState<"network" | "combine">("network");
  return (
    <div className="app">
      <div className="tabs" role="tablist" style={{ left: "calc((100% - 300px) / 2)" }}>
        <button type="button" role="tab" aria-selected={tab === "network"} onClick={() => setTab("network")}>
          Network
        </button>
        <button type="button" role="tab" aria-selected={tab === "combine"} onClick={() => setTab("combine")}>
          CombineBy
        </button>
      </div>
      {tab === "network" ? <NetworkDemo /> : <CombineDemo />}
    </div>
  );
}
