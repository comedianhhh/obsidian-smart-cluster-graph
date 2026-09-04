import { App, TFile } from 'obsidian';
import { SmartConnectionsBridge, SemanticNeighbor } from '../bridge/smartConnectionsBridge';
import { GraphNode, GraphEdge, SmartGraphSettings, DensityPreset } from '../types';


const MAX_BACKFILL_HOPS = 3;

export class GraphDataEngine {
  private app: App;
  private bridge: SmartConnectionsBridge;

  constructor(app: App, bridge: SmartConnectionsBridge) {
    this.app = app;
    this.bridge = bridge;
  }

  /**
   * Resolve density preset into concrete limits.
   */
  private getDensityLimits(preset: DensityPreset): { maxNodes: number; maxEdgesPerNode: number } {
    switch (preset) {
      case 'compact':
        return { maxNodes: 20, maxEdgesPerNode: 2 };
      case 'expanded':
        return { maxNodes: 100, maxEdgesPerNode: 6 };
      case 'balanced':
      default:
        return { maxNodes: 50, maxEdgesPerNode: 4 };
    }
  }

  /**
   * Grow the candidate set outward from the notes already selected, one hop at a
   * time, until `nodeLimit` is reached or nothing new is reachable.
   *
   * A note is reachable when it links to, is linked from, or shares a tag with a
   * note already in the set. Later hops score lower so the focus neighbourhood
   * still dominates the layout.
   */
  private expandNeighbourhood(
    candidateMap: Map<string, SemanticNeighbor>,
    allVaultFiles: TFile[],
    resolvedLinks: Record<string, Record<string, number>>,
    fileTagsMap: Map<string, Set<string>>,
    nodeLimit: number
  ): void {
    const basenames = new Map<string, string>();
    allVaultFiles.forEach((f) => basenames.set(f.path, f.basename));

    const titleOf = (path: string): string =>
      basenames.get(path) || path.split('/').pop()?.replace('.md', '') || path;

    let frontier = Array.from(candidateMap.keys());

    for (let hop = 1; hop <= MAX_BACKFILL_HOPS; hop++) {
      if (candidateMap.size >= nodeLimit) return;

      const frontierSet = new Set(frontier);
      const frontierTags = new Set<string>();
      frontierSet.forEach((path) => {
        fileTagsMap.get(path)?.forEach((tag) => frontierTags.add(tag));
      });

      // Outgoing links from the frontier.
      const reached = new Set<string>();
      frontierSet.forEach((path) => {
        const outgoing = resolvedLinks[path];
        if (!outgoing) return;
        Object.keys(outgoing).forEach((target) => reached.add(target));
      });

      // Incoming links plus shared tags, scanned once over the vault.
      allVaultFiles.forEach((file) => {
        if (reached.has(file.path) || candidateMap.has(file.path)) return;

        const outgoing = resolvedLinks[file.path];
        if (outgoing && Object.keys(outgoing).some((target) => frontierSet.has(target))) {
          reached.add(file.path);
          return;
        }

        const tags = fileTagsMap.get(file.path);
        if (tags && tags.size > 0) {
          for (const tag of tags) {
            if (frontierTags.has(tag)) {
              reached.add(file.path);
              return;
            }
          }
        }
      });

      const added: string[] = [];
      for (const path of reached) {
        if (candidateMap.size >= nodeLimit) break;
        if (candidateMap.has(path)) continue;
        if (!path.endsWith('.md')) continue;

        candidateMap.set(path, {
          path,
          score: Math.max(0.05, 0.35 / hop),
          title: titleOf(path),
        });
        added.push(path);
      }

      if (added.length === 0) return;
      frontier = added;
    }
  }

  /**
   * Build complete multi-cluster candidate graph around focus note file and vault notes.
   */
  public async buildGraphData(
    centerFile: TFile | null,
    settings: SmartGraphSettings
  ): Promise<{ nodes: GraphNode[]; edges: GraphEdge[] }> {
    const nodes: GraphNode[] = [];
    const edges: GraphEdge[] = [];
    const candidateMap = new Map<string, SemanticNeighbor>();

    const focusPath = centerFile ? centerFile.path : '';
    const densityLimits = this.getDensityLimits(settings.densityPreset || 'balanced');
    const nodeLimit = Math.min(settings.visibleNodeLimit, densityLimits.maxNodes);

    // 1. Add Central Focus Note if available
    if (centerFile) {
      candidateMap.set(focusPath, {
        path: focusPath,
        score: 1.0,
        title: centerFile.basename,
      });
    }

    // 2. Fetch Semantic Neighbors via Smart Connections
    if (centerFile && this.bridge.isSmartConnectionsAvailable() && settings.graphMode !== 'links') {
      const candidates = await this.bridge.getSimilarSources(
        focusPath,
        settings.candidateLimit
      );
      candidates.forEach((cand) => {
        if (cand.score >= settings.focusSimilarityThreshold && !candidateMap.has(cand.path)) {
          candidateMap.set(cand.path, cand);
        }
      });
    }

    const allVaultFiles = this.app.vault.getMarkdownFiles();

    // Map file paths to tags for shared-tag edge detection and backfill
    const fileTagsMap = new Map<string, Set<string>>();
    allVaultFiles.forEach((file) => {
      const cache = this.app.metadataCache.getFileCache(file);
      const tagSet = new Set<string>();
      if (cache?.tags) {
        cache.tags.forEach((t) => tagSet.add(t.tag.toLowerCase()));
      }
      if (cache?.frontmatter?.tags) {
        const fmTags = Array.isArray(cache.frontmatter.tags)
          ? cache.frontmatter.tags
          : [cache.frontmatter.tags];
        fmTags.forEach((t: string) => tagSet.add(String(t).toLowerCase()));
      }
      fileTagsMap.set(file.path, tagSet);
    });

    // Read Obsidian's resolvedLinks graph
    const resolvedLinks = this.app.metadataCache.resolvedLinks || {};

    // 3. Backfill by expanding outward from what is already in the graph rather
    //    than taking whatever the vault listing happens to return first. A note
    //    joins only if it links to, is linked from, or shares a tag with a note
    //    already selected -- so every node on screen has a reason to be there.
    if (candidateMap.size > 0) {
      this.expandNeighbourhood(candidateMap, allVaultFiles, resolvedLinks, fileTagsMap, nodeLimit);
    } else {
      // No focus note and no semantic neighbours: fall back to vault order so
      // the view is not simply blank on a cold start.
      for (const file of allVaultFiles) {
        if (candidateMap.size >= nodeLimit) break;
        candidateMap.set(file.path, { path: file.path, score: 0.1, title: file.basename });
      }
    }

    // Attach cached Smart Connections embeddings so pairwise similarity has
    // something to work with. Without this every candidate created here lacks a
    // vector and pairwiseSimilarity can only ever return 0.
    if (this.bridge.isSmartConnectionsAvailable()) {
      const vectors = this.bridge.getVectors(Array.from(candidateMap.keys()));
      vectors.forEach((vec, path) => {
        const candidate = candidateMap.get(path);
        if (candidate && !candidate.vec) candidate.vec = vec;
      });
    }

    // Convert candidateMap into GraphNodes
    const candidateList = Array.from(candidateMap.values());
    candidateList.forEach((cand) => {
      const isFocus = cand.path === focusPath;
      const node: GraphNode = {
        id: cand.path,
        title: cand.title || cand.path.split('/').pop()?.replace('.md', '') || cand.path,
        path: cand.path,
        clusterId: 'cluster-0',
        cluster: 'cluster-0',
        clusterColor: '#59a978',
        size: isFocus ? 7 : 4,
        color: '#59a978',
        type: isFocus ? 'cluster-center' : 'note',
        depth: isFocus ? 0 : 1,
        similarity: cand.score,
        isFocus,
        isRepresentative: false,
      };
      nodes.push(node);
    });

    // 4. Compute Edges based on GraphMode & limits
    const edgeKeySet = new Set<string>();
    const nodeEdgeCounts = new Map<string, number>();
    const semanticEdgeCounts = new Map<string, number>();
    const mode = settings.graphMode || 'neighborhood';
    const maxSemanticEdges = Math.max(0, settings.maxSemanticEdgesPerNode);
    const semanticAvailable = this.bridge.isSmartConnectionsAvailable();

    for (let i = 0; i < candidateList.length; i++) {
      for (let j = i + 1; j < candidateList.length; j++) {
        const candA = candidateList[i];
        const candB = candidateList[j];

        const countA = nodeEdgeCounts.get(candA.path) || 0;
        const countB = nodeEdgeCounts.get(candB.path) || 0;

        if (countA >= densityLimits.maxEdgesPerNode && countB >= densityLimits.maxEdgesPerNode) {
          continue;
        }

        const key = candA.path < candB.path ? `${candA.path}|${candB.path}` : `${candB.path}|${candA.path}`;
        if (edgeKeySet.has(key)) continue;

        let isWikiLink = false;
        let isSharedTag = false;
        let semanticScore = 0;

        // Check WikiLinks / Backlinks
        if (mode === 'neighborhood' || mode === 'links') {
          if (
            (resolvedLinks[candA.path] && resolvedLinks[candA.path][candB.path]) ||
            (resolvedLinks[candB.path] && resolvedLinks[candB.path][candA.path])
          ) {
            isWikiLink = true;
          }
        }

        // Check Shared Tags
        if (mode === 'neighborhood') {
          const tagsA = fileTagsMap.get(candA.path);
          const tagsB = fileTagsMap.get(candB.path);
          if (tagsA && tagsB) {
            for (const tag of tagsA) {
              if (tagsB.has(tag)) {
                isSharedTag = true;
                break;
              }
            }
          }
        }

        // Check Pairwise Semantic Similarity. Only worth computing when neither
        // endpoint has already used up its semantic edge budget.
        const semA = semanticEdgeCounts.get(candA.path) || 0;
        const semB = semanticEdgeCounts.get(candB.path) || 0;
        const semanticBudgetLeft = semA < maxSemanticEdges && semB < maxSemanticEdges;

        if ((mode === 'neighborhood' || mode === 'semantic') && semanticAvailable && semanticBudgetLeft) {
          semanticScore = this.bridge.pairwiseSimilarity(candA, candB);

          // Smart Connections already ranked every candidate against the focus
          // note. Reuse that ranking when one side has no cached embedding,
          // instead of silently treating the pair as unrelated.
          if (semanticScore === 0 && (candA.path === focusPath || candB.path === focusPath)) {
            semanticScore = candA.path === focusPath ? candB.score : candA.score;
          }
        }

        let edgeType: 'wiki-link' | 'shared-tag' | 'semantic' | null = null;
        let weight = 0;

        if (isWikiLink) {
          edgeType = 'wiki-link';
          weight = 0.85;
        } else if (isSharedTag) {
          edgeType = 'shared-tag';
          weight = 0.65;
        } else if (semanticScore >= settings.clusterSimilarityThreshold) {
          edgeType = 'semantic';
          weight = semanticScore;
        } else if (candA.path === focusPath || candB.path === focusPath) {
          if (semanticScore >= settings.focusSimilarityThreshold) {
            edgeType = 'semantic';
            weight = semanticScore;
          }
        }

        if (edgeType) {
          edgeKeySet.add(key);
          nodeEdgeCounts.set(candA.path, countA + 1);
          nodeEdgeCounts.set(candB.path, countB + 1);

          if (edgeType === 'semantic') {
            semanticEdgeCounts.set(candA.path, semA + 1);
            semanticEdgeCounts.set(candB.path, semB + 1);
          }

          edges.push({
            source: candA.path,
            target: candB.path,
            type: edgeType,
            weight,
            dashed: edgeType === 'shared-tag',
            opacity: edgeType === 'wiki-link' ? 0.4 : 0.25,
          });
        }
      }
    }

    // 5. Always preserve all candidate nodes so whole graph context is maintained
    return { nodes, edges };
  }
}
