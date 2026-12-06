/**
 * Unified bezier rendering shader for all UI shapes (stroke and fill).
 *
 * Inspired by Vello's unified fill/stroke approach where all shapes are rendered
 * through a single pipeline (GPU-friendly Stroke Expansion,
 * Levien & Uguray 2024, https://arxiv.org/abs/2405.00127).
 * See also: https://github.com/linebender/vello/blob/main/vello_shaders/shader/flatten.wgsl
 *
 * Strokes and fills are expanded to filled quads by offsetting along the curve
 * normal by ±(halfWidth + 1px AA margin), producing a triangle-list quad strip.
 * Edges are anti-aliased analytically: the fragment shader evaluates box-filter
 * coverage from the signed pixel distance to the true edge, symmetric on both
 * sides, so no MSAA or fwidth is involved.
 *
 * Vertex buffer 0 (stepMode: vertex):  [t, side] per vertex.
 *   - t:    parametric position along the curve (0..1)
 *   - side: lateral offset direction (-1 or +1)
 *
 * Vertex buffer 1 (stepMode: instance): per bezier segment data (19 floats).
 *   - halfWidth0/halfWidth1 enable variable-width strokes:
 *     - Constant width (outlines): halfWidth0 == halfWidth1
 *     - Tapered fills (diamonds):  halfWidth0 != halfWidth1
 *     - Thick fills (rectangles, circles): halfWidth = shape extent
 *   - miter0/miter1 replace the curve normal at polyline joints. Adjacent line
 *     instances store the same miter vector at their shared vertex, so their
 *     quads meet on one edge. A zero vector keeps the curve normal.
 *   - cap = 1 gives a line instance round ends: the quad reaches half a width
 *     past both ends, and the fragment measures the distance to the segment
 *     instead of to the infinite line. A zero-length instance draws a dot.
 *     A round-capped instance ignores its miters.
 *
 * All UI shapes (outlines, filled rectangles, filled circles, diamonds) are
 * represented as cubic bezier segments and rendered through this single pipeline.
 */
export const BEZIER_PATH_SHADER = /* wgsl */ `
struct Uniforms {
  viewportX: f32,
  viewportY: f32,
  zoom: f32,
  canvasWidth: f32,
  canvasHeight: f32,
  rotSin: f32,
  rotCos: f32,
}

@group(0) @binding(0) var<uniform> uniforms: Uniforms;

struct VertexInput {
  @location(0) tAndSide: vec2<f32>,  // x = parametric t, y = side (-1 or +1)
}

struct InstanceInput {
  @location(1) p0:         vec2<f32>,
  @location(2) cp1:        vec2<f32>,
  @location(3) cp2:        vec2<f32>,
  @location(4) p1:         vec2<f32>,
  @location(5) color:      vec4<f32>,
  @location(6) halfWidth0: f32,       // half-width at t=0 (start)
  @location(7) halfWidth1: f32,       // half-width at t=1 (end)
  @location(8) miter0:     vec2<f32>, // offset direction at t=0, or zero
  @location(9) miter1:     vec2<f32>, // offset direction at t=1, or zero
  @location(10) cap:       f32,       // 1 = round ends, 0 = butt ends
}

struct VertexOutput {
  @builtin(position) position: vec4<f32>,
  @location(0) color: vec4<f32>,
  // Signed lateral distance from the curve centerline, in screen pixels.
  @location(1) distPx: f32,
  // Half-width of the visible stroke core, in screen pixels.
  @location(2) coreHalfWidthPx: f32,
  // Screen-pixel distance past the start (x) and the end (y) of a round-capped
  // line, negative inside. Butt ends leave both far negative.
  @location(3) pastEndsPx: vec2<f32>,
  // Alpha factor of a sub-pixel stroke, applied once more past a round end.
  @location(4) capAlphaScale: f32,
}

@vertex
fn vertexMain(vertex: VertexInput, instance: InstanceInput) -> VertexOutput {
  var output: VertexOutput;

  let t    = vertex.tAndSide.x;
  let side = vertex.tAndSide.y;

  let mt  = 1.0 - t;
  let mt2 = mt * mt;
  let mt3 = mt2 * mt;
  let t2  = t * t;
  let t3  = t2 * t;

  // Cubic bezier position: B(t) = (1-t)³P0 + 3(1-t)²tP1 + 3(1-t)t²P2 + t³P3
  let pos = mt3        * instance.p0
          + 3.0*mt2*t  * instance.cp1
          + 3.0*mt *t2 * instance.cp2
          + t3         * instance.p1;

  // Tangent direction (proportional to B'(t)/3 — magnitude irrelevant for normalize)
  let tang = mt2             * (instance.cp1 - instance.p0)
           + 2.0 * mt * t   * (instance.cp2 - instance.cp1)
           + t2              * (instance.p1  - instance.cp2);

  let chord = instance.p1 - instance.p0;
  var tangFinal = tang;
  let tangLen = length(tang);
  if (tangLen < 0.00001) {
    // Degenerate bezier (e.g. p0==cp1 or cp2==p1): tangent is zero at endpoints.
    // Fall back to chord direction p0→p1.
    tangFinal = chord;
  }
  let finalLen = length(tangFinal);
  let roundCap = instance.cap > 0.5;
  // Direction the round caps extend along; a zero-length dot picks any.
  let chordLen = length(chord);
  var capDir = vec2<f32>(1.0, 0.0);
  if (chordLen > 0.00001) {
    capDir = chord / chordLen;
  }
  var normal = vec2<f32>(0.0, 0.0);
  if (finalLen > 0.00001) {
    normal = vec2<f32>(-tangFinal.y, tangFinal.x) / finalLen;
  } else if (roundCap) {
    normal = vec2<f32>(-capDir.y, capDir.x);
  }

  // Linearly interpolate half-width along the curve (enables tapered fills)
  let hw = mix(instance.halfWidth0, instance.halfWidth1, t);

  // Analytic AA operates in screen pixels: normal offsets are isotropic under
  // the viewport transform, so world-units × zoom = screen pixels exactly.
  let hwPx = hw * uniforms.zoom;
  // Sub-pixel strokes keep a half-pixel core and compensate with alpha,
  // avoiding the ropy look of geometry thinner than one pixel.
  let coreHwPx = max(hwPx, 0.5);
  let alphaScale = clamp(hwPx * 2.0, 0.0, 1.0);
  // Expand the quad one pixel past the visible edge so the coverage ramp
  // (edge ±0.5px) completes before the geometry is clipped.
  let quadHwPx = coreHwPx + 1.0;

  // A line instance (cp1 = p0, cp2 = p1) places its vertex along the chord
  // with this weight. Blending the miters by the same weight keeps the quad's
  // side edges straight, parallel to the chord at the stroke half-width.
  let chordWeight = 3.0 * mt * t2 + t3;
  let miter = mix(instance.miter0, instance.miter1, chordWeight);
  var offsetDir = normal;
  // Round ends measure along the chord, which needs offsets square to it.
  if (!roundCap && dot(miter, miter) > 0.0) {
    offsetDir = miter;
  }

  var center = pos;
  var pastEnds = vec2<f32>(-1.0e6, -1.0e6);
  if (roundCap) {
    // The bezier sum drifts off the chord by float error, which folds the
    // collapsed middle quads of a dot over its end quads; the chord does not.
    center = instance.p0 + chord * chordWeight;
    // Stretch the end vertices past each end so the half discs fit.
    let reach = quadHwPx / uniforms.zoom;
    if (t <= 0.0) {
      center = center - capDir * reach;
    } else if (t >= 1.0) {
      center = center + capDir * reach;
    }
    pastEnds = vec2<f32>(
      dot(instance.p0 - center, capDir),
      dot(center - instance.p1, capDir),
    ) * uniforms.zoom;
  }

  let worldPos = center + offsetDir * side * (quadHwPx / uniforms.zoom);

  let relX = (worldPos.x - uniforms.viewportX) * uniforms.zoom;
  let relY = (worldPos.y - uniforms.viewportY) * uniforms.zoom;
  let rotX = relX * uniforms.rotCos - relY * uniforms.rotSin;
  let rotY = relX * uniforms.rotSin + relY * uniforms.rotCos;
  let ndcX = rotX / (uniforms.canvasWidth / 2.0);
  let ndcY = rotY / (uniforms.canvasHeight / 2.0);

  output.position        = vec4<f32>(ndcX, ndcY, 0.0, 1.0);
  output.color           = vec4<f32>(instance.color.rgb, instance.color.a * alphaScale);
  output.distPx          = side * quadHwPx;
  output.coreHalfWidthPx = coreHwPx;
  output.pastEndsPx      = pastEnds;
  output.capAlphaScale   = alphaScale;
  return output;
}

@fragment
fn fragmentMain(input: VertexOutput) -> @location(0) vec4<f32> {
  // Box-filter coverage: linear 1px ramp centered on the true stroke edge,
  // symmetric inside/outside. Distances are already in pixels, no fwidth.
  // Past a round end, the distance runs to the end point instead.
  let past = max(max(input.pastEndsPx.x, input.pastEndsPx.y), 0.0);
  var dist = abs(input.distPx);
  // color.a already thins a sub-pixel stroke by its width. A cap's area
  // shrinks with the square of the width, so it thins once more.
  var capScale = 1.0;
  if (past > 0.0) {
    dist = length(vec2<f32>(past, input.distPx));
    capScale = input.capAlphaScale;
  }
  let coverage = clamp(input.coreHalfWidthPx - dist + 0.5, 0.0, 1.0);
  let a = input.color.a * coverage * capScale;
  return vec4f(input.color.rgb * a, a);
}
`;
