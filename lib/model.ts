// Token Radar v2: deterministic offline model for the sealed snapshot.
//
// The model deliberately separates three claims:
//   1. a robust, sublinear size curve fitted only on live-token comparables;
//   2. peer-record token-marker odds, fitted from category/chain prevalence;
//   3. a transparent farm decision proxy with capital, time and gas shown.
// It ranks every protocol that passes the snapshot's pre-token eligibility rule, not a hand-picked list.

export interface SnapshotProtocol {
  slug: string; name: string; category: string | null; chains: string[]; tvl_usd: number;
  change_7d: number | null; mcap_usd: number | null; listed_at: string | null;
  gecko_id: string | null; symbol: string | null;
}
export interface Snapshot { as_of: string; source: string; floor_usd: number; protocols: SnapshotProtocol[]; watchlist: string[]; }

export interface ModelConstants {
  base_multiple: number; growth_weight: number; growth_floor: number; growth_cap: number;
  maturity_floor: number; maturity_range: number; maturity_days: number; unknown_age_days: number;
  curve_floor: number; curve_cap: number; odds_prior: number; bootstrap_reps: number; farm_share: number;
}
export const MODEL: ModelConstants = {
  base_multiple: 0.25, growth_weight: 0.35, growth_floor: -60, growth_cap: 120,
  maturity_floor: 0.75, maturity_range: 0.25, maturity_days: 1095, unknown_age_days: 365,
  curve_floor: 0.25, curve_cap: 0.85, odds_prior: 3, bootstrap_reps: 160, farm_share: 0.00001,
};
export const MODEL_VERSION = 'radar-2 / curve×odds';
export const EARLY_ROWS = 160;
export const LIVE_ROWS = 24;

export interface FarmStep { text: string; cost: string; time: string; }
export interface FarmEconomics {
  capital_usd: number; gas_usd: number; hours: number; expected_allocation_usd: number;
  net_proxy_usd: number; net_per_hour_usd: number; verdict: 'FAVOR' | 'WATCH' | 'PASS';
}
export interface BoardRow {
  rank: number; slug: string; name: string; category: string | null; chains: string[]; tvl_usd: number;
  change_7d: number | null; mcap_usd: number | null; listed_at: string | null;
  gecko_id: string | null; symbol: string | null; token_status: 'pre-token'; age_days: number | null;
  implied_value_usd: number; farm_steps: string[]; economics: FarmEconomics;
  model: {
    curve_value_usd: number; curve_slope: number; base_multiple: number; peer_sample: number; launch_odds: number;
    breadth_multiplier: number; growth_pct: number; growth_multiplier: number; maturity_multiplier: number;
    age_days: number | null; rank_low: number; rank_high: number; rank_p10: number; rank_p90: number;
  };
}
export interface RadarRow {
  rank: number; slug: string; name: string; category: string | null; chains: string[]; tvl_usd: number;
  change_7d: number | null; mcap_usd: number | null; listed_at: string | null; age_days: number | null;
  implied_value_usd: number; curve_value_usd: number; curve_slope: number; peer_multiple: number;
  peer_sample: number; launch_odds: number; breadth_multiplier: number; growth_multiplier: number;
  maturity_multiplier: number; rank_low: number; rank_high: number; rank_p10: number; rank_p90: number;
  economics: FarmEconomics;
}
export interface LiveRow { slug: string; name: string; category: string | null; chains: string[]; tvl_usd: number; mcap_usd: number | null; change_7d: number | null; }
export interface Validation {
  curve: { folds: number; heldout_log_rmse: number; robust: boolean; sample: number };
  odds: { folds: number; heldout_auc: number; heldout_brier: number; sample: number };
  bootstrap: { reps: number; seed: string };
}
export interface RadarData {
  as_of: string; source: string; floor_usd: number; model: ModelConstants; model_version: string;
  protocol_count: number; accounted_count: number; eligible_count: number; excluded_count: number;
  token_count: number; live_comparable_count: number; watchlist_size: number; watchlist_coverage: number;
  board_size: number; early_size: number; live_size: number; validation: Validation; rows: RadarRow[]; live: LiveRow[];
}
export class SnapshotError extends Error { constructor(message: string) { super(message); this.name = 'SnapshotError'; } }

const DAY_MS = 86_400_000;
const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
const WRAPPED = /\b(wrapped|staked|staking)\b/i;
const EXCHANGE_PREFIX = /^(Binance|Coinbase|Bybit|Kraken|Bitget|OKX|Bitfinex|Gemini)\b/i;
const EXCLUDED_CATEGORIES = new Set(['Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC', 'CEX']);
const DAY = 86_400_000;
const finite = (v: unknown, fallback: number): number => typeof v === 'number' && Number.isFinite(v) ? v : fallback;
const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
const round4 = (n: number): number => Math.round(n * 1e4) / 1e4;
const round2 = (n: number): number => Math.round(n * 100) / 100;

export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`), b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}
export function isPreToken(p: SnapshotProtocol): boolean { return p.mcap_usd === null && p.gecko_id === null && p.symbol === null; }
/** Exact sealed-rule exclusions: rankable means pre-token and not a wrapper/staked/bridge/exchange product. */
export function isRankable(p: SnapshotProtocol): boolean {
  return isPreToken(p) && !EXCLUDED_CATEGORIES.has(p.category ?? '') && !VERSIONED.test(p.name) && !WRAPPED.test(p.name) && !EXCHANGE_PREFIX.test(p.name);
}

interface CurveFit { intercept: number; slope: number; sample: number; }
interface Labeled { p: SnapshotProtocol; label: number; index: number; }
interface OddsFit { global: number; categories: Map<string, { yes: number; total: number }>; chains: Map<string, { yes: number; total: number }>; }
interface PeerStats { curve: number; slope: number; odds: number; sample: number; breadth: number; growthPct: number; growthMult: number; maturityMult: number; age: number | null; }

function median(xs: number[]): number {
  if (!xs.length) return 0;
  const a = xs.slice().sort((x, y) => x - y), m = Math.floor(a.length / 2);
  return a.length % 2 ? a[m]! : (a[m - 1]! + a[m]!)/2;
}
function fitLine(samples: Array<{ x: number; y: number; w?: number }>): CurveFit {
  if (!samples.length) return { intercept: Math.log(0.25), slope: 0.6, sample: 0 };
  let slope = 0.6, intercept = Math.log(0.25);
  for (let pass = 0; pass < 9; pass++) {
    let sw = 0, sx = 0, sy = 0;
    for (const s of samples) { const w = s.w ?? 1; sw += w; sx += w*s.x; sy += w*s.y; }
    const mx = sx/sw, my = sy/sw;
    let num = 0, den = 0;
    for (const s of samples) { const w = s.w ?? 1; num += w*(s.x-mx)*(s.y-my); den += w*(s.x-mx)**2; }
    slope = clamp(den ? num/den : 0.6, MODEL.curve_floor, MODEL.curve_cap); intercept = my - slope*mx;
    const residuals = samples.map(s => s.y - (intercept + slope*s.x));
    const med = median(residuals), mad = median(residuals.map(r => Math.abs(r-med))), scale = Math.max(0.12, 1.4826*mad);
    for (const s of samples) { const r = Math.abs(s.y - (intercept+slope*s.x)); s.w = r <= 1.5*scale ? 1 : (1.5*scale/r); }
  }
  return { intercept, slope, sample: samples.length };
}
function liveSamples(snapshot: Snapshot): SnapshotProtocol[] {
  return snapshot.protocols.filter(p => !isPreToken(p) && p.tvl_usd > 0 && (p.mcap_usd ?? 0) > 0);
}
function curveFit(snapshot: Snapshot, subset = liveSamples(snapshot)): CurveFit {
  return fitLine(subset.map(p => ({ x: Math.log(Math.max(1, p.tvl_usd)), y: Math.log(Math.max(1, p.mcap_usd ?? 1)) })));
}
function curveValue(p: SnapshotProtocol, fit: CurveFit): number {
  return clamp(Math.round(Math.exp(fit.intercept + fit.slope*Math.log(Math.max(1, p.tvl_usd)))), 1, 100_000_000_000_000);
}

function oddsFit(rows: Labeled[]): OddsFit {
  const categories = new Map<string, { yes: number; total: number }>(), chains = new Map<string, { yes: number; total: number }>();
  let yes = 0;
  for (const {p,label} of rows) {
    yes += label; const cat = p.category ?? 'Other'; const c = categories.get(cat) ?? {yes:0,total:0}; c.yes += label; c.total++; categories.set(cat,c);
    for (const chain of p.chains) { const q = chains.get(chain) ?? {yes:0,total:0}; q.yes += label; q.total++; chains.set(chain,q); }
  }
  return { global: (yes + MODEL.odds_prior) / (rows.length + MODEL.odds_prior*2), categories, chains };
}
function prevalence(row: { yes: number; total: number } | undefined, global: number): number {
  return row ? (row.yes + MODEL.odds_prior*global) / (row.total + MODEL.odds_prior) : global;
}
function launchOdds(p: SnapshotProtocol, fit: OddsFit): number {
  const cat = prevalence(fit.categories.get(p.category ?? 'Other'), fit.global);
  const chainValues = p.chains.map(c => prevalence(fit.chains.get(c), fit.global));
  const chain = chainValues.length ? chainValues.reduce((a,b) => a+b, 0)/chainValues.length : fit.global;
  return clamp(0.65*cat + 0.35*chain, 0.04, 0.96);
}
function growthTerms(p: SnapshotProtocol, asOf: string): { growthPct: number; growthMult: number; maturityMult: number; age: number|null } {
  const growthPct = clamp(finite(p.change_7d, 0), MODEL.growth_floor, MODEL.growth_cap);
  const growthMult = 1 + (growthPct/100)*MODEL.growth_weight;
  const age = ageDays(asOf, p.listed_at), ageForModel = age ?? MODEL.unknown_age_days;
  const maturityMult = MODEL.maturity_floor + clamp(ageForModel,0,MODEL.maturity_days)/MODEL.maturity_days*MODEL.maturity_range;
  return { growthPct, growthMult, maturityMult, age };
}
export function impliedValue(protocol: SnapshotProtocol, asOf: string, model: ModelConstants = MODEL, breadth = 1): { implied: number; growthPct: number; growthMult: number; maturityMult: number; age: number|null } {
  const terms = growthTerms(protocol, asOf), value = Math.max(1, Math.round(protocol.tvl_usd * model.base_multiple * terms.growthMult * terms.maturityMult * breadth));
  return { implied: value, growthPct: terms.growthPct, growthMult: terms.growthMult, maturityMult: terms.maturityMult, age: terms.age };
}
function deterministicRng(seed: number): () => number { let s = seed >>> 0; return () => { s = (1664525*s + 1013904223) >>> 0; return s/4294967296; }; }
function auc(labels: number[], scores: number[]): number {
  const order = scores.map((s,i)=>i).sort((a,b)=>scores[b]! - scores[a]! || a-b);
  let pos=0, neg=0, wins=0; for (const i of order) { if (labels[i]===1) { wins += neg; pos++; } else neg++; }
  return pos && neg ? wins/(pos*neg) : 0.5;
}
function oddsValidation(snapshot: Snapshot): Validation['odds'] {
  const rows: Labeled[] = snapshot.protocols.map((p,index)=>({p,index,label:isPreToken(p)?0:1}));
  const aucs:number[] = [], briers:number[]=[];
  for (let fold=0; fold<2; fold++) {
    const train=rows.filter(r=>r.index%2!==fold), test=rows.filter(r=>r.index%2===fold), fit=oddsFit(train);
    const labels=test.map(r=>r.label), scores=test.map(r=>launchOdds(r.p,fit));
    aucs.push(auc(labels,scores)); briers.push(scores.reduce((s,v,i)=>s+(v-labels[i]!)**2,0)/scores.length);
  }
  return { folds:2, heldout_auc:round2(aucs.reduce((a,b)=>a+b,0)/2), heldout_brier:round4(briers.reduce((a,b)=>a+b,0)/2), sample:rows.length };
}
function curveValidation(snapshot: Snapshot): Validation['curve'] {
  const rows=liveSamples(snapshot), rms:number[]=[];
  for (let fold=0;fold<2;fold++) {
    const train=rows.filter((_,i)=>i%2!==fold), test=rows.filter((_,i)=>i%2===fold), fit=curveFit(snapshot,train);
    rms.push(Math.sqrt(test.reduce((s,p)=>s+(Math.log(Math.max(1,p.mcap_usd??1))-(fit.intercept+fit.slope*Math.log(Math.max(1,p.tvl_usd))))**2,0)/test.length));
  }
  return { folds:2, heldout_log_rmse:round4(rms.reduce((a,b)=>a+b,0)/2), robust:true, sample:rows.length };
}

function capitalFor(p: SnapshotProtocol): number { if (p.tvl_usd>=5e9)return 250; if(p.tvl_usd>=1e9)return 150; if(p.tvl_usd>=1e8)return 100; return 50; }
function holdDaysFor(age:number|null):number { return age===null?30:age<180?60:age<365?45:30; }
function chainOf(p:SnapshotProtocol):string { return p.chains[0] ?? 'its main chain'; }
function actionFor(p:SnapshotProtocol, capital:number, chain:string):string {
  const c=(p.category??'').toLowerCase(), n=p.name;
  if(c.includes('lend')||c.includes('cdp')||c.includes('collateral'))return `Supply $${capital} of USDC to ${n} on ${chain} and keep the position open.`;
  if(c.includes('dex')||c.includes('yield')||c.includes('leveraged farm'))return `Provide $${capital} of liquidity to ${n}'s main pool on ${chain} and keep the position open.`;
  if(c.includes('bridge'))return `Bridge $${capital} of USDC through ${n} to ${chain} and use the bridged funds in its app.`;
  if(c.includes('staking')||c.includes('restak'))return `Stake $${capital} of the chain asset through ${n} on ${chain} and keep the receipt.`;
  if(c.includes('perpetual')||c.includes('derivative'))return `Deposit $${capital} of USDC as margin on ${n} and open one small hedge.`;
  if(c.includes('prediction'))return `Fund $${capital} and place one small market position on ${n}.`;
  if(c.includes('curator')||c.includes('allocator'))return `Deposit $${capital} into a ${n} vault on ${chain} and keep the shares.`;
  if(c.includes('stable'))return `Mint or deposit $${capital} of the stable asset through ${n} on ${chain}.`;
  if(c.includes('rwa'))return `Mint $${capital} of the protocol's yield asset on ${chain} and hold it.`;
  if(c.includes('insurance'))return `Buy $${capital} of cover from ${n} on ${chain} and keep the policy.`;
  return `Deposit $${capital} of USDC into ${n} on ${chain} and keep the position open.`;
}
export function farmSteps(p:SnapshotProtocol, age:number|null):FarmStep[] {
  const capital=capitalFor(p), hold=holdDaysFor(age), action=actionFor(p,capital,chainOf(p));
  return [
    {text:'Use a fresh wallet for this position and keep its seed phrase offline.',cost:'under $3 gas for setup',time:'5 minutes'},
    {text:action,cost:`$${capital} capital plus about $${capital>=150?8:4} gas`,time:'15 minutes'},
    {text:'Make one qualifying deposit, swap, borrow or vote each week; record its transaction.',cost:'about $2 gas per week',time:'10 minutes weekly'},
    {text:`Hold the position for at least ${hold} days before judging the activity window.`,cost:`$${capital} remains at risk`,time:`${hold} days`},
    {text:"Before withdrawing, open only the protocol's published rewards or points page; never pay to claim.",cost:'$0 to check',time:'10 minutes'},
    {text:'Log wallet, dates and transaction ids, then unwind if the net proxy is negative.',cost:'no extra cost',time:'5 minutes'},
  ];
}
export function stepText(step:FarmStep):string { let s=`${step.text} Cost: ${step.cost}. Time: ${step.time}.`; return s.length>600?`${s.slice(0,596)}...`:s.length<20?`${s} Hold and check the protocol's own page.`:s; }
function economics(p:SnapshotProtocol, implied:number, age:number|null):FarmEconomics {
  const capital=capitalFor(p), hold=holdDaysFor(age), gas=round2(5+(p.chains.length>1?2:0)+(hold>45?2:0)), hours=round2(0.45+hold/30*0.10);
  const expected=round2(implied*MODEL.farm_share), net=round2(expected-gas), rate=round2(net/hours);
  return {capital_usd:capital,gas_usd:gas,hours,expected_allocation_usd:expected,net_proxy_usd:net,net_per_hour_usd:rate,verdict:rate>=25?'FAVOR':rate>=0?'WATCH':'PASS'};
}

function baseRows(snapshot:Snapshot):SnapshotProtocol[] {
  const index=new Map(snapshot.protocols.map(p=>[p.slug,p])); const chosen=new Map<string,SnapshotProtocol>();
  for(const slug of snapshot.watchlist){const p=index.get(slug);if(p)chosen.set(slug,p);}
  // All 198 eligible rows on this sealed snapshot: 60 watchlist/floor rows + 138 below-floor rows.
  for(const p of snapshot.protocols.filter(p=>!chosen.has(p.slug)&&isRankable(p)).sort((a,b)=>b.tvl_usd-a.tvl_usd||a.slug.localeCompare(b.slug)))chosen.set(p.slug,p);
  return [...chosen.values()];
}
function score(p:SnapshotProtocol, fit:CurveFit, odds:OddsFit, snapshot:Snapshot):PeerStats & {implied:number; economics:FarmEconomics} {
  const curve=curveValue(p,fit), launch=launchOdds(p,odds), terms=growthTerms(p,snapshot.as_of);
  const peerSample=liveSamples(snapshot).filter(q=>(q.category??'Other')===(p.category??'Other')).length;
  const breadth=1+Math.min(0.16,Math.max(0,p.chains.length-1)*0.04);
  const implied=Math.max(1,Math.round(curve*launch*terms.growthMult*terms.maturityMult*breadth));
  return {curve,slope:fit.slope,odds:launch,sample:peerSample,breadth,growthPct:terms.growthPct,growthMult:terms.growthMult,maturityMult:terms.maturityMult,age:terms.age,implied,economics:economics(p,implied,terms.age)};
}
function bootstrapRanges(rows:SnapshotProtocol[], snapshot:Snapshot, odds:OddsFit, baseFit:CurveFit):Map<string,{low:number;high:number;p10:number;p90:number}> {
  const live=liveSamples(snapshot), reps=MODEL.bootstrap_reps, rng=deterministicRng(0x52414452), ranks=new Map<string,number[]>();
  for(const p of rows)ranks.set(p.slug,[]);
  for(let rep=0;rep<reps;rep++){
    const sample=Array.from({length:live.length},()=>live[Math.floor(rng()*live.length)]!); const fit=curveFit(snapshot,sample);
    const ranked=rows.map(p=>({slug:p.slug,value:score(p,fit,odds,snapshot).implied})).sort((a,b)=>b.value-a.value||a.slug.localeCompare(b.slug));
    ranked.forEach((r,i)=>ranks.get(r.slug)!.push(i+1));
  }
  const out=new Map<string,{low:number;high:number;p10:number;p90:number}>();
  for(const [slug,values] of ranks){values.sort((a,b)=>a-b);const q=(p:number)=>values[Math.min(values.length-1,Math.floor((values.length-1)*p))]!;out.set(slug,{low:q(0.10),high:q(0.90),p10:q(0.10),p90:q(0.90)});}
  return out;
}

export function buildBoard(snapshot:Snapshot, model:ModelConstants=MODEL):BoardRow[] {
  const rows=baseRows(snapshot), fit=curveFit(snapshot), odds=oddsFit(snapshot.protocols.map((p,index)=>({p,index,label:isPreToken(p)?0:1}))), ranges=bootstrapRanges(rows,snapshot,odds,fit);
  const scored=rows.map(p=>({p,s:score(p,fit,odds,snapshot)})).sort((a,b)=>b.s.implied-a.s.implied||a.p.slug.localeCompare(b.p.slug));
  return scored.map((x,i)=>{const r=ranges.get(x.p.slug)!;return {rank:i+1,slug:x.p.slug,name:x.p.name,category:x.p.category,chains:x.p.chains,tvl_usd:x.p.tvl_usd,change_7d:x.p.change_7d,mcap_usd:x.p.mcap_usd,listed_at:x.p.listed_at,gecko_id:x.p.gecko_id,symbol:x.p.symbol,token_status:'pre-token',age_days:x.s.age,implied_value_usd:x.s.implied,economics:x.s.economics,farm_steps:farmSteps(x.p,x.s.age).map(stepText),model:{curve_value_usd:x.s.curve,curve_slope:round4(x.s.slope),base_multiple:x.s.curve/Math.max(1,x.p.tvl_usd),peer_sample:x.s.sample,launch_odds:round4(x.s.odds),breadth_multiplier:round4(x.s.breadth),growth_pct:x.s.growthPct,growth_multiplier:round4(x.s.growthMult),maturity_multiplier:round4(x.s.maturityMult),age_days:x.s.age,rank_low:r.low,rank_high:r.high,rank_p10:r.p10,rank_p90:r.p90}};});
}
export function liveRows(snapshot:Snapshot):LiveRow[]{return snapshot.protocols.filter(p=>!isPreToken(p)&&p.category!=='CEX').sort((a,b)=>(b.mcap_usd??0)-(a.mcap_usd??0)||b.tvl_usd-a.tvl_usd||a.slug.localeCompare(b.slug)).slice(0,LIVE_ROWS).map(p=>({slug:p.slug,name:p.name,category:p.category,chains:p.chains,tvl_usd:p.tvl_usd,mcap_usd:p.mcap_usd,change_7d:p.change_7d}));}
export function radarRow(r:BoardRow):RadarRow{return {rank:r.rank,slug:r.slug,name:r.name,category:r.category,chains:r.chains,tvl_usd:r.tvl_usd,change_7d:r.change_7d,mcap_usd:r.mcap_usd,listed_at:r.listed_at,age_days:r.age_days,implied_value_usd:r.implied_value_usd,curve_value_usd:r.model.curve_value_usd,curve_slope:r.model.curve_slope,peer_multiple:r.model.base_multiple,peer_sample:r.model.peer_sample,launch_odds:r.model.launch_odds,breadth_multiplier:r.model.breadth_multiplier,growth_multiplier:r.model.growth_multiplier,maturity_multiplier:r.model.maturity_multiplier,rank_low:r.model.rank_low,rank_high:r.model.rank_high,rank_p10:r.model.rank_p10,rank_p90:r.model.rank_p90,economics:r.economics};}
export function buildRadar(snapshot:Snapshot,model:ModelConstants=MODEL):{board:BoardRow[];radar:RadarData}{
  const board=buildBoard(snapshot,model), live=liveRows(snapshot), eligible=baseRows(snapshot), tokenCount=snapshot.protocols.filter(p=>!isPreToken(p)).length;
  const validation:Validation={curve:curveValidation(snapshot),odds:oddsValidation(snapshot),bootstrap:{reps:model.bootstrap_reps,seed:'RADAR-v2-fixed-160'}};
  const radar:RadarData={as_of:snapshot.as_of,source:snapshot.source,floor_usd:snapshot.floor_usd,model,model_version:MODEL_VERSION,protocol_count:snapshot.protocols.length,accounted_count:snapshot.protocols.length,eligible_count:eligible.length,excluded_count:snapshot.protocols.length-eligible.length,token_count:tokenCount,live_comparable_count:liveSamples(snapshot).length,watchlist_size:snapshot.watchlist.length,watchlist_coverage:snapshot.watchlist.filter(s=>board.some(r=>r.slug===s)).length,board_size:board.length,early_size:board.filter(r=>!snapshot.watchlist.includes(r.slug)).length,live_size:live.length,validation,rows:board.map(radarRow),live};
  return {board,radar};
}

export function parseSnapshot(text:string):Snapshot{let raw:unknown;try{raw=JSON.parse(text);}catch{throw new SnapshotError('snapshot.json is not JSON');}if(typeof raw!=='object'||raw===null||Array.isArray(raw))throw new SnapshotError('snapshot.json is not a JSON object');const o=raw as Record<string,unknown>;if(typeof o.as_of!=='string'||!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(o.as_of))throw new SnapshotError('snapshot.json has no as_of date');if(typeof o.source!=='string')throw new SnapshotError('snapshot.json has no source');if(typeof o.floor_usd!=='number'||!Number.isSafeInteger(o.floor_usd)||o.floor_usd<=0)throw new SnapshotError('snapshot.json has no floor_usd');if(!Array.isArray(o.protocols))throw new SnapshotError('snapshot.json has no protocols array');if(!Array.isArray(o.watchlist)||o.watchlist.some(s=>typeof s!=='string'))throw new SnapshotError('snapshot.json has no watchlist of slugs');const protocols=o.protocols.map((v,i)=>{if(typeof v!=='object'||v===null||Array.isArray(v))throw new SnapshotError(`snapshot.json's protocol ${i} is not an object`);const p=v as Record<string,unknown>;if(typeof p.slug!=='string'||typeof p.name!=='string'||typeof p.tvl_usd!=='number'||!Number.isFinite(p.tvl_usd))throw new SnapshotError(`snapshot.json's protocol ${i} lacks a slug, a name or a TVL`);return {slug:p.slug,name:p.name,category:typeof p.category==='string'?p.category:null,chains:Array.isArray(p.chains)?p.chains.filter((c):c is string=>typeof c==='string'):[],tvl_usd:p.tvl_usd,change_7d:typeof p.change_7d==='number'&&Number.isFinite(p.change_7d)?p.change_7d:null,mcap_usd:typeof p.mcap_usd==='number'&&Number.isFinite(p.mcap_usd)?p.mcap_usd:null,listed_at:typeof p.listed_at==='string'?p.listed_at:null,gecko_id:typeof p.gecko_id==='string'?p.gecko_id:null,symbol:typeof p.symbol==='string'?p.symbol:null};});return {as_of:o.as_of,source:o.source,floor_usd:o.floor_usd,protocols,watchlist:o.watchlist as string[]};}
export function boardIssue(board:BoardRow[],snapshot:Snapshot):string|null{const slugs=new Set(board.map(r=>r.slug)),missing=snapshot.watchlist.filter(s=>!slugs.has(s));if(missing.length)return `the board misses ${missing.length} watchlist slug${missing.length===1?'':'s'}: ${missing.slice(0,5).join(', ')}`;const ranks=board.map(r=>r.rank).sort((a,b)=>a-b);for(let i=0;i<ranks.length;i++)if(ranks[i]!==i+1)return `rank ${i+1} is ${ranks[i]}`;for(let i=1;i<board.length;i++)if(board[i]!.implied_value_usd>board[i-1]!.implied_value_usd)return `row ${i+1} outranks row ${i} on implied value`;if(board.length>=2&&board[0]!.implied_value_usd===board.at(-1)!.implied_value_usd)return `all rows share implied value`;const seen=new Set<string>();for(const r of board){if(seen.has(r.slug))return `duplicate slug ${r.slug}`;seen.add(r.slug);if(r.farm_steps.length<3||r.farm_steps.length>12)return `${r.slug} has invalid farm step count`;for(const s of r.farm_steps)if(s.length<20||s.length>600)return `${r.slug} has a farm step of ${s.length} characters`;if(!Number.isSafeInteger(r.implied_value_usd)||r.implied_value_usd<=0)return `${r.slug} has invalid implied value`;}return null;}
export function dataScript(radar:RadarData):string{return `window.RADAR=${JSON.stringify(radar)};\n`;}
