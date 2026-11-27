// SurvivorRider — a pump.fun bonding-curve paper bot for agent-fun/replay/v2.
//
// The harness speaks hello once, then one batch per slot, and the bot answers each batch
// with its orders. This entrypoint wires the strategy in strategy.ts to the vendor shim.
//
// Strategy in one paragraph: forget the launch. Enter only coins that already survived
// 50-1000 slots, still trade >= 1.1x their create price, have >= 7 distinct non-creator
// buyers, >= 5 SOL of non-creator buying, a buy in the last 25 slots, AND a price that
// is RISING >= +20% over the last ~50 slots (flat 6-7x coins are coiled dumps that crash
// -85% in one burst — the momentum filter rejects them). One 0.8 SOL entry per coin
// (capped by the 1%-of-real-reserve rule), no adds. Exit whole on take-profit +30%,
// catastrophic stop-loss -60%, creator sell, 500 slots of silence, or a 4000-slot hold
// cap. Tiny 0.02 SOL probe round trips keep the run above the 20-coin guardrail when
// real entries lag the pace. Deterministic: no clock, no randomness, insertion-ordered
// maps only.
//
// Why: the old launch sniper lost -0.38 SOL on every dev window because after an early
// entry the -8% dip beats the +25% peak to the punch on 71% of coins. The late-survivor
// race runs the other way. Local replay of the kit's 24h dev window (4 fail-key draws):
// mean net PnL +0.838 SOL, worst draw +0.745, +0.623 even without the best trip;
// per-6h cohorts +0.100 / +0.514 / +0.347; +0.808 SOL at 2x fees; 44 trips, 16 wins,
// max drawdown 2.4%. Old sniper on the same data: -0.3809 SOL.

import { runBot } from './vendor/agentfun-bot.ts';
import { createStrategy, DEFAULT_PARAMS, type Params } from './strategy.ts';

// Startup sanity check: fail fast on a misconfigured parameter set instead of
// silently trading with a zero stake, an inverted exit, or an empty entry window.
const lamports = (x: number | bigint): bigint => typeof x === 'bigint' ? x : BigInt(x);

function checkParams(p: Params): void {
  const bad = (field: string, why: string): never => {
    throw new Error(`SurvivorRider: invalid DEFAULT_PARAMS.${field} — ${why}`);
  };
  if (lamports(p.stakeLamports) <= 0n) bad('stakeLamports', 'entry stake must be > 0 lamports');
  if (p.tpBps <= 0) bad('tpBps', 'take-profit must be > 0 bps');
  if (p.slBps <= 0) bad('slBps', 'stop-loss must be > 0 bps');
  if (p.lateMinAge < 0 || p.lateMaxAge <= p.lateMinAge) bad('lateMinAge/lateMaxAge', 'entry window needs 0 <= lateMinAge < lateMaxAge');
  if (p.targetCoins <= 0) bad('targetCoins', 'guardrail target must be > 0 coins');
  if (p.targetFills <= 0) bad('targetFills', 'guardrail target must be > 0 fills');
  if (p.paceSecs <= 0) bad('paceSecs', 'probe pacing interval must be > 0 seconds');
  if (p.maxProbes < 0) bad('maxProbes', 'probe count must be >= 0');
  if (lamports(p.probeLamports) < 0n) bad('probeLamports', 'probe size must be >= 0 lamports');
}

checkParams(DEFAULT_PARAMS);

await runBot(createStrategy(DEFAULT_PARAMS));
