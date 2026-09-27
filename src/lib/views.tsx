import { memo, useCallback, useLayoutEffect, useRef, type CSSProperties, type ReactNode } from "react";
import type { Animator, ItemRole, LinkSpec } from "./animate";
import {
  similar,
  type ComboProps,
  type DashStyle,
  type Glyph,
  type Id,
  type Item,
  type LinkStyle,
} from "./model";

export const DEFAULT_NODE_COLOR = "#3f4a55";
export const DEFAULT_ICON_COLOR = "#cfe2ff";

function useBind(animator: Animator, id: Id, role: ItemRole) {
  return useCallback((el: Element | null) => animator.bindItem(id, role, el), [animator, id, role]);
}

function cx(...parts: (string | false | null | undefined)[]) {
  return parts.filter(Boolean).join(" ");
}

export interface ItemViewProps {
  id: Id;
  item: Item;
  depth: number;
  /** Target content scale, for stroke widths that must not scale with the tween. */
  scale: number;
  baseRadius: number;
  animator: Animator;
  dim: boolean;
  exiting: boolean;
}

function wrapClass(p: Pick<ItemViewProps, "dim" | "exiting">) {
  return cx("rg-item", p.dim && "rg-dim", p.exiting && "rg-exiting");
}

const DEPTH_BORDER = ["#bfd0e6", "#7b8ba1", "#7b8ba1"];

export const ComboBackground = memo(function ComboBackground(p: ItemViewProps) {
  const ref = useBind(p.animator, p.id, "bg");
  const props = p.item.props as ComboProps;
  const border = props.openStyle?.border;
  const w = (border?.width ?? 1.25) * p.scale;
  const dash = border?.dash ?? (p.depth === 0 ? "solid" : "dashed");
  const dashArray =
    dash === "solid" ? undefined : (dash === "dashed" ? [4, 4] : dash).map((d) => d * p.scale).join(" ");
  return (
    <g className={wrapClass(p)}>
      <circle
        ref={ref}
        data-id={p.id}
        data-kind="combo"
        className={cx("rg-combo-bg", p.item.kind === "combo" && p.item.open && "rg-open")}
        fill={props.openStyle?.fill ?? "var(--rg-combo-fill)"}
        stroke={border?.color ?? DEPTH_BORDER[Math.min(p.depth, 2)]}
        strokeWidth={w}
        strokeDasharray={dashArray}
      />
    </g>
  );
});

function Icon({ icon, size, color }: { icon: ReactNode | string; size: number; color: string }) {
  if (icon == null || icon === false) return null;
  if (typeof icon === "string")
    return <image href={icon} x={-size / 2} y={-size / 2} width={size} height={size} />;
  return (
    <svg
      x={-size / 2}
      y={-size / 2}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      overflow="visible"
      style={{ color }}
      className="rg-icon"
    >
      {icon}
    </svg>
  );
}

export const ItemBody = memo(function ItemBody(p: ItemViewProps) {
  const ref = useBind(p.animator, p.id, "body");
  const { props } = p.item;
  const color = props.color ?? DEFAULT_NODE_COLOR;
  const R = p.baseRadius;
  const isCombo = p.item.kind === "combo";
  const open = p.item.kind === "combo" && p.item.open;
  return (
    <g className={wrapClass(p)}>
      <g
        ref={ref}
        data-id={p.id}
        data-kind={p.item.kind}
        className={cx("rg-body", isCombo && "rg-combo-body", open && "rg-open")}
      >
        {isCombo && <circle r={R + 3.5} className="rg-combo-ring" stroke={color} />}
        <circle r={R} fill={color} className="rg-disc" />
        <Icon icon={props.icon} size={R * 1.1} color={props.iconColor ?? DEFAULT_ICON_COLOR} />
      </g>
    </g>
  );
});

export const ItemLabel = memo(function ItemLabel(p: ItemViewProps) {
  const ref = useBind(p.animator, p.id, "label");
  const { label, sublabel } = p.item.props;
  if (!label && !sublabel) return null;
  const d = Math.min(p.depth, 5);
  return (
    <g className={wrapClass(p)}>
      <g ref={ref} data-kind={p.item.kind} className={cx("rg-label", `rg-d${d}`)}>
        {label && (
          <text y={15} className="rg-l1">
            {label}
          </text>
        )}
        {sublabel && (
          <text y={label ? 29 : 15} className="rg-l2">
            {sublabel}
          </text>
        )}
      </g>
    </g>
  );
});

export const ItemGlyphs = memo(function ItemGlyphs(p: ItemViewProps & { count: number | null }) {
  const ref = useBind(p.animator, p.id, "glyphs");
  const glyphs: Glyph[] = [...(p.item.props.glyphs ?? [])];
  if (p.count !== null) {
    const taken = new Set(glyphs.map((g) => g.position ?? "ne"));
    glyphs.push({
      position: taken.has("se") ? "sw" : "se",
      content: String(p.count),
      color: "#ffffff",
      textColor: "#33404d",
    });
  }
  if (!glyphs.length) return null;
  return (
    <g className={wrapClass(p)}>
      <g ref={ref} data-kind={p.item.kind} className="rg-glyphs">
        {glyphs.map((g, i) => {
          const text = typeof g.content === "string" || typeof g.content === "number";
          const wide = text && String(g.content).length > 1;
          const rw = wide ? 6 + String(g.content).length * 3 : 8;
          return (
            <g key={i} data-pos={g.position ?? "ne"} className="rg-glyph">
              <rect
                x={-rw}
                y={-8}
                width={rw * 2}
                height={16}
                rx={8}
                fill={g.color ?? "#e5484d"}
                className={g.color === "#ffffff" ? "rg-glyph-light" : undefined}
              />
              {text ? (
                <text className="rg-glyph-text" fill={g.textColor ?? "#fff"} dy="0.35em">
                  {String(g.content)}
                </text>
              ) : (
                g.content
              )}
            </g>
          );
        })}
      </g>
    </g>
  );
});

export const Halo = memo(function Halo(p: {
  id: Id;
  animator: Animator;
  variant: "select" | "path";
  kind: Item["kind"];
}) {
  const role: ItemRole = p.variant === "select" ? "halo" : "ring";
  const ref = useBind(p.animator, p.id, role);
  return (
    <g ref={ref} data-kind={p.kind} className="rg-halo-pos">
      <g className={p.variant === "select" ? "rg-halo-anim" : "rg-ring-anim"}>
        <circle className={p.variant === "select" ? "rg-halo" : "rg-ring"} />
      </g>
    </g>
  );
});

export function dashArrayOf(dash: DashStyle | undefined, width: number): number[] | null {
  if (!dash || dash === "solid") return null;
  if (dash === "dashed") return [5 + width * 1.5, 3.5 + width * 1.5];
  if (dash === "dotted") return [0.01, 2.5 + width * 2];
  return dash;
}

export interface ResolvedLinkStyle extends Required<Omit<LinkStyle, "label" | "flow">> {
  label?: string;
  flow: false | { speed: number; glyph: "dot" | "arrow" };
}

export interface LinkViewProps {
  id: Id;
  from: Id;
  to: Id;
  style: ResolvedLinkStyle;
  scale: number;
  offset: number;
  animator: Animator;
  dim: boolean;
  highlighted: boolean;
  selected: boolean;
  exiting: boolean;
  summary: boolean;
}

const MAX_DOTS = 12;

export const LinkView = memo(
  function LinkView(p: LinkViewProps) {
    const group = useRef<SVGGElement>(null);
    const path = useRef<SVGPathElement>(null);
    const hit = useRef<SVGPathElement>(null);
    const dots = useRef<SVGGElement>(null);
    const arrows = useRef<SVGPathElement>(null);
    const label = useRef<SVGGElement>(null);

    const { style, scale } = p;
    const color = p.highlighted ? "var(--rg-accent)" : p.selected ? "var(--rg-select)" : style.color;
    const width = (style.width + (p.highlighted || p.selected ? 1.5 : 0)) * scale;
    const dashes = dashArrayOf(style.dash, style.width)?.map((d) => d * scale) ?? null;
    const period = dashes ? dashes.reduce((a, b) => a + b, 0) * (dashes.length % 2 ? 2 : 1) : 0;
    const flow = style.flow;
    const arrowStart = style.arrow === "start" || style.arrow === "both";
    const arrowEnd = style.arrow === "end" || style.arrow === "both";
    const arrowSize = (6 + style.width * 2) * scale;
    const flowSpeed = flow ? flow.speed * scale : 0;
    const dotSpacing = 46 * scale;

    useLayoutEffect(() => {
      const spec: LinkSpec = {
        from: p.from,
        to: p.to,
        curve: style.curve,
        offset: p.offset,
        arrowStart,
        arrowEnd,
        arrowSize,
        flowSpeed,
        dotSpacing,
        orientDots: flow ? flow.glyph === "arrow" : false,
      };
      return p.animator.bindLink(
        p.id,
        {
          group: group.current!,
          path: path.current!,
          hit: hit.current,
          dots: dots.current,
          arrows: arrows.current,
          label: label.current,
        },
        spec,
      );
    }, [
      p.animator,
      p.id,
      p.from,
      p.to,
      style.curve,
      p.offset,
      arrowStart,
      arrowEnd,
      arrowSize,
      flowSpeed,
      dotSpacing,
      flow && flow.glyph,
      !!style.label,
    ]);

    const pathStyle: CSSProperties | undefined =
      flow && period
        ? ({
            "--rg-dash": `${period}px`,
            animationDuration: `${Math.max(0.2, period / Math.max(flow.speed * scale, 1))}s`,
          } as CSSProperties)
        : undefined;

    const text = style.label;
    const pillW = text ? text.length * 6.4 + 12 : 0;
    const dotR = Math.max(2.2, style.width * 1.4) * scale;

    return (
      <g className={cx("rg-item", p.dim && "rg-dim", p.exiting && "rg-exiting")}>
        <g
          ref={group}
          className={cx("rg-link", p.summary && "rg-summary")}
          data-id={p.id}
          data-kind="link"
          opacity={0}
        >
          <path ref={hit} className="rg-link-hit" strokeWidth={Math.max(10, width * 4)} />
          <path
            ref={path}
            className={cx("rg-link-path", !!flow && period > 0 && "rg-flow")}
            stroke={color}
            strokeWidth={width}
            strokeDasharray={dashes?.join(" ")}
            strokeLinecap={style.dash === "dotted" ? "round" : "butt"}
            style={pathStyle}
          />
          {(arrowStart || arrowEnd) && <path ref={arrows} fill={color} className="rg-arrows" />}
          {flow && (
            <g ref={dots} className="rg-dots">
              {Array.from({ length: MAX_DOTS }, (_, i) =>
                flow.glyph === "arrow" ? (
                  <path
                    key={i}
                    d={`M${-dotR * 1.2},${-dotR} L${dotR * 1.4},0 L${-dotR * 1.2},${dotR}Z`}
                    fill={color}
                    visibility="hidden"
                  />
                ) : (
                  <circle
                    key={i}
                    r={dotR}
                    className="rg-dot"
                    stroke={color}
                    strokeWidth={Math.max(0.8, style.width * 0.8) * scale}
                    visibility="hidden"
                  />
                ),
              )}
            </g>
          )}
          {text && (
            <g ref={label} className="rg-link-label">
              <g transform={`scale(${scale})`}>
                <rect x={-pillW / 2} y={-9} width={pillW} height={18} rx={9} stroke={color} />
                <text dy="0.35em">{text}</text>
              </g>
            </g>
          )}
        </g>
      </g>
    );
  },
  // Styles are re-resolved on every chart render; compare them by value.
  (a, b) => similar(a, b, 3),
);
