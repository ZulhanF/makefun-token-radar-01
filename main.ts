// token-radar-01 entrypoint: deterministic snapshot in, ranked radar out.
//
// This file deliberately owns the run pipeline. It resolves the two accepted input/output forms,
// validates the model result before touching output, clears only the managed output directories, and
// writes the board, dashboard data, page assets, screenshots and dossier in a fixed order. The grader
// runs this file with Node 22 and no installed packages, so every dependency below is from node:.
//
// Local run:
//   mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input ../input/snapshot.json

import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { boardIssue, buildRadar, dataScript, parseSnapshot } from './lib/model.ts';
import { buildDossier } from './vendor/makefun-board.ts';

const here = fileURLToPath(new URL('.', import.meta.url));

/** These caps match the scorer. The text cap shapes dossier bytes; the other caps refuse oversize runs. */
const TEXT_MAX_BYTES = 65_536;
const SCREENSHOT_CAPS = { max: 4, max_bytes: 524_288 };
const DASHBOARD_CAPS = { max_files: 400, max_bytes: 4_194_304 };
const MIN_BOARD_ROWS = 100;
const MIN_SCREENSHOTS = 3;
const IMAGE_NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;

interface RunPaths {
  inputFile: string;
  outputDir: string;
}

/** Stop with a short, actionable diagnostic and the same exit codes as the starter. */
function fail(message: string, code = 1): never {
  process.stderr.write(`token radar: ${message}\n`);
  process.exit(code);
}

/** Read --name value or --name=value without interpreting unrelated arguments. */
function arg(name: string, fallback: string): string {
  const flag = `--${name}`;
  const at = process.argv.indexOf(flag);
  if (at >= 0) {
    const value = process.argv[at + 1];
    if (value !== undefined && !value.startsWith('--')) return value;
  }
  const withEquals = process.argv.find((value) => value.startsWith(`${flag}=`));
  return withEquals === undefined ? fallback : withEquals.slice(flag.length + 1);
}

/** Resolve the file form and directory form accepted by the competition contract. */
function resolvePaths(): RunPaths {
  const inputArg = arg('input', '/input');
  const inputFile = inputArg.endsWith('.json') ? inputArg : join(inputArg, 'snapshot.json');
  const outputDir = arg('output', process.env.MAKEFUN_OUTPUT_DIR ?? '/output');
  return { inputFile, outputDir };
}

/** Read and parse the sealed snapshot before creating any output. */
function readInput(inputFile: string) {
  if (!existsSync(inputFile)) {
    fail(`no snapshot at ${inputFile}: pass --input <snapshot.json|directory> or mount the sealed /input`, 2);
  }
  try {
    return parseSnapshot(readFileSync(inputFile, 'utf8'));
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    fail(`cannot read snapshot ${inputFile}: ${detail}`);
  }
}

/** Remove stale files that this run owns, without touching unrelated files in --output. */
function prepareOutput(outputDir: string): void {
  mkdirSync(outputDir, { recursive: true });
  for (const name of ['dashboard', 'screenshots']) {
    rmSync(join(outputDir, name), { recursive: true, force: true });
  }
}

/** Write UTF-8 text with the final newline policy used by board.json and all diagnostics. */
function writeText(outputDir: string, name: string, text: string): void {
  writeFileSync(join(outputDir, name), text);
}

/** Copy the regular, non-hidden files directly below a source directory in name order. */
function copyFiles(from: string, to: string): string[] {
  if (!existsSync(from)) return [];
  mkdirSync(to, { recursive: true });
  const copied: string[] = [];
  const names = readdirSync(from).filter((name) => !name.startsWith('.')).sort();
  for (const name of names) {
    const source = join(from, name);
    if (!lstatSync(source).isFile()) continue;
    copyFileSync(source, join(to, name));
    copied.push(name);
  }
  return copied;
}

/** Check the screenshot names before the dossier library reads their bytes. */
function validateScreenshots(names: string[]): void {
  if (names.length < MIN_SCREENSHOTS) {
    const noun = names.length === 1 ? 'image' : 'images';
    fail(`screenshots/ holds ${names.length} ${noun}: hand in ${MIN_SCREENSHOTS}, the board, a detail view and a filtered view`);
  }
  if (names.length > SCREENSHOT_CAPS.max) {
    fail(`screenshots/ holds ${names.length} images, over the ${SCREENSHOT_CAPS.max} image cap`);
  }
  for (const name of names) {
    if (!IMAGE_NAME.test(name)) {
      fail(`screenshots/${name}: a name is letters, digits and . _ -, 1 to 128 characters`);
    }
  }
}

/** Validate the model's gate-facing invariants before serializing any board bytes. */
function validateBoard(board: ReturnType<typeof buildRadar>['board'], snapshot: ReturnType<typeof readInput>): void {
  if (board.length < MIN_BOARD_ROWS) {
    fail(`the model produced ${board.length} rows; the gate requires at least ${MIN_BOARD_ROWS}`);
  }
  const issue = boardIssue(board, snapshot);
  if (issue !== null) {
    fail(`the model wrote a board the gate refuses: ${issue}`);
  }
}

/** Write both representations from one radar object so the page and board cannot drift. */
function writeRadarFiles(outputDir: string, board: ReturnType<typeof buildRadar>['board'], radar: ReturnType<typeof buildRadar>['radar']): void {
  writeText(outputDir, 'board.json', `${JSON.stringify({ rows: board })}\n`);
  writeText(outputDir, 'data.js', dataScript(radar));
}

/** Copy the static page and its evidence images from the checked-in entry. */
function copyEntryAssets(outputDir: string): string[] {
  copyFiles(join(here, 'dashboard'), join(outputDir, 'dashboard'));
  const shots = copyFiles(join(here, 'screenshots'), join(outputDir, 'screenshots'));
  validateScreenshots(shots);
  return shots;
}

/** Rebuild the exact dossier the scorer rebuilds, after every source asset is in place. */
function writeEntryDossier(outputDir: string): void {
  const dossier = buildDossier(outputDir, {
    text_max_bytes: TEXT_MAX_BYTES,
    screenshots: SCREENSHOT_CAPS,
    dashboard: DASHBOARD_CAPS,
  });
  writeFileSync(join(outputDir, 'dossier.json'), dossier);
}

/** Confirm that the pipeline left every contract artifact as a regular file. */
function verifyOutputLayout(outputDir: string): void {
  const requiredFiles = ['board.json', 'data.js', 'dossier.json'];
  for (const name of requiredFiles) {
    const path = join(outputDir, name);
    if (!lstatSync(path).isFile()) fail(`${name} was not written as a regular file`);
  }
  for (const directory of ['dashboard', 'screenshots']) {
    const path = join(outputDir, directory);
    if (!lstatSync(path).isDirectory()) fail(`${directory}/ was not written as a directory`);
  }
  const page = join(outputDir, 'dashboard', 'index.html');
  if (!existsSync(page) || !lstatSync(page).isFile()) fail('dashboard/index.html was not written');
}

/** Keep the run summary stable: it is useful locally and contains no timestamps or random values. */
function report(
  outputDir: string,
  snapshot: ReturnType<typeof readInput>,
  board: ReturnType<typeof buildRadar>['board'],
  radar: ReturnType<typeof buildRadar>['radar'],
  shots: string[],
): void {
  process.stdout.write(
    `token radar: ${snapshot.protocols.length} protocols, ${snapshot.watchlist.length} on the watchlist, ` +
      `${board.length} rows scored (${radar.early_size} early, ${radar.live_size} live set aside)\n` +
      `token radar: wrote ${join(outputDir, 'board.json')}, ${join(outputDir, 'data.js')}, ` +
      `${join(outputDir, 'dashboard')}, ${join(outputDir, 'screenshots')} (${shots.length} images) ` +
      `and ${join(outputDir, 'dossier.json')}\n`,
  );
}

function main(): void {
  const paths = resolvePaths();
  const snapshot = readInput(paths.inputFile);
  const result = buildRadar(snapshot);
  validateBoard(result.board, snapshot);

  prepareOutput(paths.outputDir);
  writeRadarFiles(paths.outputDir, result.board, result.radar);
  const shots = copyEntryAssets(paths.outputDir);
  writeEntryDossier(paths.outputDir);
  verifyOutputLayout(paths.outputDir);
  report(paths.outputDir, snapshot, result.board, result.radar, shots);
}

main();
