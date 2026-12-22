// The layout root, a VStack. Rows top to bottom: the one-row header; the
// TreeView (sized to its content, hidden below 80 columns and wherever the
// caller turns it off); the ScrollView transcript (grow 1, follow-end), with
// the rail beside it on a wide terminal; the
// diff / journal panel (its title rule, a body sized to its content up to a
// cap, its closing rule; present only while open); the transient notice row
// (0–2 rows); the editor; the one-row status line; the key-hint row. Slots
// are Components; this module owns arrangement only.

import { RAIL_CELLS } from './rail.js';
import type { Component } from './tui-boundary.js';
import { HStack, VStack } from './tui-boundary.js';

/** @internal */
export const NARROW_COLUMNS = 80;

// The most rows an open panel's body takes; a shorter document takes only
// its own rows, and a longer one scrolls.
export const PANEL_MAX_ROWS = 16;

// Structural viewport (matches Pi's LayoutViewport {width, height} without
// importing its layout internals through the seam).
export interface Viewport {
  width: number;
  height: number;
}

// The tree row sizes to its content up to this many rows, so a short tree
// never leaves the top of the screen blank.
/** @internal */
export const TREE_MAX_ROWS = 6;

export interface LayoutSlots {
  // Optional one-line header above everything else.
  header?: Component;
  tree: Component;
  // Whether the tree row shows at all (the lane hides it until
  // Ctrl-T asks for it). Absent keeps it on; the width gate applies either
  // way.
  treeVisible?: () => boolean;
  transcript: Component;
  // A column beside the transcript, where the terminal is wide enough.
  rail?: {
    component: Component;
    visible: (viewport: Viewport) => boolean;
  };
  status: Component;
  editor: Component;
  // The transient notice row above the editor (turn outcome,
  // command replies, the working line) and the key-hint row at the bottom.
  // Both size to their content, so an empty notice takes no row.
  notice?: Component;
  hints?: Component;
  // The diff/journal panel row. Optional so the four-row
  // arrangement is unchanged for callers that have no panel; when present,
  // the rows are only laid out while `panel.isOpen()` — a closed panel must
  // not reserve blank rows. NOT width-gated: an operator on a narrow
  // terminal still gets the panels (only the tree collapses there). `top`
  // and `bottom` are the box's one-row rules around the scrolling body.
  panel?: {
    component: Component;
    isOpen: () => boolean;
    top?: Component;
    bottom?: Component;
  };
}

export function buildLayoutRoot(slots: LayoutSlots): VStack {
  // The tree hides below 80 columns; Pi's Stack consults `visible` per
  // viewport at render time (proven by the narrow snapshot test).
  const treeVisible = (viewport: Viewport): boolean =>
    viewport.width >= NARROW_COLUMNS && (slots.treeVisible?.() ?? true);
  // Structural StackEntry (Pi's StackChild): field-for-field compatible with
  // the seam's VStack children without widening tui-boundary.ts.
  type Row = {
    component: Component;
    basis?: number | 'auto';
    grow?: number;
    shrink?: number;
    minSize?: number;
    maxSize?: number;
    visible?: (viewport: Viewport) => boolean;
  };
  const rows: Row[] = [];
  if (slots.header !== undefined) {
    rows.push({ component: slots.header, basis: 1, shrink: 0 });
  }
  rows.push(
    {
      component: slots.tree,
      basis: 'auto',
      shrink: 0,
      maxSize: TREE_MAX_ROWS,
      visible: treeVisible,
    },
    {
      component: slots.transcript,
      grow: 1,
      shrink: 1,
      minSize: 3,
      visible: (viewport) => slots.rail?.visible(viewport) !== true,
    },
  );
  if (slots.rail !== undefined) {
    const { component, visible } = slots.rail;
    rows.push({
      component: new HStack(
        [
          { component: slots.transcript, basis: 0, grow: 1, shrink: 1 },
          { component, basis: RAIL_CELLS, shrink: 0 },
        ],
        { gap: 0, align: 'stretch' },
      ),
      // Sizes that start from a number are not measured: measuring would
      // render the whole transcript once more, at another width.
      basis: 3,
      grow: 1,
      shrink: 1,
      minSize: 3,
      visible,
    });
  }
  if (slots.panel !== undefined) {
    // Read through the slot, not a captured boolean: the callback runs per
    // render, so a toggle takes effect on the next frame.
    const panel = slots.panel;
    const open = (): boolean => panel.isOpen();
    if (panel.top !== undefined) {
      rows.push({ component: panel.top, basis: 1, shrink: 0, visible: open });
    }
    // The body never shrinks: rows shrink in proportion to their size, and
    // the transcript measures as its whole content, so a long transcript
    // would squeeze an open panel to nothing. The body measures at most the
    // rows the terminal can spare instead (app/panel.ts).
    rows.push({
      component: panel.component,
      basis: 'auto',
      shrink: 0,
      minSize: 1,
      maxSize: PANEL_MAX_ROWS,
      visible: open,
    });
    if (panel.bottom !== undefined) {
      rows.push({
        component: panel.bottom,
        basis: 1,
        shrink: 0,
        visible: open,
      });
    }
  }
  if (slots.notice !== undefined) {
    rows.push({ component: slots.notice, basis: 'auto', shrink: 0 });
  }
  rows.push(
    { component: slots.editor, basis: 'auto', shrink: 0 },
    { component: slots.status, basis: 'auto', shrink: 0 },
  );
  if (slots.hints !== undefined) {
    rows.push({ component: slots.hints, basis: 'auto', shrink: 0 });
  }
  return new VStack(rows, { gap: 0, align: 'stretch' });
}
