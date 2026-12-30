import { assert, assertEquals } from "./_assert.ts";
import {
  screenPointToWorld,
  strokeHitByPoint,
  type ViewportTransform,
  worldPointToScreen,
} from "../../utils/sketch/canvasRenderer.ts";
import type { SketchStroke } from "../realtime/whiteboardScene.ts";

Deno.test("Detective overlay world-space mapping keeps circled nodes locked across zoom & pan", () => {
  // Suppose a topic node sits at graph world coordinates (320, 180).
  const nodeWorld: [number, number] = [320, 180];

  // Camera 1: user is zoomed in 1.6x and panned to (40, -25), then circles the node.
  const camDraw: ViewportTransform = { x: 40, y: -25, k: 1.6 };
  const nodeScreenAtDraw = worldPointToScreen(
    nodeWorld[0],
    nodeWorld[1],
    camDraw,
  );
  // User draws a point 24 screen-px right of the node center.
  const strokeWorld = screenPointToWorld(
    nodeScreenAtDraw[0] + 24,
    nodeScreenAtDraw[1],
    camDraw,
  );
  assertEquals(strokeWorld[0], nodeWorld[0] + 15); // 24 / 1.6 = 15 world units
  assertEquals(strokeWorld[1], nodeWorld[1]);

  // Camera 2: user zooms way out to 0.5x and pans to (210, 95).
  const camZoomedOut: ViewportTransform = { x: 210, y: 95, k: 0.5 };
  const nodeScreenOut = worldPointToScreen(
    nodeWorld[0],
    nodeWorld[1],
    camZoomedOut,
  );
  const strokeScreenOut = worldPointToScreen(
    strokeWorld[0],
    strokeWorld[1],
    camZoomedOut,
  );

  // Relative screen offset shrinks proportionally with k (15 * 0.5 = 7.5px)
  // and stays pinned directly to the node's new screen center.
  assertEquals(strokeScreenOut[0] - nodeScreenOut[0], 7.5);
  assertEquals(strokeScreenOut[1] - nodeScreenOut[1], 0);

  // Camera 3: user zooms in to 2.5x — offset grows proportionally (15 * 2.5 = 37.5px).
  const camZoomedIn: ViewportTransform = { x: -120, y: 60, k: 2.5 };
  const nodeScreenIn = worldPointToScreen(
    nodeWorld[0],
    nodeWorld[1],
    camZoomedIn,
  );
  const strokeScreenIn = worldPointToScreen(
    strokeWorld[0],
    strokeWorld[1],
    camZoomedIn,
  );
  assertEquals(strokeScreenIn[0] - nodeScreenIn[0], 37.5);
  assertEquals(strokeScreenIn[1] - nodeScreenIn[1], 0);
});

Deno.test("strokeHitByPoint scales eraser hit tolerance inversely with zoom level", () => {
  const stroke: SketchStroke = {
    id: "s1",
    version: 1,
    type: "stroke",
    tool: "pen",
    color: "#1f1c18",
    size: 2.4,
    points: [[0, 0], [100, 0]],
  };

  // At 0.5x zoom-out, 18 world-units away is only 9 screen-px — eraser should hit.
  assert(strokeHitByPoint(stroke, [50, 18], 0.5));
  // At 2.5x zoom-in, 18 world-units away is 45 screen-px — eraser should NOT hit.
  assertEquals(strokeHitByPoint(stroke, [50, 18], 2.5), false);
  // At 2.5x zoom-in, 3 world-units away (7.5 screen-px) DOES hit.
  assert(strokeHitByPoint(stroke, [50, 3], 2.5));
});
