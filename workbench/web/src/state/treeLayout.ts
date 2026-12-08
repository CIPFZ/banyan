// Where the cards of a requirement's tree go. The tree is a top-down one, as in the concept
// drawing: a session's children stand in a row under it. A row that would be wider than the panel
// continues on the next row, under a line that runs down from the session at the left, so that any
// number of sessions stays readable at the panel's own size; depth grows downwards. Positions are
// the panel's own units, before any zoom.
import type { NodeInfo } from "@/lib/api";

export const CARD = { width: 150, height: 80 } as const;
export const SPACE = { siblings: 12, levels: 34, rows: 28, spine: 14, lead: 10, bus: 13 } as const;

export interface Placed {
  node: NodeInfo;
  depth: number;
  /** Top-left of the card. */
  x: number;
  y: number;
  parentId: string | null;
  /** Left edge of the session's own subtree; the line to rows that continue runs beside it. */
  spineX: number;
  /** Rows of children under this session, each the ids of its cards. Empty for a leaf. */
  rows: string[][];
}

export interface TreeLayout {
  cards: Placed[];
  width: number;
  height: number;
}

interface Box {
  width: number;
  height: number;
}

/** The root sessions of a requirement: the entry session, or every session that has no parent. */
export function rootsOf(nodes: NodeInfo[]): NodeInfo[] {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const entry = nodes.find((n) => n.kind === "project") ?? null;
  const rest = nodes.filter((n) => !(n.parentId && byId.has(n.parentId)) && (!entry || n.id !== entry.id));
  return entry ? [entry, ...rest] : rest;
}

/** Children by parent: a session hangs under its parent; sessions whose parent is not in the
 *  requirement hang under the entry session, or stand at the top when there is none. */
export function childrenOf(nodes: NodeInfo[]): { roots: NodeInfo[]; children: Map<string, NodeInfo[]> } {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const entry = nodes.find((n) => n.kind === "project") ?? null;
  const children = new Map<string, NodeInfo[]>();
  for (const n of nodes) {
    const parent = n.parentId ? byId.get(n.parentId) : undefined;
    const under = parent ? parent.id : entry && n.id !== entry.id ? entry.id : null;
    if (under) children.set(under, [...(children.get(under) ?? []), n]);
  }
  const roots = rootsOf(nodes);
  // Every session is reachable from a root. Records that go round (a under b under a) would
  // otherwise leave sessions out; such a session stands at the top.
  const seen = new Set<string>();
  const visit = (id: string) => {
    if (seen.has(id)) return;
    seen.add(id);
    for (const c of children.get(id) ?? []) visit(c.id);
  };
  for (const r of roots) visit(r.id);
  return { roots: [...roots, ...nodes.filter((n) => !seen.has(n.id))], children };
}

/** The tree of a requirement, laid out to be `width` wide at most where it can be. */
export function layoutTree(nodes: NodeInfo[], width: number): TreeLayout {
  const { roots, children } = childrenOf(nodes);
  const kidsOf = (id: string): NodeInfo[] => (id === "" ? roots : (children.get(id) ?? []).slice());

  const boxes = new Map<string, Box>();
  const rowsCache = new Map<string, NodeInfo[][]>();
  const rowHeights = new Map<string, number[]>();
  const rowWidth = (row: NodeInfo[]) => row.reduce((sum, c, i) => sum + (i ? SPACE.siblings : 0) + boxes.get(c.id)!.width, 0);

  // A session's children stand in one row when that row fits. When it does not, they take
  // several rows, and room is kept at the left for the line that reaches the further rows.
  // Roots take the whole width and are under no card.
  const rowsOf = (id: string): NodeInfo[][] => {
    const cached = rowsCache.get(id);
    if (cached) return cached;
    const pack = (room: number) => {
      const rows: NodeItem[][] = [];
      let row: NodeItem[] = [];
      for (const c of kidsOf(id)) {
        const w = boxes.get(c.id)!.width;
        if (row.length && rowWidth(row) + SPACE.siblings + w > room) {
          rows.push(row);
          row = [];
        }
        row.push(c);
      }
      if (row.length) rows.push(row);
      return rows;
    };
    const whole = pack(Math.max(CARD.width, width));
    const rows = whole.length > 1 && id !== "" ? pack(Math.max(CARD.width, width - SPACE.spine)) : whole;
    rowsCache.set(id, rows);
    return rows;
  };
  type NodeItem = NodeInfo;

  const measure = (n: NodeItem): Box => {
    // A box is put down first and replaced once the children are measured, so that records that
    // go round cannot make the recursion endless.
    const known = boxes.get(n.id);
    if (known) return known;
    boxes.set(n.id, { width: CARD.width, height: CARD.height });
    kidsOf(n.id).forEach(measure);
    const rows = rowsOf(n.id);
    let box: Box = { width: CARD.width, height: CARD.height };
    if (rows.length) {
      const heights = rows.map((row) => Math.max(...row.map((c) => boxes.get(c.id)!.height)));
      rowHeights.set(n.id, heights);
      const widest = Math.max(...rows.map(rowWidth));
      const rowsHeight = heights.reduce((a, b) => a + b, 0) + SPACE.rows * (rows.length - 1);
      box = { width: widest + (rows.length > 1 ? SPACE.spine : 0), height: CARD.height + SPACE.levels + rowsHeight };
    }
    boxes.set(n.id, box);
    return box;
  };
  roots.forEach(measure);

  const cards: Placed[] = [];
  const placeRow = (row: NodeItem[], left: number, top: number, depth: number, parentId: string | null) => {
    let x = left;
    for (const c of row) {
      place(c, x, top, depth, parentId);
      x += boxes.get(c.id)!.width + SPACE.siblings;
    }
  };
  const placed = new Set<string>();
  const place = (n: NodeItem, x: number, y: number, depth: number, parentId: string | null) => {
    if (placed.has(n.id)) return;
    placed.add(n.id);
    const box = boxes.get(n.id)!;
    const rows = rowsOf(n.id);
    const wrapped = rows.length > 1;
    cards.push({ node: n, depth, x: x + (box.width - CARD.width) / 2, y, parentId, spineX: x, rows: rows.map((row) => row.map((c) => c.id)) });
    const heights = rowHeights.get(n.id) ?? [];
    let top = y + CARD.height + SPACE.levels;
    rows.forEach((row, r) => {
      const inner = box.width - (wrapped ? SPACE.spine : 0);
      placeRow(row, x + (wrapped ? SPACE.spine : 0) + (inner - rowWidth(row)) / 2, top, depth + 1, n.id);
      top += heights[r]! + SPACE.rows;
    });
  };

  // The root sessions stand at the top, starting at the left edge of the drawing; when there are
  // several they take rows like any other row of children, with no card above them. The drawing is
  // as wide and as tall as its cards, and the panel centres it.
  const topRows = rowsOf("");
  if (!topRows.length) return { cards, width: 0, height: 0 };
  let bottom = 0;
  for (const row of topRows) {
    placeRow(row, 0, bottom, 0, null);
    bottom += Math.max(...row.map((c) => boxes.get(c.id)!.height)) + SPACE.rows;
  }
  const left = Math.min(...cards.map((c) => c.x));
  for (const c of cards) c.x -= left;
  for (const c of cards) c.spineX -= left;
  return { cards, width: Math.max(...cards.map((c) => c.x + CARD.width)), height: bottom - SPACE.rows };
}

/** The line from a session's card down to one of the children in its first row. */
export function edgePath(parent: Placed, child: Placed): string {
  const fromY = parent.y + CARD.height;
  const toX = child.x + CARD.width / 2;
  const midY = fromY + SPACE.levels / 2;
  return `M${parent.x + CARD.width / 2} ${fromY}V${midY}H${toX}V${child.y}`;
}

/** Whether a child is in the first row under its session (the others are reached by the spine). */
export function firstRowChild(parent: Placed, child: Placed): boolean {
  return parent.rows[0]?.includes(child.node.id) ?? false;
}

/** The lines for a session whose children take more than one row: one down the left of its subtree
 *  from the card, and one along above each further row. */
export function wrappedPaths(parent: Placed, cards: Placed[]): string[] {
  if (parent.rows.length <= 1) return [];
  const x = parent.spineX + 6;
  const fromY = parent.y + CARD.height;
  const further = parent.rows.slice(1).flat();
  if (!further.length) return [];
  const last = cards.find((c) => c.node.id === further.at(-1));
  if (!last) return [];
  const out = [`M${parent.x + CARD.width / 2} ${fromY}V${fromY + SPACE.lead}H${x}V${last.y - SPACE.bus}`];
  for (let r = 1; r < parent.rows.length; r++) {
    const row = parent.rows[r]!.map((id) => cards.find((c) => c.node.id === id)).filter((c): c is Placed => !!c);
    const toX = row.at(-1)!.x + CARD.width / 2;
    out.push(`M${x} ${row[0]!.y - SPACE.bus}H${toX}`);
  }
  return out;
}
