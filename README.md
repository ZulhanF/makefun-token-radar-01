# token-radar-01

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/ZulhanF/makefun-token-radar-01/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/ZulhanF/makefun-token-radar-01/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

A deterministic, offline radar for the make.fun `token-radar-01` bounty.

Repository: [ZulhanF/makefun-token-radar-01](https://github.com/ZulhanF/makefun-token-radar-01)

Bounty: [make.fun/token-radar-01](https://make.fun/bounty/token-radar-01)

## What it does

The radar reads a sealed protocol snapshot and ranks pre-token protocols using a peer-calibrated implied-value model. It blends global, category, and chain market-cap/TVL comparables, then exposes growth, maturity, breadth, and peer-sample factors in the generated board and dashboard. The watchlist is covered while an early radar surfaces additional qualifying protocols below the snapshot floor.

## Offline run

With Node 22 and a snapshot at `/path/to/snapshot.json`:

```sh
mkdir -p out
MAKEFUN_OUTPUT_DIR=out node main.ts --input /path/to/snapshot.json
```

The run writes `board.json`, `data.js`, `dossier.json`, the dashboard, and screenshots under `out/`. It is deterministic and makes no network requests; all scoring uses only the supplied snapshot and checked-in assets.

## License

MIT. See [LICENSE](LICENSE).
