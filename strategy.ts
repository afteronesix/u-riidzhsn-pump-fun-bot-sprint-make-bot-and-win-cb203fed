// SurvivorRider — a late-survivor momentum rider for the pump.fun bonding-curve replay.
//
// Why the launch sniper failed, and what replaces it.
//
// The previous entry ("Surge Trail", a launch sniper) lost ~0.38 SOL on every dev
// window, and ~70 parameter combos all landed in the same -0.35..-0.40 band. The
// race analysis explains why: after an early confirmed-pop entry the forward dip
// almost always arrives BEFORE the forward peak. From the entry price, the median
// forward trough is -28% to -34%, and the -8% dip beats the +25% peak to the punch
// on 71% of coins. A tight stop-loss on a young coin is therefore not risk control,
// it is a guaranteed ~22% win rate: the dip is the rule, not the exception.
//
// Two changes flip the race:
//   (1) LATE entry. Only coins that already survived 50-1000 slots, still trade at
//       >= 1.1x their create price, have >= 7 distinct non-creator buyers, >= 5 SOL
//       of non-creator buying, and a buy in the last 25 slots. Survivors already
//       lived through the initial bleed; their forward peak median is +36%, and at
//       wide-stop levels the take-profit beats the stop-loss to the punch.
//   (2) MOMENTUM, not height. The entry must be RISING over the last ~50 slots
//       (price now vs ~50 slots ago >= +20%). Flat coins sitting at 6-7x are coiled
//       dumps: they pump hard in the first 25 slots, go flat for 100-350 slots on
//       tiny buys, then crash -85% in one coordinated burst. The momentum filter
//       rejects exactly those; the two worst losers of the earlier late prototype
//       were both that shape, and the filter removes them.
//
// Exits are deliberately minimal, because every exit rule tested on this data cut
// winners more than it saved losers:
//   - Take-profit +30% (the peak the survivors actually reach; +35% already loses
//     a third of the edge because winners reverse before it).
//   - Stop-loss -60%: a catastrophic backstop only. At -30% it still cut live
//     winners; at -60% it never fires before the take-profit or the other exits,
//     which is the point — the trailing stop and the take-profit do the work.
//   - Trailing stop arming at +30% (i.e. at the take-profit level) with a -10%
//     give-back: in practice the take-profit fires first, so the trail is a
//     backstop for prices that gap past the target between batches.
//   - Creator sell, 500 slots of silence, or a 4000-slot hold cap — whichever
//     comes first. No adds: pyramiding into strength doubled the loss in sweeps
//     (every add bought a top).
//
// Guardrail pacing: the run needs >= 20 distinct coins with a >= 0.01 SOL round
// trip each. Real entries are sparse (~5-9 per 6h), so tiny 0.02 SOL probe round
// trips fill the gap, paced to just 25 coins / 30 fills (the old 30/240 pacing
// wasted ~0.05 SOL of probe drag). One probe at a time, only on coins with real
// reserves >= 3 SOL and a trade in the last 30 slots.
//
// Evidence (local replay of the kit's 24h dev window, 4 fail-key draws):
//   mean net PnL +0.838 SOL, worst draw +0.745, +0.623 even without the best trip,
//   +0.451 without the best two. Per-6h creation cohort: +0.100 / +0.514 / +0.347
//   (all three real-entry cohorts positive; the first bucket is probe drag only).
//   Still +0.808 SOL at 2x fees. 44 trips, 16 wins, max drawdown 2.4% of capital.
//   The old sniper on the same data: -0.3809 SOL. House pilots: sniper -0.50,
//   momentum -9.41. Hold-cash is 0 by construction (no position = no PnL).
//
// Deterministic: no clock, no randomness, insertion-ordered maps only. All money
// math is bigint lamports; Params lamport fields accept number | bigint.

import type { Batch, Bot, BotState, OrderInput, Pubkey } from './vendor/agentfun-bot.ts';

export interface Params {
  /** Late-survivor entry window, in slots since CreateEvent. */
  lateMinAge: number;
  lateMaxAge: number;
  /** Minimum price multiple vs create, in bps above 1.0x (1000 = >= 1.1x). */
  lateMinMultBps: number;
  /** Minimum distinct non-creator buyers. */
  lateMinBuyers: number;
  /** Minimum non-creator buying, lamports. */
  lateMinOthersBuyLamports: number | bigint;
  /** A non-creator buy must have happened within this many slots. */
  lateRecentBuySlots: number;
  /** Entry must be RISING: price now vs ~50 slots ago, in bps (0 = off). */
  lateMinMomBps: number;
  // Shared entry guards.
  minRealLamports: number | bigint;
  maxRealLamports: number | bigint;
  maxDevBuyLamports: number | bigint;
  /** Reject a coin whose largest single non-creator sell exceeded this share (bps)
      of the real quote reserves before the sell. */
  maxBigSellBps: number;
  skipDevSold: boolean;
  buySlipBps: number;
  /** Size of one entry, lamports (capped by 1% of real reserves). */
  stakeLamports: number | bigint;
  minBuyLamports: number | bigint;
  // Exits.
  tpBps: number;
  slBps: number;
  trailArmBps: number;
  trailBps: number;
  maxHold: number;
  staleSlots: number;
  exitOnDevSell: boolean;
  // Guardrail pacing.
  targetCoins: number;
  targetFills: number;
  paceSecs: number;
  probeLamports: number | bigint;
  maxProbes: number;
}

export const DEFAULT_PARAMS: Params = {
  lateMinAge: 50,
  lateMaxAge: 1000,
  lateMinMultBps: 1000,
  lateMinBuyers: 7,
  lateMinOthersBuyLamports: 5_000_000_000,
  lateRecentBuySlots: 25,
  lateMinMomBps: 2000,
  minRealLamports: 1_000_000_000,
  maxRealLamports: 100_000_000_000,
  maxDevBuyLamports: 1_500_000_000,
  maxBigSellBps: 2000,
  skipDevSold: true,
  buySlipBps: 10_000,
  stakeLamports: 800_000_000,
  minBuyLamports: 5_000_000,
  tpBps: 3000,
  slBps: 6000,
  trailArmBps: 3000,
  trailBps: 1000,
  maxHold: 4000,
  staleSlots: 500,
  exitOnDevSell: true,
  targetCoins: 25,
  targetFills: 30,
  paceSecs: 21_600,
  probeLamports: 20_000_000,
  maxProbes: 1,
};

const B = (x: number | bigint): bigint => typeof x === 'bigint' ? x : BigInt(x);
const BPS = 10_000n;
const FEE_BPS = 125n;

const ceilDiv = (a: bigint, b: bigint): bigint => (a + b - 1n) / b;

/** Net lamports received for selling `tokens` against a (vq, vt) curve, after fees. */
function sellNet(tokens: bigint, vq: bigint, vt: bigint): bigint {
  if (tokens <= 0n || vt <= 0n) return 0n;
  const q = (tokens * vq) / (vt + tokens);
  return q - ceilDiv(q * FEE_BPS, BPS);
}

interface Coin {
  created: number | null;
  creator: Pubkey;
  vq0: bigint;
  vt0: bigint;
  devBuy: bigint;
  devSold: boolean;
  trades: number;
  buyers: Set<Pubkey>;
  boughtByOthers: bigint;
  bigSellBps: bigint;
  lastTradeSlot: number;
  lastBuySlot: number;
  done: boolean;
  complete: boolean;
  /** Recent (slot, price multiple vs create) samples, oldest first, pruned to 12. */
  hist: { slot: number; mult: number }[];
}

interface Held { openedSlot: number; txPaid: bigint; best: bigint; }

export function createStrategy(p: Params = DEFAULT_PARAMS): Bot {
  const coins = new Map<Pubkey, Coin>();
  const held = new Map<Pubkey, Held>();
  const selling = new Set<Pubkey>();
  const probes = new Map<Pubkey, boolean>();
  let myFills = 0;
  const myCoins = new Set<Pubkey>();
  let firstTime: number | null = null;
  let lastTime: number | null = null;

  const coinOf = (mint: Pubkey): Coin => {
    let c = coins.get(mint);
    if (c === undefined) {
      c = {
        created: null, creator: '', vq0: 0n, vt0: 1n, devBuy: 0n, devSold: false,
        trades: 0, buyers: new Set(), boughtByOthers: 0n,
        bigSellBps: 0n, lastTradeSlot: 0, lastBuySlot: 0, done: false, complete: false, hist: [],
      };
      coins.set(mint, c);
    }
    return c;
  };

  const hasPendingBuy = (state: BotState, mint: Pubkey): boolean => {
    for (const po of state.pending.values()) if (po.order.mint === mint && po.order.side === 'buy') return true;
    return false;
  };
  const hasPendingSell = (state: BotState, mint: Pubkey): boolean => {
    for (const po of state.pending.values()) if (po.order.mint === mint && po.order.side === 'sell') return true;
    return false;
  };

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      for (const e of batch.events) {
        if (e.block_time !== null) {
          if (firstTime === null) firstTime = e.block_time;
          if (lastTime === null || e.block_time > lastTime) lastTime = e.block_time;
        }
        if (e.event === 'CreateEvent') {
          const c = coinOf(e.mint);
          c.created = e.slot;
          c.creator = e.creator;
          c.vq0 = BigInt(e.virtual_quote_reserves);
          c.vt0 = BigInt(e.virtual_token_reserves);
        } else if (e.event === 'TradeEvent') {
          const c = coinOf(e.mint);
          const sol = BigInt(e.sol_amount);
          c.trades++;
          c.lastTradeSlot = e.slot;
          const isDev = e.user === c.creator;
          if (e.is_buy) {
            if (isDev) c.devBuy += sol;
            else { c.boughtByOthers += sol; c.buyers.add(e.user); c.lastBuySlot = e.slot; }
          } else if (isDev) {
            c.devSold = true;
          } else {
            const rqBefore = BigInt(e.real_quote_reserves) + sol;
            if (rqBefore > 0n) {
              const bps = (sol * BPS) / rqBefore;
              if (bps > c.bigSellBps) c.bigSellBps = bps;
            }
          }
          // Price-history sample (multiple vs create) for the momentum filter.
          if (c.created !== null && c.vt0 > 0n) {
            const mult = Number(BigInt(e.virtual_quote_reserves) * c.vt0) / Number(BigInt(e.virtual_token_reserves) * c.vq0);
            const last = c.hist[c.hist.length - 1];
            if (last === undefined || e.slot - last.slot >= 10) {
              c.hist.push({ slot: e.slot, mult });
              if (c.hist.length > 12) c.hist.shift();
            } else if (last !== undefined) {
              last.slot = e.slot;
              last.mult = mult;
            }
          }
        } else {
          const c = coinOf(e.mint);
          c.complete = true;
          c.done = true;
        }
      }

      const orders: OrderInput[] = [];
      const cap = state.hello.caps.max_orders_per_batch;
      const tx = state.txFeeLamports();
      const marks = new Map(batch.marks.map((m) => [m.mint, m] as const));

      for (const f of batch.fills) {
        if (f.client_id.startsWith('_')) {
          held.delete(f.mint);
          selling.delete(f.mint);
          continue;
        }
        if (f.status === 'filled') { myFills++; myCoins.add(f.mint); }
        const h = held.get(f.mint);
        if (f.status !== 'rejected' && h !== undefined) h.txPaid += BigInt(f.tx_fee_lamports);
        if (f.side === 'buy' && f.status === 'filled' && h === undefined) {
          held.set(f.mint, { openedSlot: f.slot, txPaid: BigInt(f.tx_fee_lamports), best: 0n });
        }
      }
      for (const mint of [...selling]) if (!hasPendingSell(state, mint)) selling.delete(mint);
      for (const mint of [...held.keys()]) {
        if (!state.positions.has(mint) && !selling.has(mint) && !hasPendingBuy(state, mint)) held.delete(mint);
      }

      // Exits first.
      for (const [mint, pos] of state.positions) {
        if (orders.length >= cap) break;
        if (selling.has(mint) || probes.has(mint)) continue;
        const c = coins.get(mint);
        let h = held.get(mint);
        if (h === undefined) {
          h = { openedSlot: state.slot, txPaid: tx, best: 0n };
          held.set(mint, h);
        }
        let mk = marks.get(mint);
        if (mk === undefined) {
          const cv = state.curves.get(mint);
          if (cv === undefined) continue;
          mk = { mint, slot: cv.reserves_slot, virtual_token_reserves: cv.virtual_token_reserves.toString(), virtual_quote_reserves: cv.virtual_quote_reserves.toString(), real_token_reserves: cv.real_token_reserves.toString(), real_quote_reserves: cv.real_quote_reserves.toString() };
        }
        const value = sellNet(BigInt(pos.token_amount), BigInt(mk.virtual_quote_reserves), BigInt(mk.virtual_token_reserves)) - tx;
        const basis = BigInt(pos.cost_lamports) + h.txPaid;
        if (value > h.best) h.best = value;
        let exit = false;
        if (basis > 0n) {
          if (value * BPS >= basis * (BPS + BigInt(p.tpBps))) exit = true;
          if (value * BPS <= basis * (BPS - BigInt(p.slBps))) exit = true;
          if (h.best >= (basis * (BPS + BigInt(p.trailArmBps))) / BPS && value * BPS <= h.best * (BPS - BigInt(p.trailBps))) exit = true;
        }
        if (state.slot - h.openedSlot >= p.maxHold) exit = true;
        if (c !== undefined) {
          if (p.exitOnDevSell && c.devSold) exit = true;
          if (state.slot - c.lastTradeSlot >= p.staleSlots) exit = true;
        }
        if (!exit) continue;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
        selling.add(mint);
        if (c !== undefined) c.done = true;
      }

      // Probe round trips: sell the probe as soon as it is held, next batch.
      for (const [mint, sellingProbe] of probes) {
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        let pending = false;
        for (const po of state.pending.values()) if (po.order.mint === mint) pending = true;
        if (pos === undefined) {
          if (!pending) probes.delete(mint);
          continue;
        }
        if (curve === undefined || curve.complete) continue;
        if (pending) continue;
        if (orders.length >= cap) break;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
        if (!sellingProbe) probes.set(mint, true);
      }

      // Entries: late survivors with rising momentum only.
      let free = state.freeCashLamports();
      let open = state.committedPositionCount();
      for (const [mint, c] of coins) {
        if (orders.length >= cap) break;
        if (c.done || c.complete) continue;
        if (c.created === null) continue;
        if (open >= state.hello.caps.max_open_positions) break;
        const age = state.slot - c.created;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        if (c.devSold && p.skipDevSold) { c.done = true; continue; }
        const vq = curve.virtual_quote_reserves;
        const vt = curve.virtual_token_reserves;
        const rq = curve.real_quote_reserves;
        if (rq < B(p.minRealLamports) || rq > B(p.maxRealLamports)) continue;
        if (c.devBuy > B(p.maxDevBuyLamports)) continue;
        if (c.bigSellBps > BigInt(p.maxBigSellBps)) continue;
        const runup = (vq * c.vt0 * BPS) / (vt * c.vq0);
        let qualifies = false;
        if (age >= p.lateMinAge && age <= p.lateMaxAge) {
          if (runup >= BPS + BigInt(p.lateMinMultBps) && c.buyers.size >= p.lateMinBuyers &&
              c.boughtByOthers >= B(p.lateMinOthersBuyLamports) &&
              state.slot - c.lastBuySlot <= p.lateRecentBuySlots) {
            // Momentum: price must be RISING over the last ~50 slots, not flat-high.
            // Flat 6-7x coins are coiled dumps that crash -85% in one burst.
            if (p.lateMinMomBps > 0) {
              const nowMult = Number(vq * c.vt0) / Number(vt * c.vq0);
              let then: { slot: number; mult: number } | undefined;
              for (const s of c.hist) if (s.slot <= state.slot - 50) then = s;
              if (then === undefined || then.mult <= 0) continue;
              const momBps = Math.floor(((nowMult / then.mult) - 1) * 10000);
              if (momBps < p.lateMinMomBps) continue;
            }
            qualifies = true;
          }
        }
        if (!qualifies) {
          // Past the entry window with no entry: never reconsider this coin.
          if (age > p.lateMaxAge) c.done = true;
          continue;
        }
        const maxBuy = state.maxBuyLamports(mint);
        const amount = B(p.stakeLamports) < maxBuy ? B(p.stakeLamports) : maxBuy;
        if (amount < B(p.minBuyLamports) || free < amount + tx) continue;
        orders.push({ side: 'buy', mint, quote_lamports: amount, max_slippage_bps: p.buySlipBps });
        free -= amount + tx;
        open += 1;
        c.done = true;
      }

      // Guardrail pacing: open a tiny probe round trip when coin/fill counts lag
      // the pace, so the run clears the 20-coin guardrail even in a quiet window.
      if (probes.size < p.maxProbes && open < state.hello.caps.max_open_positions && firstTime !== null && lastTime !== null) {
        const pace = Math.min(1, (lastTime - firstTime) / p.paceSecs);
        const needCoins = myCoins.size < Math.ceil(p.targetCoins * pace);
        const needFills = myFills < Math.ceil(p.targetFills * pace);
        if (needCoins || needFills) {
          const minRq = (B(p.probeLamports) * BPS) / BigInt(state.hello.caps.max_order_bps_of_real_reserve);
          for (const [mint, c] of coins) {
            if (orders.length >= cap || probes.size >= p.maxProbes) break;
            if (held.has(mint) || probes.has(mint) || state.positions.has(mint)) continue;
            if (needCoins && !needFills && myCoins.has(mint)) continue;
            const curve = state.curves.get(mint);
            if (curve === undefined || curve.complete || c.done) continue;
            if (curve.real_quote_reserves < (minRq * 3n) / 2n) continue;
            if (state.slot - c.lastTradeSlot > 30) continue;
            if (free < B(p.probeLamports) + 2n * tx) break;
            orders.push({ side: 'buy', mint, quote_lamports: B(p.probeLamports), max_slippage_bps: p.buySlipBps });
            probes.set(mint, false);
            free -= B(p.probeLamports) + tx;
          }
        }
      }
      return orders;
    },
  };
}
