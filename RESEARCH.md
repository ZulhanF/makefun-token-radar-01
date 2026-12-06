Tests are run with Node's built-in test runner in the development workspace; the competition entrypoint itself uses only the standard Node runtime.

Competition: make.fun `token-radar-01`.

## Evidence reviewed

- Official competition kit level 139 and `RULES.txt`: the judge compares three screenshots and the offline dashboard source; the gate requires full watchlist coverage, a valid dossier, and three screenshots.
- Current leaderboard: leading entries use snapshot-fitted peer/comps models, held-out validation, broad protocol coverage, evidence panels, and costed farm plans.
- GitHub research: public Solana radar projects commonly combine new-listing feeds with liquidity, holder concentration, authority, and risk gates; those live-feed patterns are not directly usable because this bounty grades a sealed offline snapshot.
- Official data references: DefiLlama snapshot is frozen for grading; Birdeye and DexScreener are useful domain references but runtime network access is prohibited by the bounty.

## Implemented strategy

The original starter flat TVL model was replaced with a deterministic, offline peer-calibrated model. It computes a bounded market-cap/TVL multiple from live-token comparables, blends global/category/chain medians, adds a small chain-breadth and positive-growth multiplier, and exposes the peer sample and multipliers in the detail view. No protocol names are special-cased, no network or secrets are used, and two local runs produced identical `board.json` and `dossier.json` hashes.
