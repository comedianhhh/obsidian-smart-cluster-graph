import { App } from 'obsidian';
import { SmartConnectionsPlugin, SmartSource } from '../types';

export interface SemanticNeighbor {
  path: string;
  score: number;
  title: string;
  vec?: number[];
}

interface SmartConnectionsItem {
  path?: string;
  key?: string;
  name?: string;
  vec?: number[];
}

interface SmartConnectionsResult {
  item?: SmartConnectionsItem;
  path?: string;
  key?: string;
  name?: string;
  score?: number;
  similarity?: number;
  title?: string;
  vec?: number[];
}

interface ObsidianPluginManager {
  getPlugin(id: string): SmartConnectionsPlugin | null;
}

export class SmartConnectionsBridge {
  private app: App;

  constructor(app: App) {
    this.app = app;
  }

  public isSmartConnectionsAvailable(): boolean {
    const plugins = (this.app as unknown as { plugins?: ObsidianPluginManager }).plugins;
    if (!plugins) return false;
    return !!plugins.getPlugin('smart-connections');
  }

  public getPluginInstance(): SmartConnectionsPlugin | null {
    const plugins = (this.app as unknown as { plugins?: ObsidianPluginManager }).plugins;
    if (!plugins) return null;
    return plugins.getPlugin('smart-connections') || null;
  }

  /**
   * Fetch similar notes for a target note path up to topK candidates.
   */
  public async getSimilarSources(filePath: string, topK: number = 80): Promise<SemanticNeighbor[]> {
    const sc = this.getPluginInstance();
    if (!sc) return [];

    try {
      const env = sc.smart_env || sc.env;
      if (env && env.smart_sources) {
        const smartSources = env.smart_sources;
        const source = (
          typeof smartSources.get === 'function'
            ? smartSources.get(filePath)
            : (smartSources as Record<string, unknown>)[filePath]
        ) as SmartSource | undefined;

        if (source && typeof source.find_similar === 'function') {
          const rawResults = await source.find_similar(topK);
          if (Array.isArray(rawResults)) {
            const results = rawResults as SmartConnectionsResult[];
            return results
              .map((r: SmartConnectionsResult) => ({
                path: r.item?.path || r.path || r.key || '',
                score: r.score || r.similarity || 0,
                title: r.item?.name || r.name || (r.path ? r.path.split('/').pop()?.replace('.md', '') : '') || '',
                vec: r.item?.vec || r.vec || undefined,
              }))
              .filter((n) => n.path && n.path !== filePath);
          }
        }
      }

      if (sc.api?.get_nearest) {
        const rawResults = await sc.api.get_nearest(filePath, topK);
        if (Array.isArray(rawResults)) {
          const results = rawResults as SmartConnectionsResult[];
          return results
            .map((r: SmartConnectionsResult) => ({
              path: r.path || '',
              score: r.score || 0,
              title: r.title || (r.path ? r.path.split('/').pop()?.replace('.md', '') : '') || '',
              vec: r.vec || undefined,
            }))
            .filter((n) => n.path && n.path !== filePath);
        }
      }
    } catch (err) {
      console.warn('[SmartGraph] Error in getSimilarSources:', err);
    }

    return [];
  }


  /**
   * Pull the embedding out of a Smart Connections source.
   *
   * The shape has moved between Smart Connections versions (`source.vec` on
   * older builds, `source.data.embeddings[model].vec` on smart-entities ones),
   * so probe the known locations and treat a miss as "no vector available"
   * rather than an error.
   */
  private extractVector(source: unknown): number[] | undefined {
    if (!source || typeof source !== 'object') return undefined;
    const record = source as Record<string, unknown>;

    if (Array.isArray(record.vec) && record.vec.length > 0) {
      return record.vec as number[];
    }

    const data = record.data as Record<string, unknown> | undefined;
    if (!data) return undefined;

    if (Array.isArray(data.vec) && data.vec.length > 0) {
      return data.vec as number[];
    }

    const embeddings = data.embeddings as Record<string, unknown> | undefined;
    if (embeddings && typeof embeddings === 'object') {
      for (const key of Object.keys(embeddings)) {
        const entry = embeddings[key] as { vec?: unknown } | undefined;
        if (entry && Array.isArray(entry.vec) && entry.vec.length > 0) {
          return entry.vec as number[];
        }
      }
    }

    return undefined;
  }

  /**
   * Look up cached embeddings for the given note paths.
   *
   * Reads Smart Connections' already-computed index, so this is a synchronous
   * map lookup per path -- no embedding work is triggered here.
   */
  public getVectors(paths: string[]): Map<string, number[]> {
    const vectors = new Map<string, number[]>();

    const sc = this.getPluginInstance();
    if (!sc) return vectors;

    const env = sc.smart_env || sc.env;
    const smartSources = env?.smart_sources;
    if (!smartSources) return vectors;

    paths.forEach((path) => {
      try {
        const source =
          typeof smartSources.get === 'function'
            ? smartSources.get(path)
            : (smartSources as Record<string, unknown>)[path];

        const vec = this.extractVector(source);
        if (vec) vectors.set(path, vec);
      } catch {
        // Smart Connections internals vary between versions; a miss is fine.
      }
    });

    return vectors;
  }

  /**
   * Pairwise similarity between two candidates.
   *
   * This is pure arithmetic over cached vectors -- there is no IO here, so it is
   * synchronous. Callers compare every candidate pair, and awaiting an
   * already-resolved promise O(n^2) times only bought microtask hops.
   */
  public pairwiseSimilarity(fileA: SemanticNeighbor, fileB: SemanticNeighbor): number {
    if (fileA.vec && fileB.vec && fileA.vec.length === fileB.vec.length) {
      return this.cosineSimilarity(fileA.vec, fileB.vec);
    }

    // Heuristic fallbacks if vectors are missing
    if (fileA.path === fileB.path) return 1.0;

    return 0.0;
  }

  /** @deprecated Use the synchronous {@link pairwiseSimilarity}. */
  public async getPairwiseSimilarity(
    fileA: SemanticNeighbor,
    fileB: SemanticNeighbor
  ): Promise<number> {
    return this.pairwiseSimilarity(fileA, fileB);
  }

  private cosineSimilarity(vecA: number[], vecB: number[]): number {
    let dot = 0;
    let normA = 0;
    let normB = 0;
    for (let i = 0; i < vecA.length; i++) {
      dot += vecA[i] * vecB[i];
      normA += vecA[i] * vecA[i];
      normB += vecB[i] * vecB[i];
    }
    if (normA === 0 || normB === 0) return 0;
    return dot / (Math.sqrt(normA) * Math.sqrt(normB));
  }
}
