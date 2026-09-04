import { App } from 'obsidian';
import { SmartConnectionsBridge, SemanticNeighbor } from '../src/bridge/smartConnectionsBridge';
import { check, section } from './harness';

/** Fake Obsidian app exposing a Smart Connections plugin with the given sources. */
function appWithSources(sources: Record<string, unknown> | null): App {
  return {
    plugins: {
      getPlugin: (id: string) =>
        id === 'smart-connections' && sources
          ? { smart_env: { smart_sources: { get: (key: string) => sources[key] } } }
          : null,
    },
  } as unknown as App;
}

function neighbor(path: string, vec?: number[], score = 0.5): SemanticNeighbor {
  return { path, score, title: path, vec };
}

section('embedding lookup tolerates every Smart Connections layout');
{
  const bridge = new SmartConnectionsBridge(
    appWithSources({
      // Older Smart Connections builds.
      'flat.md': { vec: [1, 0, 0] },
      // smart-entities style.
      'nested.md': { data: { embeddings: { 'text-embedding-3-small': { vec: [0, 1, 0] } } } },
      // Intermediate builds.
      'data-vec.md': { data: { vec: [0, 0, 1] } },
      // Indexed but not embedded yet.
      'empty.md': { data: { embeddings: {} } },
      'null-source.md': null,
    })
  );

  const vectors = bridge.getVectors([
    'flat.md',
    'nested.md',
    'data-vec.md',
    'empty.md',
    'null-source.md',
    'missing.md',
  ]);

  check('reads a top-level vec', JSON.stringify(vectors.get('flat.md')) === '[1,0,0]');
  check('reads data.embeddings[model].vec', JSON.stringify(vectors.get('nested.md')) === '[0,1,0]');
  check('reads data.vec', JSON.stringify(vectors.get('data-vec.md')) === '[0,0,1]');
  check('skips a source with no embedding', !vectors.has('empty.md'));
  check('skips a null source', !vectors.has('null-source.md'));
  check('skips a path the index does not know', !vectors.has('missing.md'));
  check('returns only what it found', vectors.size === 3, `size=${vectors.size}`);
}

section('embedding lookup when Smart Connections is absent');
{
  const bridge = new SmartConnectionsBridge(appWithSources(null));
  check('returns an empty map instead of throwing', bridge.getVectors(['a.md']).size === 0);
  check('reports itself unavailable', bridge.isSmartConnectionsAvailable() === false);
}

section('pairwise similarity');
{
  const bridge = new SmartConnectionsBridge(appWithSources({}));

  check(
    'identical vectors score 1',
    Math.abs(bridge.pairwiseSimilarity(neighbor('a.md', [1, 2, 3]), neighbor('b.md', [1, 2, 3])) - 1) < 1e-9
  );
  check(
    'orthogonal vectors score 0',
    Math.abs(bridge.pairwiseSimilarity(neighbor('a.md', [1, 0]), neighbor('b.md', [0, 1]))) < 1e-9
  );
  check(
    'a missing vector yields 0 rather than a wrong number',
    bridge.pairwiseSimilarity(neighbor('a.md', [1, 0]), neighbor('b.md')) === 0
  );
  check(
    'mismatched dimensions yield 0',
    bridge.pairwiseSimilarity(neighbor('a.md', [1, 0]), neighbor('b.md', [1, 0, 0])) === 0
  );
}
