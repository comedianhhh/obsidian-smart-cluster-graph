import { polygonHull } from 'd3-polygon';
import { ClusterGroup } from '../types';
import tinycolor from 'tinycolor2';

export class HullRenderer {
  /**
   * Render organic bioluminescent cell membranes per cluster on Canvas 2D context.
   */
  public drawHulls(
    ctx: CanvasRenderingContext2D,
    clusters: Map<string, ClusterGroup>,
    selectedNodeId: string | null = null,
    globalOpacity: number = 0.035,
    padding: number = 18,
    minHullNodes: number = 2
  ): void {
    clusters.forEach((cluster) => {
      const nodes = cluster.nodes.filter(
        (n) => n.x !== undefined && n.y !== undefined && !n.isHidden
      );

      // A lone note is not a group. Wrapping it in a membrane produced a
      // glowing halo far larger than the node itself, so skip it by default.
      if (nodes.length < minHullNodes) return;

      const containsSelected = selectedNodeId
        ? nodes.some((n) => n.id === selectedNodeId)
        : false;

      const baseColor = tinycolor(cluster.color);
      const fillOpacity = containsSelected ? 0.08 : Math.max(globalOpacity, 0.04);
      const membraneAlpha = containsSelected ? 0.45 : 0.25;
      const glowAlpha = containsSelected ? 0.22 : 0.12;

      // Honours the `Cluster Hull Padding` setting instead of a hard-coded 24.
      const expansionPadding = padding;

      ctx.save();

      if (nodes.length === 1) {
        // Case A: 1 Node -> Single Cell Envelope
        const n = nodes[0];
        const cx = n.x!;
        const cy = n.y!;
        const radius = Math.max((n.size || 4.5) + expansionPadding, 24);

        // Radial Gradient Fill (Cytoplasm fluid)
        const radGrad = ctx.createRadialGradient(cx, cy, 2, cx, cy, radius);
        radGrad.addColorStop(0, baseColor.clone().setAlpha(fillOpacity * 0.3).toRgbString());
        radGrad.addColorStop(0.7, baseColor.clone().setAlpha(fillOpacity).toRgbString());
        radGrad.addColorStop(1, baseColor.clone().setAlpha(fillOpacity * 1.5).toRgbString());

        ctx.beginPath();
        ctx.arc(cx, cy, radius, 0, 2 * Math.PI, false);
        ctx.fillStyle = radGrad;
        ctx.fill();

        // Pass 1: Membrane Outer Bioluminescent Glow
        ctx.lineWidth = 4;
        ctx.strokeStyle = baseColor.clone().setAlpha(glowAlpha).toRgbString();
        ctx.stroke();

        // Pass 2: Sharp Inner Cell Wall Border
        ctx.lineWidth = 1.2;
        ctx.strokeStyle = baseColor.clone().setAlpha(membraneAlpha).toRgbString();
        ctx.stroke();

      } else if (nodes.length === 2) {
        // Case B: 2 Nodes -> Capsule Cell Membrane
        const [n1, n2] = nodes;
        const dx = n2.x! - n1.x!;
        const dy = n2.y! - n1.y!;
        const angle = Math.atan2(dy, dx);
        const radius = Math.max(Math.max(n1.size || 4.5, n2.size || 4.5) + expansionPadding * 0.67, 22);

        const midX = (n1.x! + n2.x!) / 2;
        const midY = (n1.y! + n2.y!) / 2;
        const dist = Math.sqrt(dx * dx + dy * dy) / 2 + radius;

        const radGrad = ctx.createRadialGradient(midX, midY, 4, midX, midY, dist);
        radGrad.addColorStop(0, baseColor.clone().setAlpha(fillOpacity * 0.2).toRgbString());
        radGrad.addColorStop(0.8, baseColor.clone().setAlpha(fillOpacity * 1.2).toRgbString());
        radGrad.addColorStop(1, baseColor.clone().setAlpha(fillOpacity * 1.6).toRgbString());

        ctx.beginPath();
        ctx.arc(n1.x!, n1.y!, radius, angle + Math.PI / 2, angle - Math.PI / 2);
        ctx.arc(n2.x!, n2.y!, radius, angle - Math.PI / 2, angle + Math.PI / 2);
        ctx.closePath();

        ctx.fillStyle = radGrad;
        ctx.fill();

        // Outer Glow + Inner Border
        ctx.lineWidth = 4.5;
        ctx.strokeStyle = baseColor.clone().setAlpha(glowAlpha).toRgbString();
        ctx.stroke();

        ctx.lineWidth = 1.3;
        ctx.strokeStyle = baseColor.clone().setAlpha(membraneAlpha).toRgbString();
        ctx.stroke();

      } else {
        // Case C: 3+ Nodes -> Multi-cellular Membrane Envelope
        const points: [number, number][] = nodes.map((n) => [n.x!, n.y!]);
        const hull = polygonHull(points);

        if (hull && hull.length >= 3) {
          const centroid = this.getCentroid(hull);

          const expandedPoints = hull.map(([x, y]) => {
            const dx = x - centroid[0];
            const dy = y - centroid[1];
            const dist = Math.sqrt(dx * dx + dy * dy) || 1;
            return [
              x + (dx / dist) * expansionPadding,
              y + (dy / dist) * expansionPadding,
            ] as [number, number];
          });

          // Calculate max radius for gradient
          let maxDist = 10;
          expandedPoints.forEach(([x, y]) => {
            const d = Math.hypot(x - centroid[0], y - centroid[1]);
            if (d > maxDist) maxDist = d;
          });

          const radGrad = ctx.createRadialGradient(
            centroid[0], centroid[1], 4,
            centroid[0], centroid[1], maxDist
          );
          radGrad.addColorStop(0, baseColor.clone().setAlpha(fillOpacity * 0.25).toRgbString());
          radGrad.addColorStop(0.75, baseColor.clone().setAlpha(fillOpacity * 1.1).toRgbString());
          radGrad.addColorStop(1, baseColor.clone().setAlpha(fillOpacity * 1.8).toRgbString());

          const len = expandedPoints.length;
          const last = expandedPoints[len - 1];
          const first = expandedPoints[0];

          ctx.beginPath();
          ctx.moveTo((last[0] + first[0]) / 2, (last[1] + first[1]) / 2);

          for (let i = 0; i < len; i++) {
            const p1 = expandedPoints[i];
            const p2 = expandedPoints[(i + 1) % len];
            const midX = (p1[0] + p2[0]) / 2;
            const midY = (p1[1] + p2[1]) / 2;
            ctx.quadraticCurveTo(p1[0], p1[1], midX, midY);
          }

          ctx.closePath();
          ctx.fillStyle = radGrad;
          ctx.fill();

          // Pass 1: Outer Soft Bioluminescent Glow
          ctx.lineWidth = 5;
          ctx.strokeStyle = baseColor.clone().setAlpha(glowAlpha).toRgbString();
          ctx.stroke();

          // Pass 2: Inner Membrane Border Line
          ctx.lineWidth = 1.3;
          ctx.strokeStyle = baseColor.clone().setAlpha(membraneAlpha).toRgbString();
          ctx.stroke();
        }
      }

      ctx.restore();
    });
  }

  private getCentroid(points: [number, number][]): [number, number] {
    let cx = 0;
    let cy = 0;
    points.forEach(([x, y]) => {
      cx += x;
      cy += y;
    });
    return [cx / points.length, cy / points.length];
  }
}
