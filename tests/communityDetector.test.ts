import { CommunityDetector } from '../src/engine/communityDetector';
import { GraphNode, GraphEdge, CLUSTER_MUTED_PALETTE } from '../src/types';
import { check } from './harness';

function node(path: string, isFocus = false): GraphNode {
  return {
    id: path,
    title: path.split('/').pop()!.replace('.md', ''),
    path,
    clusterId: 'cluster-0',
    cluster: 'cluster-0',
    clusterColor: '#000000',
    size: 4,
    color: '#000000',
    type: 'note',
    depth: 1,
    similarity: 0.5,
    isFocus,
    isRepresentative: false,
  };
}

function edge(source: string, target: string, weight: number): GraphEdge {
  return { source, target, type: 'wiki-link', weight, dashed: false, opacity: 0.4 };
}

function clusterOf(nodes: GraphNode[], id: string): string {
  return nodes.find((n) => n.id === id)?.clusterId ?? '<missing>';
}

const detector = new CommunityDetector();

// ---------------------------------------------------------------------------
console.log('\nleaf folder names must not collide');
{
  const nodes = [
    node('system-design/notes/x.md'),
    node('system-design/notes/y.md'),
    node('archive/notes/p.md'),
    node('archive/notes/q.md'),
  ];
  const edges = [
    edge('system-design/notes/x.md', 'system-design/notes/y.md', 1),
    edge('archive/notes/p.md', 'archive/notes/q.md', 1),
  ];

  const { nodes: out, clusters } = detector.detectCommunities(nodes, edges, CLUSTER_MUTED_PALETTE, 1);

  check('two unrelated "notes" folders stay separate', clusters.size === 2, `got ${clusters.size}`);
  check(
    'cluster id is the full directory path',
    clusters.has('system-design/notes') && clusters.has('archive/notes'),
    Array.from(clusters.keys()).join(', ')
  );
  check(
    'colliding leaf names are disambiguated in the label',
    clusters.get('system-design/notes')?.name === 'system-design/notes',
    String(clusters.get('system-design/notes')?.name)
  );
  check(
    'x and p are in different clusters',
    clusterOf(out, 'system-design/notes/x.md') !== clusterOf(out, 'archive/notes/p.md')
  );
}

// ---------------------------------------------------------------------------
console.log('\nunique leaf name keeps the short label');
{
  const nodes = [node('research/papers/a.md'), node('research/papers/b.md')];
  const edges = [edge('research/papers/a.md', 'research/papers/b.md', 1)];
  const { clusters } = detector.detectCommunities(nodes, edges, CLUSTER_MUTED_PALETTE, 1);
  check('label is the leaf folder', clusters.get('research/papers')?.name === 'papers');
}

// ---------------------------------------------------------------------------
console.log('\nlink structure wins over the folder seed');
{
  // Folders cut across the real link structure: {a, b, c} and {d, e, f} are the
  // true communities, but a/b/d start out seeded as "left" and c/e/f as "right".
  const nodes = [
    node('left/a.md'),
    node('left/b.md'),
    node('left/d.md'),
    node('right/c.md'),
    node('right/e.md'),
    node('right/f.md'),
  ];
  const edges = [
    edge('left/a.md', 'left/b.md', 1),
    edge('left/a.md', 'right/c.md', 1),
    edge('left/b.md', 'right/c.md', 1),
    edge('left/d.md', 'right/e.md', 1),
    edge('left/d.md', 'right/f.md', 1),
    edge('right/e.md', 'right/f.md', 1),
    edge('left/a.md', 'left/d.md', 0.1),
  ];

  const { nodes: out } = detector.detectCommunities(nodes, edges, CLUSTER_MUTED_PALETTE, 1);

  check(
    'the triangle a-b-c ends up in one cluster',
    clusterOf(out, 'left/a.md') === clusterOf(out, 'left/b.md') &&
      clusterOf(out, 'left/a.md') === clusterOf(out, 'right/c.md'),
    `a=${clusterOf(out, 'left/a.md')} b=${clusterOf(out, 'left/b.md')} c=${clusterOf(out, 'right/c.md')}`
  );
  check(
    'the triangle d-e-f ends up in one cluster',
    clusterOf(out, 'left/d.md') === clusterOf(out, 'right/e.md') &&
      clusterOf(out, 'left/d.md') === clusterOf(out, 'right/f.md'),
    `d=${clusterOf(out, 'left/d.md')} e=${clusterOf(out, 'right/e.md')} f=${clusterOf(out, 'right/f.md')}`
  );
  check(
    'the 0.1 bridge does not fuse the two triangles',
    clusterOf(out, 'left/a.md') !== clusterOf(out, 'left/d.md'),
    `a=${clusterOf(out, 'left/a.md')} d=${clusterOf(out, 'left/d.md')}`
  );
}

// ---------------------------------------------------------------------------
console.log('\nminimumClusterSize');
{
  // s1-s2 are tightly bound to each other and only weakly attached to main, so
  // modularity alone keeps them as their own two-node community. Only the
  // minimumClusterSize pass should fold them in.
  const nodes = [
    node('main/m1.md'),
    node('main/m2.md'),
    node('main/m3.md'),
    node('main/m4.md'),
    node('side/s1.md'),
    node('side/s2.md'),
  ];
  const edges = [
    edge('main/m1.md', 'main/m2.md', 1),
    edge('main/m2.md', 'main/m3.md', 1),
    edge('main/m3.md', 'main/m4.md', 1),
    edge('main/m4.md', 'main/m1.md', 1),
    edge('side/s1.md', 'side/s2.md', 1),
    edge('side/s1.md', 'main/m1.md', 0.1),
  ];

  const kept = detector.detectCommunities(
    JSON.parse(JSON.stringify(nodes)) as GraphNode[],
    edges,
    CLUSTER_MUTED_PALETTE,
    1
  );
  check(
    'with minimumClusterSize=1 the two-node community survives',
    kept.clusters.size === 2,
    `got ${kept.clusters.size}`
  );

  const { clusters } = detector.detectCommunities(nodes, edges, CLUSTER_MUTED_PALETTE, 3);
  check('an undersized but connected cluster is folded in', clusters.size === 1, `got ${clusters.size}`);
}

{
  const nodes = [
    node('main/m1.md'),
    node('main/m2.md'),
    node('main/m3.md'),
    node('main/m4.md'),
    node('lonely/z.md'),
  ];
  const edges = [
    edge('main/m1.md', 'main/m2.md', 1),
    edge('main/m2.md', 'main/m3.md', 1),
    edge('main/m3.md', 'main/m4.md', 1),
    edge('main/m4.md', 'main/m1.md', 1),
  ];

  const { clusters } = detector.detectCommunities(nodes, edges, CLUSTER_MUTED_PALETTE, 3);
  check(
    'an unconnected orphan is NOT force-merged into an unrelated cluster',
    clusters.size === 2 && clusters.get('lonely')?.nodes.length === 1,
    `got ${clusters.size} clusters`
  );
}

// ---------------------------------------------------------------------------
console.log('\nmaximumClusterCount');
{
  // Four folder communities in a chain; the cap should fold the two smallest
  // into the neighbour they actually link to.
  const nodes = [
    node('c1/a.md'), node('c1/b.md'), node('c1/c.md'), node('c1/d.md'), node('c1/e.md'),
    node('c2/a.md'), node('c2/b.md'), node('c2/c.md'), node('c2/d.md'),
    node('c3/a.md'), node('c3/b.md'), node('c3/c.md'),
    node('c4/a.md'), node('c4/b.md'), node('c4/c.md'),
  ];
  const ring = (f: string, ids: string[]) =>
    ids.map((id, i) => edge(`${f}/${id}.md`, `${f}/${ids[(i + 1) % ids.length]}.md`, 1));

  const edges = [
    ...ring('c1', ['a', 'b', 'c', 'd', 'e']),
    ...ring('c2', ['a', 'b', 'c', 'd']),
    ...ring('c3', ['a', 'b', 'c']),
    ...ring('c4', ['a', 'b', 'c']),
    edge('c1/a.md', 'c3/a.md', 0.15),
    edge('c2/a.md', 'c4/a.md', 0.15),
  ];

  const uncapped = detector.detectCommunities(
    JSON.parse(JSON.stringify(nodes)) as GraphNode[], edges, CLUSTER_MUTED_PALETTE, 1, 0
  );
  check('with no cap all four communities survive', uncapped.clusters.size === 4, `got ${uncapped.clusters.size}`);

  const capped = detector.detectCommunities(nodes, edges, CLUSTER_MUTED_PALETTE, 1, 2);
  check('the cap folds the extra clusters away', capped.clusters.size === 2, `got ${capped.clusters.size}`);
}

// ---------------------------------------------------------------------------
console.log('\ncluster colour is stable');
{
  const base = [node('keep/a.md'), node('keep/b.md'), node('grow/a.md'), node('grow/b.md')];
  const baseEdges = [edge('keep/a.md', 'keep/b.md', 1), edge('grow/a.md', 'grow/b.md', 1)];
  const first = detector.detectCommunities(base, baseEdges, CLUSTER_MUTED_PALETTE, 1);
  const colourBefore = first.clusters.get('keep')?.color;

  // "grow" becomes the biggest cluster, which under size-ranked colouring used
  // to shift every other cluster to a different palette slot.
  const bigger = [
    node('keep/a.md'), node('keep/b.md'),
    node('grow/a.md'), node('grow/b.md'), node('grow/c.md'), node('grow/d.md'), node('grow/e.md'),
  ];
  const biggerEdges = [
    edge('keep/a.md', 'keep/b.md', 1),
    edge('grow/a.md', 'grow/b.md', 1),
    edge('grow/b.md', 'grow/c.md', 1),
    edge('grow/c.md', 'grow/d.md', 1),
    edge('grow/d.md', 'grow/e.md', 1),
  ];
  const second = detector.detectCommunities(bigger, biggerEdges, CLUSTER_MUTED_PALETTE, 1);
  const colourAfter = second.clusters.get('keep')?.color;

  check(
    'a cluster keeps its colour when a different cluster grows',
    !!colourBefore && colourBefore === colourAfter,
    `${String(colourBefore)} -> ${String(colourAfter)}`
  );
  check(
    'different clusters get different colours',
    second.clusters.get('keep')?.color !== second.clusters.get('grow')?.color
  );
}

// ---------------------------------------------------------------------------
console.log('\nevery node stays visible');
{
  const nodes = [node('x/1.md'), node('y/2.md'), node('z/3.md')];
  const { nodes: out, clusters } = detector.detectCommunities(nodes, [], CLUSTER_MUTED_PALETTE, 3);
  const total = Array.from(clusters.values()).reduce((sum, c) => sum + c.nodes.length, 0);
  check('no node is dropped when there are no edges', total === 3, `got ${total}`);
  check('no node is marked as an orphan', out.every((n) => n.isOrphan === false));
}

