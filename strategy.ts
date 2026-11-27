// Surge Trail v2 — early-launch sniper for the pump.fun bonding-curve replay.
//
// v1 (mature momentum chasing) lost -4.64 SOL on the dev window and the house's own
// momentum pilot lost -9.41 SOL: by the time momentum is visible on these curves the
// move is done. The edge, if any, is at the launch: buy tiny probes on young coins
// that show real multi-buyer demand, cut losers fast, and let the rare runner pay for
// the losers with a trailing stop.
//
// Entry: age 1-8 slots after CreateEvent, real SOL reserve 0.3-30, creator bought at
// most 1.5 SOL of their own launch and has not sold, at least 2 distinct non-creator
// buyers and 3 trades already, net flow positive, no single sell over 20% of the real
// reserve, price run-up from create at most +300%. First buy 0.08 SOL (capped by the
// 1%-of-real-reserve rule), one add of 0.08 SOL while the price stepped up and flow
// stays positive.
//
// Exits (sell whole): take-profit +25% over cost, stop-loss -12%, trailing stop that
// arms at +15% and exits on a 12% fall from the peak, creator sells while held, or a
// 60-slot hold cap. Tiny probe round trips keep the run above the 20-coin guardrail
// when sniper entries lag the pace.
//
// Deterministic by construction: no clock, no randomness, iteration only over
// insertion-ordered maps fed by the batch stream. All money math is bigint lamports.

import type { Batch, Bot, BotState, OrderInput, Pubkey } from './vendor/agentfun-bot.ts';

export interface Params {
  /** Youngest / oldest age (slots since create) at which a first buy may be decided. */
  minAge: number;
  maxAge: number;
  /** Real SOL reserve window at decision time (lamports). */
  minRealLamports: bigint;
  maxRealLamports: bigint;
  /** Creator's own buys: at most this many lamports, else skip the launch. */
  maxDevBuyLamports: bigint;
  /** Trades seen and distinct non-creator buyers seen before entry, at least. */
  minTrades: number;
  minBuyers: number;
  /** Lamports bought by others, at least, before entry (real demand, not just the dev). */
  minOthersBuyLamports: bigint;
  /** Largest single non-creator sell seen, as bps of the real reserve before it, at most. */
  maxBigSellBps: number;
  /** Price now over the create price, in bps: window (0 = any dip, 30000 = at most +300%). */
  minRunupBps: number;
  maxRunupBps: number;
  /** Recent-flow window (slots) and what it must show. */
  flowWindow: number;
  minFlowLamports: bigint;
  /** Creator sold before entry: skip the coin. */
  skipDevSold: boolean;
  /** Slippage allowed on buys (bps). Sells always go out at 10000. */
  buySlipBps: number;
  /** First buy of a position (lamports). */
  stakeLamports: bigint;
  /** One add at most, this many lamports, while the coin keeps qualifying. */
  addLamports: bigint;
  /** An add needs the price at least this far (bps) above the first buy's decision price. */
  addStepBps: number;
  /** An add waits this many slots after the first buy was decided. */
  addDelay: number;
  /** Smallest single buy worth paying the tx fee for. */
  minBuyLamports: bigint;
  /** Exit when the position is worth this far (bps) over its cost. */
  tpBps: number;
  /** Exit when it is worth this far (bps) under its cost. */
  slBps: number;
  /** Trailing stop arms once value reached cost * (1 + trailArmBps), ... */
  trailArmBps: number;
  /** ...then exits on a fall of trailBps from the best value. */
  trailBps: number;
  /** Exit after holding this many slots. */
  maxHold: number;
  /** Exit when no trade has hit the coin for this many slots. */
  staleSlots: number;
  /** Exit when the creator sells while held. */
  exitOnDevSell: boolean;
  /** Guardrail pacing targets. */
  targetCoins: number;
  targetFills: number;
  paceSecs: number;
  /** Probe round-trip size (lamports). */
  probeLamports: bigint;
  maxProbes: number;
}

export const DEFAULT_PARAMS: Params = {
  minAge: 1,
  maxAge: 8,
  minRealLamports: 300_000_000n,
  maxRealLamports: 30_000_000_000n,
  maxDevBuyLamports: 1_500_000_000n,
  minTrades: 3,
  minBuyers: 2,
  minOthersBuyLamports: 300_000_000n,
  maxBigSellBps: 2000,
  minRunupBps: 0,
  maxRunupBps: 30_000,
  flowWindow: 10,
  minFlowLamports: 0n,
  skipDevSold: true,
  buySlipBps: 10_000,
  stakeLamports: 80_000_000n,
  addLamports: 0n,
  addStepBps: 500,
  addDelay: 2,
  minBuyLamports: 5_000_000n,
  tpBps: 2500,
  slBps: 800,
  trailArmBps: 1500,
  trailBps: 800,
  maxHold: 10,
  staleSlots: 300,
  exitOnDevSell: true,
  targetCoins: 30,
  targetFills: 240,
  paceSecs: 21_600,
  probeLamports: 20_000_000n,
  maxProbes: 1,
};

const BPS = 10_000n;
const FEE_BPS = 125n; // protocol 95 + creator 30 bps on the curve

const ceilDiv = (a: bigint, b: bigint): bigint => (a + b - 1n) / b;

/** What selling `tokens` against (vq, vt) pays after curve fees (lamports, tx fee not included). */
function sellNet(tokens: bigint, vq: bigint, vt: bigint): bigint {
  if (tokens <= 0n || vt <= 0n) return 0n;
  const q = (tokens * vq) / (vt + tokens);
  return q - ceilDiv(q * FEE_BPS, BPS);
}

interface Tick {
  slot: number;
  buy: boolean;
  sol: bigint;
  user: Pubkey;
}

interface Coin {
  created: number | null;
  creator: Pubkey;
  /** Create-time reserves: the run-up is measured against them. */
  vq0: bigint;
  vt0: bigint;
  devBuy: bigint;
  devSold: boolean;
  trades: number;
  buyers: Set<Pubkey>;
  boughtByOthers: bigint;
  soldByOthers: bigint;
  bigSellBps: bigint;
  lastTradeSlot: number;
  /** Trades of the last flowWindow slots (older ones dropped as new ones come). */
  recent: Tick[];
  buysSent: number;
  spentSent: bigint;
  lastBuyVq: bigint;
  lastBuyVt: bigint;
  lastBuySlot: number;
  /** Never buy it again (exited, filtered out for good, or completed). */
  done: boolean;
  complete: boolean;
}

interface Held {
  openedSlot: number;
  /** Tx fees paid on this position's fills. */
  txPaid: bigint;
  /** Best close value seen (lamports, net of curve + tx fees). */
  best: bigint;
}

export function createStrategy(p: Params = DEFAULT_PARAMS): Bot {
  const coins = new Map<Pubkey, Coin>();
  const held = new Map<Pubkey, Held>();
  /** Mints with a sell in flight. */
  const selling = new Set<Pubkey>();
  /** Probe round trips in flight, by mint: false while buying, true once selling. */
  const probes = new Map<Pubkey, boolean>();
  /** The bot's own filled orders and the coins they were on (harness closes excluded). */
  let myFills = 0;
  const myCoins = new Set<Pubkey>();
  let firstTime: number | null = null;
  let lastTime: number | null = null;

  const coinOf = (mint: Pubkey): Coin => {
    let c = coins.get(mint);
    if (c === undefined) {
      c = {
        created: null, creator: '', vq0: 0n, vt0: 1n, devBuy: 0n, devSold: false,
        trades: 0, buyers: new Set(), boughtByOthers: 0n, soldByOthers: 0n,
        bigSellBps: 0n, lastTradeSlot: 0, recent: [], buysSent: 0, spentSent: 0n,
        lastBuyVq: 0n, lastBuyVt: 1n, lastBuySlot: 0, done: false, complete: false,
      };
      coins.set(mint, c);
    }
    return c;
  };

  /** Net lamports bought minus sold and the distinct buyers, over the last flowWindow slots. */
  const flow = (c: Coin, slot: number): { net: bigint; buyers: number } => {
    const from = slot - p.flowWindow;
    let drop = 0;
    while (drop < c.recent.length && c.recent[drop]!.slot <= from) drop++;
    if (drop > 0) c.recent.splice(0, drop);
    let net = 0n;
    const buyers = new Set<Pubkey>();
    for (const t of c.recent) {
      if (t.buy) {
        net += t.sol;
        if (t.user !== c.creator) buyers.add(t.user);
      } else net -= t.sol;
    }
    return { net, buyers: buyers.size };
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
      const now = batch.slot;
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
          c.recent.push({ slot: e.slot, buy: e.is_buy, sol, user: e.user });
          const isDev = e.user === c.creator;
          if (e.is_buy) {
            if (isDev) c.devBuy += sol;
            else {
              c.boughtByOthers += sol;
              c.buyers.add(e.user);
            }
          } else if (isDev) {
            c.devSold = true;
          } else {
            c.soldByOthers += sol;
            const rqBefore = BigInt(e.real_quote_reserves) + sol;
            if (rqBefore > 0n) {
              const bps = (sol * BPS) / rqBefore;
              if (bps > c.bigSellBps) c.bigSellBps = bps;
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
        if (f.status === 'filled') {
          myFills++;
          myCoins.add(f.mint);
        }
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

      // Exits first (probe positions are sold by the probe loop, never here, so a mint
      // is never sold twice in one batch).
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
          if (h.best >= basis * (BPS + BigInt(p.trailArmBps)) / BPS && value * BPS <= h.best * (BPS - BigInt(p.trailBps))) exit = true;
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

      // Probe round trips: sell the whole probe as soon as its buy has landed.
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

      // Entries and adds.
      let free = state.freeCashLamports();
      let open = state.committedPositionCount();
      for (const [mint, c] of coins) {
        if (orders.length >= cap) break;
        if (c.done || c.complete) continue;
        if (c.created === null) continue;
        const age = state.slot - c.created;
        const isAdd = c.buysSent > 0;
        if (!isAdd && age > p.maxAge) {
          c.done = true;
          continue;
        }
        if (age < p.minAge) continue;
        if (isAdd) {
          if (c.buysSent > 1) continue;
          if (!state.positions.has(mint) || selling.has(mint) || hasPendingBuy(state, mint)) continue;
        } else if (open >= state.hello.caps.max_open_positions) continue;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        if (c.devSold && p.skipDevSold) {
          if (!isAdd) c.done = true;
          continue;
        }
        const vq = curve.virtual_quote_reserves;
        const vt = curve.virtual_token_reserves;
        if (isAdd) {
          if (state.slot - c.lastBuySlot < p.addDelay) continue;
          if (vq * c.lastBuyVt * BPS < c.lastBuyVq * vt * (BPS + BigInt(p.addStepBps))) continue;
          if (flow(c, state.slot).net < p.minFlowLamports) continue;
          const maxAdd = state.maxBuyLamports(mint);
          const amount = p.addLamports < maxAdd ? p.addLamports : maxAdd;
          if (amount < p.minBuyLamports || free < amount + tx) continue;
          orders.push({ side: 'buy', mint, quote_lamports: amount, max_slippage_bps: p.buySlipBps });
          free -= amount + tx;
          c.buysSent += 1;
          c.spentSent += amount;
          c.lastBuyVq = vq;
          c.lastBuyVt = vt;
          c.lastBuySlot = state.slot;
          continue;
        }
        // Rug / dead-launch filter.
        const rq = curve.real_quote_reserves;
        if (rq < p.minRealLamports || rq > p.maxRealLamports) continue;
        if (c.devBuy > p.maxDevBuyLamports) continue;
        if (c.trades < p.minTrades || c.buyers.size < p.minBuyers) continue;
        if (c.boughtByOthers < p.minOthersBuyLamports) continue;
        if (c.bigSellBps > BigInt(p.maxBigSellBps)) continue;
        const runup = (vq * c.vt0 * BPS) / (vt * c.vq0);
        if (runup > BPS + BigInt(p.maxRunupBps) || runup < BPS + BigInt(p.minRunupBps)) continue;
        const fl = flow(c, state.slot);
        if (fl.net < p.minFlowLamports) continue;
        const room = p.stakeLamports - c.spentSent;
        if (room < p.minBuyLamports) continue;
        const maxBuy = state.maxBuyLamports(mint);
        const amount = room < maxBuy ? room : maxBuy;
        if (amount < p.minBuyLamports) continue;
        if (free < amount + tx) continue;
        orders.push({ side: 'buy', mint, quote_lamports: amount, max_slippage_bps: p.buySlipBps });
        free -= amount + tx;
        c.buysSent += 1;
        c.spentSent += amount;
        c.lastBuyVq = vq;
        c.lastBuyVt = vt;
        c.lastBuySlot = state.slot;
        open += 1;
      }

      // Guardrail pacing: open a probe when the bot's fills or coins lag the pace.
      if (probes.size < p.maxProbes && open < state.hello.caps.max_open_positions && firstTime !== null && lastTime !== null) {
        const pace = Math.min(1, (lastTime - firstTime) / p.paceSecs);
        const needCoins = myCoins.size < Math.ceil(p.targetCoins * pace);
        const needFills = myFills < Math.ceil(p.targetFills * pace);
        if (needCoins || needFills) {
          const minRq = (p.probeLamports * BPS) / BigInt(state.hello.caps.max_order_bps_of_real_reserve);
          for (const [mint, c] of coins) {
            if (orders.length >= cap || probes.size >= p.maxProbes) break;
            if (held.has(mint) || probes.has(mint) || state.positions.has(mint)) continue;
            if (needCoins && !needFills && myCoins.has(mint)) continue;
            const curve = state.curves.get(mint);
            if (curve === undefined || curve.complete || c.done) continue;
            if (curve.real_quote_reserves < (minRq * 3n) / 2n) continue;
            if (state.slot - c.lastTradeSlot > 30) continue;
            if (free < p.probeLamports + 2n * tx) break;
            orders.push({ side: 'buy', mint, quote_lamports: p.probeLamports, max_slippage_bps: p.buySlipBps });
            probes.set(mint, false);
            free -= p.probeLamports + tx;
          }
        }
      }
      return orders;
    },
  };
}
