# regraph-combos-prototype

A ReGraph-style network chart with animated, nested **combos**, written as a small React 19 library (`src/lib`) plus a demo (`src/demo`).

![Nested combo open](docs/screenshots/10-gif-match-selected.png)

## Run

```sh
bun install
bun run dev        # http://localhost:3000  (append ?slow for 4s animations)
bun test           # model, layout, analysis
bunx tsc --noEmit
```

## API

```tsx
<Chart ref={chart} arrange="organic" linkDefaults={{ dash: "dashed", flow: true }}
       focus="neighbours" highlight={path} selection={ids} onSelectionChange={setIds}>
  <Combo id="edinburgh" label="Edinburgh" sublabel="151.44.89.160" icon={<Network />} defaultOpen>
    <Combo id="subnet-91" label="192.168.91.0" arrange="concentric">
      <Node id="d-91-109" label="192.168.91.109" icon={<Laptop />}
            glyphs={[{ position: "ne", content: "!", color: "#e5484d" }]} />
    </Combo>
  </Combo>
  <Link id="l1" from="london" to="d-91-109" label="120 Mbps" />
</Chart>
```

- `<Node>`, `<Combo>` and `<Link>` render nothing; they register into the chart's store, so wrapper components and `.map()` work anywhere below `<Chart>`.
- `<Combo>` open state can be controlled (`open` + `onOpenChange`) or uncontrolled (`defaultOpen`). Double-click toggles it.
- `<CombineBy nodes properties level renderNode renderCombo>` builds nested combos from node data.
- `ChartHandle`: `fit(ids?)`, `zoomTo(k)`, `openAll()`, `closeAll()`, `getModel()`.
- `shortestPath(model, from, to, { traverse: "nodes" | "combos" })`: BFS over the leaf graph, or over the graph as currently drawn.

## How it works

| Module | Role |
| --- | --- |
| `model.ts` | Normalized `Map` store; `resolveVisible` (outermost closed ancestor represents a node), `aggregateLinks` (summary links) |
| `layout.ts` | Bottom-up sizing: open combos arrange children locally (concentric / grid / lens / circle) and wrap them; top level is d3-force seeded from the previous positions |
| `animate.ts` | One rAF loop tweens item geometry, link opacity and the camera, writing SVG attributes through refs (no per-frame React renders) |
| `Chart.tsx` / `views.tsx` | Diffing entering/exiting items, camera framing, interaction, layered SVG |

Screenshots of each verified behaviour are in `docs/screenshots/`.
