import { GraphNode, GraphEdge, ClusterGroup } from '../types';

export interface CommunityResult {
  nodes: GraphNode[];
  clusters: Map<string, ClusterGroup>;
}

export class CommunityDetector {
  /**
   * Universal dynamic folder topic key (Zero hardcoding).
   * Extracts the most specific parent directory for any note path.
   */
  private getDynamicFolderTopic(path: string, isFocus: boolean): string {
    const parts = path.split('/');
    if (parts.length <= 1) {
      return isFocus ? 'Focus Topic' : 'Root Notes';
    }

    const dirParts = parts.slice(0, parts.length - 1);
    if (dirParts.length === 1) {
      return dirParts[0];
    }

    // For paths with 2+ directories, take the directory closest to the note file
    return dirParts[dirParts.length - 1];
  }

  /**
   * Universal Louvain Modularity Community Detection.
   * Ensures ALL candidate nodes stay visible without being mistakenly dropped as orphans!
   */
  public detectCommunities(
    nodes: GraphNode[],
    edges: GraphEdge[],
    colorPalette: string[],
    minimumClusterSize: number = 1
  ): CommunityResult {
    if (nodes.length === 0) {
      return { nodes: [], clusters: new Map() };
    }

    // Build adjacency map with edge weights
    const adj = new Map<string, Map<string, number>>();
    let totalWeight = 0;

    nodes.forEach((n) => adj.set(n.id, new Map()));

    edges.forEach((e) => {
      const s = typeof e.source === 'object' ? e.source.id : e.source;
      const t = typeof e.target === 'object' ? e.target.id : e.target;
      if (!adj.has(s) || !adj.has(t) || s === t) return;

      const weight = e.weight || (e.type === 'semantic' ? 0.8 : 0.5);

      const mapS = adj.get(s)!;
      mapS.set(t, (mapS.get(t) || 0) + weight);

      const mapT = adj.get(t)!;
      mapT.set(s, (mapT.get(s) || 0) + weight);

      totalWeight += weight;
    });

    // Initial communities based on universal dynamic folder path
    const nodeCommunity = new Map<string, string>();
    nodes.forEach((n) => {
      nodeCommunity.set(n.id, this.getDynamicFolderTopic(n.path, n.isFocus));
    });

    // Run Louvain Modularity Optimization if graph edges exist
    if (totalWeight > 0) {
      const m2 = 2 * totalWeight;

      const k = new Map<string, number>();
      nodes.forEach((n) => {
        let sum = 0;
        adj.get(n.id)?.forEach((w) => (sum += w));
        k.set(n.id, sum);
      });

      const sigmaTot = new Map<string, number>();
      nodeCommunity.forEach((comm, nodeId) => {
        const degree = k.get(nodeId) || 0;
        sigmaTot.set(comm, (sigmaTot.get(comm) || 0) + degree);
      });

      const maxPasses = 10;
      for (let pass = 0; pass < maxPasses; pass++) {
        let moved = false;

        nodes.forEach((node) => {
          if (node.isFocus) return;

          const nodeId = node.id;
          const currentComm = nodeCommunity.get(nodeId)!;
          const ki = k.get(nodeId) || 0;

          const neighborComms = new Map<string, number>();
          adj.get(nodeId)?.forEach((weight, neighborId) => {
            const targetComm = nodeCommunity.get(neighborId)!;
            neighborComms.set(targetComm, (neighborComms.get(targetComm) || 0) + weight);
          });

          let bestComm = currentComm;
          let bestDeltaQ = 0;

          neighborComms.forEach((kiIn, candidateComm) => {
            if (candidateComm === currentComm) return;

            const st = sigmaTot.get(candidateComm) || 0;
            const deltaQ = kiIn / m2 - (st * ki) / (m2 * m2);

            if (deltaQ > bestDeltaQ) {
              bestDeltaQ = deltaQ;
              bestComm = candidateComm;
            }
          });

          if (bestComm !== currentComm && bestDeltaQ > 0.001) {
            sigmaTot.set(currentComm, (sigmaTot.get(currentComm) || 0) - ki);
            nodeCommunity.set(nodeId, bestComm);
            sigmaTot.set(bestComm, (sigmaTot.get(bestComm) || 0) + ki);

            moved = true;
          }
        });

        if (!moved) break;
      }
    }

    // Group nodes by resolved communities
    const communityNodesMap = new Map<string, GraphNode[]>();
    nodes.forEach((node) => {
      const commKey = nodeCommunity.get(node.id) || 'Uncategorized';
      if (!communityNodesMap.has(commKey)) {
        communityNodesMap.set(commKey, []);
      }
      communityNodesMap.get(commKey)!.push(node);
    });

    // Sort communities by size (largest first, with focus community prioritized)
    const sortedCommunities = Array.from(communityNodesMap.entries()).sort(([c1, n1], [c2, n2]) => {
      const hasFocus1 = n1.some((n) => n.isFocus);
      const hasFocus2 = n2.some((n) => n.isFocus);
      if (hasFocus1 !== hasFocus2) return hasFocus1 ? -1 : 1;
      return n2.length - n1.length;
    });

    const clusters = new Map<string, ClusterGroup>();

    sortedCommunities.forEach(([commKey, cNodes], folderIndex) => {
      const color = colorPalette[folderIndex % colorPalette.length];

      // Internal edges
      const internalEdges = edges.filter((e) => {
        const s = typeof e.source === 'object' ? e.source.id : e.source;
        const t = typeof e.target === 'object' ? e.target.id : e.target;
        return cNodes.some((n) => n.id === s) && cNodes.some((n) => n.id === t);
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
        name: commKey,
        color,
        nodes: cNodes,
        representativeId: representativeNode ? representativeNode.id : undefined,
      });
    });

    return { nodes, clusters };
  }
}


