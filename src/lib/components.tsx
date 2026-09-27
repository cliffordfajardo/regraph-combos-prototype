import {
  createContext,
  Fragment,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { groupByProperties, type GroupTree, type Groupable } from "./analysis";
import type { ChartStore, ComboProps, Id, LinkProps, NodeProps } from "./model";

export interface ChartContextValue {
  store: ChartStore;
}

export const ChartContext = createContext<ChartContextValue | null>(null);
const ParentContext = createContext<Id | null>(null);

export const ParentProvider = ParentContext.Provider;

function useChartStore(component: string): ChartStore {
  const ctx = useContext(ChartContext);
  if (!ctx) throw new Error(`<${component}> must be rendered inside <Chart>`);
  return ctx.store;
}

/** Access the chart store from any descendant of <Chart>. */
export function useChart(): ChartContextValue {
  const ctx = useContext(ChartContext);
  if (!ctx) throw new Error("useChart() must be used inside <Chart>");
  return ctx;
}

function useRemoveOnUnmount(remove: () => void, id: Id) {
  const ref = useRef(remove);
  ref.current = remove;
  useLayoutEffect(() => () => ref.current(), [id]);
}

/** A leaf item. Renders nothing itself; it registers into the enclosing <Chart>. */
export function Node(props: NodeProps) {
  const store = useChartStore("Node");
  const parentId = useContext(ParentContext);
  useLayoutEffect(() => {
    store.upsertNode(props, parentId);
  });
  useRemoveOnUnmount(() => store.removeItem(props.id), props.id);
  return null;
}

export interface ComboComponentProps extends ComboProps {
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  children?: ReactNode;
}

/** A container item. Children nested in JSX become its members. */
export function Combo({ open, defaultOpen, onOpenChange, children, ...props }: ComboComponentProps) {
  const store = useChartStore("Combo");
  const parentId = useContext(ParentContext);
  const [innerOpen, setInnerOpen] = useState(!!defaultOpen);
  const isOpen = open ?? innerOpen;

  const latest = useRef({ controlled: open !== undefined, onOpenChange });
  latest.current = { controlled: open !== undefined, onOpenChange };
  const [requestOpen] = useState(() => (next: boolean) => {
    if (!latest.current.controlled) setInnerOpen(next);
    latest.current.onOpenChange?.(next);
  });

  useLayoutEffect(() => {
    store.upsertCombo(props, parentId, isOpen, requestOpen);
  });
  useRemoveOnUnmount(() => store.removeItem(props.id), props.id);
  return <ParentContext.Provider value={props.id}>{children}</ParentContext.Provider>;
}

/** A link between any two items (nodes or combos), at any nesting depth. */
export function Link(props: LinkProps) {
  const store = useChartStore("Link");
  useLayoutEffect(() => {
    store.upsertLink(props);
  });
  useRemoveOnUnmount(() => store.removeLink(props.id), props.id);
  return null;
}

export interface CombineByProps<N extends Groupable> {
  nodes: readonly N[];
  properties: readonly string[];
  level?: number;
  renderNode: (node: N) => ReactNode;
  /** `children` must be passed through as the combo's children. */
  renderCombo: (
    key: string,
    value: string,
    children: ReactNode,
    depth: number,
    property: string,
  ) => ReactNode;
}

/**
 * Data-driven grouping, like ReGraph's `combine={{ properties, level }}`: nodes are nested
 * into combos by successive property values.
 */
export function CombineBy<N extends Groupable>({
  nodes,
  properties,
  level,
  renderNode,
  renderCombo,
}: CombineByProps<N>) {
  const tree = groupByProperties(nodes, properties, level);
  const render = (items: GroupTree<N>[]): ReactNode =>
    items.map((t) =>
      t.kind === "leaf" ? (
        <Fragment key={`n:${t.node.id}`}>{renderNode(t.node)}</Fragment>
      ) : (
        <Fragment key={`g:${t.key}`}>
          {renderCombo(t.key, t.value, render(t.children), t.depth, t.property)}
        </Fragment>
      ),
    );
  return <>{render(tree)}</>;
}
