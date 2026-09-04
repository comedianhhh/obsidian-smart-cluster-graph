import { GraphNode, GraphEdge, ClusterGroup } from '../types';

export interface CommunityResult {
  nodes: GraphNode[];
  clusters: Map<string, ClusterGroup>;
}

/**
 * One level of the Louvain hierarchy. `adj` never contains self entries; the
 * weight folded into a super-node by aggregation lives in `selfLoop`.
 */
interface LevelGraph {
  ids: string[];
  adj: Map<string, Map<string, number>>;
  selfLoop: Map<string, number>;
}

const MAX_LOUVAIN_PASSES = 10;
const MAX_LOUVAIN_LEVELS = 5;
const MAX_MERGE_SWEEPS = 50;

export class CommunityDetector {
  /**
   * Seed community key for a note.
   *
   * Uses the FULL directory path rather than just the leaf folder name:
   * `system-design/notes` and `archive/notes` are unrelated topics and must not
   * collapse into a single community just because both end in `notes`.
   */
  private getFolderKey(path: string, isFocus: boolean): string {
    const parts = path.split('/');
    if (parts.length <= 1) {
      return isFocus ? 'Focus Topic' : 'Root Notes';
    }
    return parts.slice(0, parts.length - 1).join('/');
  }

  /**
   * Human readable cluster labels. Prefers the leaf folder name and only falls
   * back to a longer path fragment when two clusters would share a label.
   */
  private buildDisplayNames(keys: string[]): Map<string, string> {
    const leafCounts = new Map<string, number>();
    keys.forEach((key) => {
      const leaf = key.split('/').pop() || key;
      leafCounts.set(leaf, (leafCounts.get(leaf) || 0) + 1);
    });

    const names = new Map<string, string>();
    keys.forEach((key) => {
      const segments = key.split('/');
      const leaf = segments[segments.length - 1] || key;
      const ambiguous = (leafCounts.get(leaf) || 0) > 1;
      names.set(key, ambiguous ? segments.slice(-2).join('/') : leaf);
    });
    return names;
  }

  /** FNV-1a, so a cluster key always maps to the same palette slot. */
  private hashKey(key: string): number {
    let h = 2166136261;
    for (let i = 0; i < key.length; i++) {
      h ^= key.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }

  /**
   * Colour by hash of the cluster key rather than by size rank, so adding one
   * note no longer reshuffles the palette across the whole graph. Collisions
   * probe forward in a size-independent order while free slots remain.
   */
  private assignClusterColors(keys: string[], palette: string[]): Map<string, string> {
    const assigned = new Map<string, string>();
    if (palette.length === 0) return assigned;

    const used = new Set<number>();
    const ordered = [...keys].sort();

    ordered.forEach((key) => {
      const start = this.hashKey(key) % palette.length;
      let slot = start;
      for (let probe = 0; probe < palette.length; probe++) {
        const candidate = (start + probe) % palette.length;
        if (!used.has(candidate)) {
          slot = candidate;
          break;
        }
      }
      used.add(slot);
      assigned.set(key, palette[slot]);
    });

    return assigned;
  }

  private buildLevelGraph(nodes: GraphNode[], edges: GraphEdge[]): LevelGraph {
    const adj = new Map<string, Map<string, number>>();
    const selfLoop = new Map<string, number>();

    nodes.forEach((n) => {
      adj.set(n.id, new Map());
      selfLoop.set(n.id, 0);
    });

    edges.forEach((e) => {
      const s = typeof e.source === 'object' ? e.source.id : e.source;
      const t = typeof e.target === 'object' ? e.target.id : e.target;
      if (!adj.has(s) || !adj.has(t) || s === t) return;

      const weight = e.weight || (e.type === 'semantic' ? 0.8 : 0.5);

      const mapS = adj.get(s)!;
      mapS.set(t, (mapS.get(t) || 0) + weight);

      const mapT = adj.get(t)!;
      mapT.set(s, (mapT.get(s) || 0) + weight);
    });

    return { ids: nodes.map((n) => n.id), adj, selfLoop };
  }

  /** Total degree of a node, counting its self-loop twice as convention requires. */
  private degreeOf(graph: LevelGraph, id: string): number {
    let sum = 2 * (graph.selfLoop.get(id) || 0);
    graph.adj.get(id)?.forEach((w) => (sum += w));
    return sum;
  }

  private totalWeightOf(graph: LevelGraph): number {
    let sum = 0;
    graph.ids.forEach((id) => (sum += this.degreeOf(graph, id)));
    return sum / 2;
  }

  /**
   * Modularity gain of moving a detached node into a community:
   *
   *   dQ = k_i,in / m - (sigmaTot * k_i) / (2 * m^2)
   *
   * where `m` is the total edge weight.
   */
  private modularityGain(kiIn: number, sigmaTot: number, ki: number, m: number): number {
    return kiIn / m - (sigmaTot * ki) / (2 * m * m);
  }

  /**
   * Louvain phase 1: move nodes between communities while modularity improves.
   * Returns true when at least one node changed community.
   */
  private localMove(
    graph: LevelGraph,
    community: Map<string, string>,
    m: number,
    frozen: Set<string>
  ): boolean {
    const degree = new Map<string, number>();
    graph.ids.forEach((id) => degree.set(id, this.degreeOf(graph, id)));

    const sigmaTot = new Map<string, number>();
    community.forEach((comm, id) => {
      sigmaTot.set(comm, (sigmaTot.get(comm) || 0) + (degree.get(id) || 0));
    });

    // Modularity gains shrink as 1/m, so an absolute cutoff would freeze large
    // vaults and churn small ones. Scale the tolerance with the graph.
    const epsilon = 1e-9 / Math.max(m, 1);
    let changedOverall = false;

    for (let pass = 0; pass < MAX_LOUVAIN_PASSES; pass++) {
      let moved = false;

      graph.ids.forEach((id) => {
        if (frozen.has(id)) return;

        const currentComm = community.get(id);
        if (currentComm === undefined) return;

        const ki = degree.get(id) || 0;

        const neighbourComms = new Map<string, number>();
        graph.adj.get(id)?.forEach((weight, neighbourId) => {
          const targetComm = community.get(neighbourId);
          if (targetComm === undefined) return;
          neighbourComms.set(targetComm, (neighbourComms.get(targetComm) || 0) + weight);
        });

        // Detach first, otherwise the degree of this node inflates sigmaTot of
        // the community it is being compared against.
        sigmaTot.set(currentComm, (sigmaTot.get(currentComm) || 0) - ki);

        // Baseline is the gain of STAYING PUT, not a hard-coded zero.
        let bestComm = currentComm;
        let bestGain = this.modularityGain(
          neighbourComms.get(currentComm) || 0,
          sigmaTot.get(currentComm) || 0,
          ki,
          m
        );

        neighbourComms.forEach((kiIn, candidateComm) => {
          if (candidateComm === currentComm) return;
          const gain = this.modularityGain(kiIn, sigmaTot.get(candidateComm) || 0, ki, m);
          if (gain > bestGain + epsilon) {
            bestGain = gain;
            bestComm = candidateComm;
          }
        });

        sigmaTot.set(bestComm, (sigmaTot.get(bestComm) || 0) + ki);

        if (bestComm !== currentComm) {
          community.set(id, bestComm);
          moved = true;
          changedOverall = true;
        }
      });

      if (!moved) break;
    }

    return changedOverall;
  }

  /**
   * Louvain phase 2: collapse each community into a single super-node so the
   * next level can merge whole communities instead of individual notes.
   */
  private aggregate(graph: LevelGraph, community: Map<string, string>): LevelGraph {
    const ids: string[] = [];
    const adj = new Map<string, Map<string, number>>();
    const selfLoop = new Map<string, number>();

    community.forEach((comm) => {
      if (!adj.has(comm)) {
        ids.push(comm);
        adj.set(comm, new Map());
        selfLoop.set(comm, 0);
      }
    });

    // Weight already internal to a community carries over unchanged.
    graph.selfLoop.forEach((w, id) => {
      const comm = community.get(id);
      if (comm === undefined) return;
      selfLoop.set(comm, (selfLoop.get(comm) || 0) + w);
    });

    graph.adj.forEach((neighbours, id) => {
      const sourceComm = community.get(id);
      if (sourceComm === undefined) return;

      neighbours.forEach((weight, neighbourId) => {
        const targetComm = community.get(neighbourId);
        if (targetComm === undefined) return;

        if (targetComm === sourceComm) {
          // adj holds both directions, so each internal edge is seen twice.
          selfLoop.set(sourceComm, (selfLoop.get(sourceComm) || 0) + weight / 2);
        } else {
          const row = adj.get(sourceComm)!;
          row.set(targetComm, (row.get(targetComm) || 0) + weight);
        }
      });
    });

    return { ids, adj, selfLoop };
  }

  /**
   * Full multi-level Louvain. Level 0 is seeded from folder paths and keeps the
   * focus note pinned to its own folder; higher levels start from singletons
   * and may merge whole folders together.
   */
  private runLouvain(
    nodes: GraphNode[],
    edges: GraphEdge[],
    frozenIds: Set<string>
  ): { community: Map<string, string>; totalWeight: number } {
    let graph = this.buildLevelGraph(nodes, edges);
    const totalWeight = this.totalWeightOf(graph);

    const seed = new Map<string, string>();
    nodes.forEach((n) => seed.set(n.id, this.getFolderKey(n.path, n.isFocus)));

    if (totalWeight <= 0) {
      return { community: seed, totalWeight };
    }

    // Maps an original node id to its community at the deepest level resolved.
    let resolved = seed;
    let levelCommunity = seed;
    let frozen = frozenIds;

    for (let level = 0; level < MAX_LOUVAIN_LEVELS; level++) {
      const m = this.totalWeightOf(graph);
      if (m <= 0) break;

      const changed = this.localMove(graph, levelCommunity, m, frozen);

      if (level > 0) {
        // Fold this level's decisions back onto the original nodes.
        const projected = new Map<string, string>();
        resolved.forEach((comm, nodeId) => {
          projected.set(nodeId, levelCommunity.get(comm) ?? comm);
        });
        resolved = projected;
      } else {
        resolved = new Map(levelCommunity);
      }

      if (!changed) break;

      graph = this.aggregate(graph, levelCommunity);
      if (graph.ids.length <= 1) break;

      // Higher levels start from singleton super-nodes and freeze nothing.
      levelCommunity = new Map(graph.ids.map((id) => [id, id]));
      frozen = new Set();
    }

    return { community: resolved, totalWeight };
  }

  private groupMembers(community: Map<string, string>): Map<string, Set<string>> {
    const members = new Map<string, Set<string>>();
    community.forEach((comm, id) => {
      let set = members.get(comm);
      if (!set) {
        set = new Set();
        members.set(comm, set);
      }
      set.add(id);
    });
    return members;
  }

  /** Community this group has the most external edge weight towards. */
  private strongestNeighbourCommunity(
    comm: string,
    memberIds: Set<string>,
    adj: Map<string, Map<string, number>>,
    community: Map<string, string>,
    restrictTo: Set<string> | null = null
  ): string | null {
    const outward = new Map<string, number>();

    memberIds.forEach((nodeId) => {
      adj.get(nodeId)?.forEach((weight, neighbourId) => {
        const neighbourComm = community.get(neighbourId);
        if (neighbourComm === undefined || neighbourComm === comm) return;
        if (restrictTo && !restrictTo.has(neighbourComm)) return;
        outward.set(neighbourComm, (outward.get(neighbourComm) || 0) + weight);
      });
    });

    let target: string | null = null;
    let bestWeight = 0;
    outward.forEach((weight, candidate) => {
      if (weight > bestWeight) {
        bestWeight = weight;
        target = candidate;
      }
    });

    return target;
  }

  /**
   * Fold communities below `minimumClusterSize` into the neighbouring community
   * they are most strongly connected to.
   *
   * Communities with no external edges are deliberately left alone: bucketing
   * unrelated orphans together would just recreate a meaningless blob.
   */
  private enforceMinimumClusterSize(
    community: Map<string, string>,
    adj: Map<string, Map<string, number>>,
    minimumClusterSize: number
  ): void {
    if (minimumClusterSize <= 1) return;

    const members = this.groupMembers(community);

    for (let sweep = 0; sweep < MAX_MERGE_SWEEPS; sweep++) {
      const undersized = Array.from(members.entries())
        .filter(([, ids]) => ids.size > 0 && ids.size < minimumClusterSize)
        .sort((a, b) => a[1].size - b[1].size);

      if (undersized.length === 0) return;

      let mergedAny = false;

      for (const [comm, ids] of undersized) {
        // An earlier merge in this same sweep may already have resolved it.
        if (ids.size === 0 || ids.size >= minimumClusterSize) continue;

        const target = this.strongestNeighbourCommunity(comm, ids, adj, community);
        if (target === null) continue;

        const targetSet = members.get(target);
        if (!targetSet) continue; // target was merged away; retry next sweep

        ids.forEach((nodeId) => {
          community.set(nodeId, target);
          targetSet.add(nodeId);
        });
        members.delete(comm);
        mergedAny = true;
      }

      if (!mergedAny) return;
    }
  }

  /**
   * Cap the number of clusters. The focus cluster and the largest communities
   * are kept; every other community is folded into the kept community it is
   * most strongly connected to.
   *
   * A community with no edge into any kept cluster survives the cap rather than
   * being dumped into an unrelated one, so the final count can still exceed the
   * limit when the graph really is that fragmented.
   */
  private enforceMaximumClusterCount(
    community: Map<string, string>,
    adj: Map<string, Map<string, number>>,
    focusIds: Set<string>,
    maximumClusterCount: number
  ): void {
    if (maximumClusterCount <= 0) return;

    const members = this.groupMembers(community);
    if (members.size <= maximumClusterCount) return;

    const ranked = Array.from(members.entries()).sort((a, b) => {
      const focusA = Array.from(a[1]).some((id) => focusIds.has(id));
      const focusB = Array.from(b[1]).some((id) => focusIds.has(id));
      if (focusA !== focusB) return focusA ? -1 : 1;
      if (b[1].size !== a[1].size) return b[1].size - a[1].size;
      return a[0] < b[0] ? -1 : 1;
    });

    const kept = new Set(ranked.slice(0, maximumClusterCount).map(([key]) => key));

    for (const [comm, ids] of ranked.slice(maximumClusterCount)) {
      const target = this.strongestNeighbourCommunity(comm, ids, adj, community, kept);
      if (target === null) continue;

      const targetSet = members.get(target);
      if (!targetSet) continue;

      ids.forEach((nodeId) => {
        community.set(nodeId, target);
        targetSet.add(nodeId);
      });
      members.delete(comm);
    }
  }

  /**
   * Folder-seeded multi-level Louvain community detection.
   * Every candidate node stays visible; none are dropped as orphans.
   */
  public detectCommunities(
    nodes: GraphNode[],
    edges: GraphEdge[],
    colorPalette: string[],
    minimumClusterSize: number = 1,
    maximumClusterCount: number = 0
  ): CommunityResult {
    if (nodes.length === 0) {
      return { nodes: [], clusters: new Map() };
    }

    const focusIds = new Set(nodes.filter((n) => n.isFocus).map((n) => n.id));
    const { community, totalWeight } = this.runLouvain(nodes, edges, focusIds);

    // Post-passes need the plain single-level adjacency of the original nodes.
    const flatAdj = this.buildLevelGraph(nodes, edges).adj;

    if (totalWeight > 0) {
      this.enforceMinimumClusterSize(community, flatAdj, minimumClusterSize);
      this.enforceMaximumClusterCount(community, flatAdj, focusIds, maximumClusterCount);
    }

    // Group nodes by resolved communities
    const communityNodesMap = new Map<string, GraphNode[]>();
    nodes.forEach((node) => {
      const commKey = community.get(node.id) || 'Uncategorized';
      if (!communityNodesMap.has(commKey)) {
        communityNodesMap.set(commKey, []);
      }
      communityNodesMap.get(commKey)!.push(node);
    });

    const commKeys = Array.from(communityNodesMap.keys());
    const displayNames = this.buildDisplayNames(commKeys);
    const colors = this.assignClusterColors(commKeys, colorPalette);

    // Sort communities by size (largest first, with focus community prioritized)
    const sortedCommunities = Array.from(communityNodesMap.entries()).sort(([, n1], [, n2]) => {
      const hasFocus1 = n1.some((n) => n.isFocus);
      const hasFocus2 = n2.some((n) => n.isFocus);
      if (hasFocus1 !== hasFocus2) return hasFocus1 ? -1 : 1;
      return n2.length - n1.length;
    });

    const clusters = new Map<string, ClusterGroup>();

    sortedCommunities.forEach(([commKey, cNodes]) => {
      const color = colors.get(commKey) || colorPalette[0] || '#55B476';

      const memberIds = new Set(cNodes.map((n) => n.id));

      // Internal edges
      const internalEdges = edges.filter((e) => {
        const s = typeof e.source === 'object' ? e.source.id : e.source;
        const t = typeof e.target === 'object' ? e.target.id : e.target;
        return memberIds.has(s) && memberIds.has(t);
      });

      // Representative node selection
      let representativeNode = cNodes[0];
      let maxScore = -1;

      cNodes.forEach((node) => {
        const degree = internalEdges.filter(
          (e) => (typeof e.source === 'object' ? e.source.id : e.source) === node.id ||
                 (typeof e.target === 'object' ? e.target.id : e.target) === node.id
        ).length;

        const score = degree * 0.6 + (node.similarity || 0) * 0.4 + (node.isFocus ? 1.0 : 0);
        if (score > maxScore) {
          maxScore = score;
          representativeNode = node;
        }
      });

      cNodes.forEach((node) => {
        node.clusterId = commKey;
        node.cluster = commKey;
        node.clusterColor = color;
        node.color = color;
        node.isRepresentative = node.id === representativeNode.id && !node.isFocus;
        node.type = node.isFocus || node.isRepresentative ? 'cluster-center' : 'note';

        if (node.isFocus || node.isRepresentative) {
          node.size = 8.0;
        } else {
          node.size = 4.5;
        }

        // CRITICAL: Ensure node is NEVER marked as orphan so smartGraphView keeps it visible!
        node.isOrphan = false;
        node.opacity = 1.0;
      });

      clusters.set(commKey, {
        id: commKey,
        name: displayNames.get(commKey) || commKey,
        color,
        nodes: cNodes,
        representativeId: representativeNode ? representativeNode.id : undefined,
      });
    });

    return { nodes, clusters };
  }
}
