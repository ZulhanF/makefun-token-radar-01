import assert from 'node:assert/strict';
import test from 'node:test';
import {
  MODEL,
  ageDays,
  boardIssue,
  buildBoard,
  buildRadar,
  farmSteps,
  impliedValue,
  isPreToken,
  isRankable,
  liveRows,
  parseSnapshot,
  type Snapshot,
  type SnapshotProtocol,
} from '../lib/model.ts';

const baseProtocol = (overrides: Partial<SnapshotProtocol> = {}): SnapshotProtocol => ({
  slug: 'alpha',
  name: 'Alpha',
  category: 'Lending',
  chains: ['Ethereum'],
  tvl_usd: 1_000_000,
  change_7d: 0,
  mcap_usd: null,
  listed_at: '2025-01-01',
  gecko_id: null,
  symbol: null,
  ...overrides,
});

const snapshot = (protocols: SnapshotProtocol[], watchlist: string[] = protocols.map((p) => p.slug)): Snapshot => ({
  as_of: '2026-12-01',
  source: 'test fixture',
  floor_usd: 50_000_000,
  protocols,
  watchlist,
});

function live(slug: string, category: string, ratio: number, chains = ['Ethereum']): SnapshotProtocol {
  return baseProtocol({
    slug,
    name: slug,
    category,
    chains,
    tvl_usd: 1_000_000,
    mcap_usd: 1_000_000 * ratio,
    gecko_id: slug,
    symbol: slug.slice(0, 3).toUpperCase(),
  });
}

test('ageDays uses whole UTC days and clamps future dates', () => {
  assert.equal(ageDays('2026-12-01', '2026-11-30'), 1);
  assert.equal(ageDays('2026-12-01', '2026-12-01'), 0);
  assert.equal(ageDays('2026-12-01', '2026-12-02'), 0);
  assert.equal(ageDays('2026-12-01', null), null);
  assert.equal(ageDays('bad-date', '2026-01-01'), null);
});

test('pre-token detection requires all token markers to be absent', () => {
  assert.equal(isPreToken(baseProtocol()), true);
  assert.equal(isPreToken(baseProtocol({ mcap_usd: 100 })), false);
  assert.equal(isPreToken(baseProtocol({ gecko_id: 'alpha' })), false);
  assert.equal(isPreToken(baseProtocol({ symbol: 'ALP' })), false);
});

test('rankability excludes exchanges and versioned products', () => {
  assert.equal(isRankable(baseProtocol()), true);
  assert.equal(isRankable(baseProtocol({ category: 'CEX' })), false);
  assert.equal(isRankable(baseProtocol({ name: 'Alpha V2' })), false);
  assert.equal(isRankable(baseProtocol({ name: 'Alpha 2.1' })), false);
  assert.equal(isRankable(live('live', 'Lending', 1)), false);
});

test('impliedValue is deterministic and bounded for missing growth and age', () => {
  const p = baseProtocol({ change_7d: null, listed_at: null });
  const one = impliedValue(p, '2026-12-01', MODEL);
  const two = impliedValue(p, '2026-12-01', MODEL);
  assert.deepEqual(one, two);
  assert.equal(Number.isSafeInteger(one.implied), true);
  assert.equal(one.implied > 0, true);
  assert.equal(one.growthPct, 0);
  assert.equal(one.age, null);
});

test('impliedValue clamps extreme growth and accepts breadth explicitly', () => {
  const p = baseProtocol({ change_7d: 10_000 });
  const normal = impliedValue(p, '2026-12-01', MODEL, 1);
  const broad = impliedValue(p, '2026-12-01', MODEL, 1.2);
  assert.equal(normal.growthPct, MODEL.growth_cap);
  assert.equal(broad.implied > normal.implied, true);
  const negative = impliedValue(baseProtocol({ change_7d: -10_000 }), '2026-12-01', MODEL);
  assert.equal(negative.growthPct, MODEL.growth_floor);
});

test('farm plans are long enough for the gate and include cost and time', () => {
  const plans = [
    baseProtocol({ category: 'Lending' }),
    baseProtocol({ category: 'Dexs', chains: ['Base'] }),
    baseProtocol({ category: 'Bridge', chains: ['Arbitrum'] }),
    baseProtocol({ category: 'Liquid Staking', chains: ['Ethereum'] }),
    baseProtocol({ category: 'Prediction Market', chains: ['Polygon'] }),
    baseProtocol({ category: 'Insurance', chains: ['Ethereum'] }),
  ];
  for (const p of plans) {
    const steps = farmSteps(p, 120).map((step) => `${step.text} Cost: ${step.cost}. Time: ${step.time}.`);
    assert.equal(steps.length, 6);
    assert.equal(steps.every((step) => step.length >= 20 && step.length <= 600), true);
    assert.equal(steps.every((step) => step.includes('Cost:') && step.includes('Time:')), true);
  }
});

test('board always covers its declared watchlist and assigns a total order', () => {
  const protocols = [
    baseProtocol({ slug: 'a', tvl_usd: 3_000_000 }),
    baseProtocol({ slug: 'b', tvl_usd: 2_000_000 }),
    baseProtocol({ slug: 'c', tvl_usd: 1_000_000 }),
  ];
  const board = buildBoard(snapshot(protocols, ['a', 'b']));
  assert.deepEqual(new Set(board.map((r) => r.slug)), new Set(['a', 'b', 'c']));
  assert.deepEqual(board.map((r) => r.rank), [1, 2, 3]);
  assert.equal(board[0]!.implied_value_usd >= board[1]!.implied_value_usd, true);
  assert.equal(board.every((r) => r.farm_steps.length >= 3), true);
  assert.equal(board.every((r) => r.implied_value_usd > 0), true);
  assert.equal(boardIssue(board, snapshot(protocols, ['a', 'b'])), null);
});

test('early radar adds rankable protocols below the floor without dropping watchlist rows', () => {
  const watch = baseProtocol({ slug: 'watch', tvl_usd: 90_000_000 });
  const early = Array.from({ length: 5 }, (_, i) => baseProtocol({
    slug: `early-${i}`,
    tvl_usd: 10_000_000 - i,
  }));
  const board = buildBoard(snapshot([watch, ...early], ['watch']));
  assert.equal(board.length, 6);
  assert.equal(board.some((r) => r.slug === 'watch'), true);
  assert.equal(board.filter((r) => r.slug.startsWith('early-')).length, 5);
});

test('live comparables influence peer multiples without changing the live set', () => {
  const pre = baseProtocol({ slug: 'pre', category: 'Lending', tvl_usd: 20_000_000 });
  const peers = [
    live('lend-a', 'Lending', 0.9),
    live('lend-b', 'Lending', 1.1),
    live('dex-a', 'Dexs', 0.2, ['Base']),
  ];
  const result = buildRadar(snapshot([pre, ...peers], ['pre']));
  assert.equal(result.radar.live_size, 3);
  assert.equal(result.board.length, 1);
  assert.equal(result.board[0]!.model.peer_sample, 2);
  assert.equal(result.board[0]!.model.base_multiple > 0, true);
  assert.equal(result.radar.rows[0]!.peer_multiple, result.board[0]!.model.base_multiple);
});

test('category and chain breadth are deterministic across input order', () => {
  const p = baseProtocol({ slug: 'pre', category: 'Lending', chains: ['Ethereum', 'Base'], tvl_usd: 50_000_000 });
  const peers = [
    live('a', 'Lending', 0.8, ['Ethereum']),
    live('b', 'Lending', 1.2, ['Base']),
    live('c', 'Dexs', 0.1, ['Ethereum']),
  ];
  const first = buildRadar(snapshot([p, ...peers], ['pre']));
  const second = buildRadar(snapshot([peers[2]!, peers[0]!, p, peers[1]!], ['pre']));
  assert.deepEqual(first.board, second.board);
  assert.deepEqual(first.radar.rows, second.radar.rows);
});

test('live rows are deterministic and exclude CEX while respecting market-cap cap', () => {
  const protocols = [
    live('small', 'Lending', 0.2),
    live('large', 'Lending', 3),
    live('cex', 'CEX', 100),
    live('tie-b', 'Lending', 1),
    live('tie-a', 'Lending', 1),
  ];
  const first = liveRows(snapshot(protocols));
  const second = liveRows(snapshot([...protocols].reverse()));
  assert.deepEqual(first, second);
  assert.equal(first.some((row) => row.slug === 'cex'), false);
  assert.deepEqual(first.map((row) => row.slug), ['large', 'tie-a', 'tie-b', 'small']);
});
test('parseSnapshot accepts the published ten-field shape', () => {
  const parsed = parseSnapshot(JSON.stringify(snapshot([baseProtocol()])));
  assert.equal(parsed.protocols.length, 1);
  assert.equal(parsed.watchlist[0], 'alpha');
  assert.equal(parsed.floor_usd, 50_000_000);
});

test('parseSnapshot rejects malformed documents', () => {
  assert.throws(() => parseSnapshot('not json'), /not JSON/);
  assert.throws(() => parseSnapshot(JSON.stringify([])), /not a JSON object/);
  assert.throws(() => parseSnapshot(JSON.stringify({})), /no as_of date/);
  assert.throws(() => parseSnapshot(JSON.stringify({ as_of: '2026-01-01', source: 'x', floor_usd: -1, protocols: [], watchlist: [] })), /no floor_usd/);
});

test('boardIssue catches missing coverage, bad ranks, and ascending values', () => {
  const high = baseProtocol({ slug: 'high', tvl_usd: 3_000_000 });
  const low = baseProtocol({ slug: 'low', tvl_usd: 1_000_000 });
  const s = snapshot([high, low], ['high', 'low']);
  const valid = buildBoard(s);
  assert.match(boardIssue(valid.filter((r) => r.slug === 'high'), s) ?? '', /misses/);
  const badRanks = valid.map((r, i) => ({ ...r, rank: i + 2 }));
  assert.match(boardIssue(badRanks, s) ?? '', /rank 1/);
  const badOrder = [valid[1]!, valid[0]!];
  assert.match(boardIssue(badOrder, s) ?? '', /outranks/);
});

test('buildRadar exposes the same board rows and summary counts', () => {
  const pre = baseProtocol({ slug: 'pre', tvl_usd: 80_000_000 });
  const token = live('token', 'Lending', 1);
  const radar = buildRadar(snapshot([pre, token], ['pre']));
  assert.equal(radar.board.length, 1);
  assert.equal(radar.radar.board_size, 1);
  assert.equal(radar.radar.watchlist_size, 1);
  assert.equal(radar.radar.live_size, 1);
  assert.equal(radar.radar.rows[0]!.slug, radar.board[0]!.slug);
  assert.equal(radar.radar.rows[0]!.implied_value_usd, radar.board[0]!.implied_value_usd);
});

test('buildRadar exposes exact watchlist coverage for the evidence ledger', () => {
  const present = baseProtocol({ slug: 'present' });
  const absent = baseProtocol({ slug: 'absent' });
  const result = buildRadar(snapshot([present, absent], ['present', 'missing']));
  assert.equal(result.radar.watchlist_coverage, 1);
});

for (const [category, expected] of [
  ['Lending', 'Supply'],
  ['Dexs', 'liquidity'],
  ['Bridge', 'Bridge'],
  ['Staking Pool', 'Stake'],
  ['Derivatives', 'margin'],
  ['RWA', 'Mint'],
  ['Insurance', 'cover'],
] as const) {
  test(`farm plan has category-specific action for ${category}`, () => {
    const step = farmSteps(baseProtocol({ category }), 365)[1]!;
    assert.match(step.text, new RegExp(expected, 'i'));
  });
}

for (const days of [null, 0, 30, 179, 180, 364, 365, 1095, 5000]) {
  test(`farm plan remains valid at age ${days ?? 'unknown'}`, () => {
    const steps = farmSteps(baseProtocol(), days);
    assert.equal(steps.length, 6);
    assert.equal(steps.every((s) => s.text.length > 0 && s.cost.length > 0 && s.time.length > 0), true);
  });
}
