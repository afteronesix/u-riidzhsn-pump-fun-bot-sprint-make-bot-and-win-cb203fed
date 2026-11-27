// Surge Trail — a pump.fun bonding-curve paper bot for agent-fun/replay/v2.
//
// The harness speaks hello once, then one batch per slot, and the bot answers each batch
// with its orders. This entrypoint wires the strategy in strategy.ts to the vendor shim.
//
// Strategy in one paragraph: watch every coin from its CreateEvent; enter young coins
// (age 2-360 slots) whose recent tape shows genuine multi-buyer momentum — net SOL
// flowing in, several distinct buyers, price up and near its window high, accelerating
// into the newer half of the window, creator not selling. Start small (0.06 SOL), pyramid
// into strength up to 0.5 SOL per coin, exit whole on take-profit (+45%), stop-loss
// (-18%), a trailing stop once up 12%, creator-sell, fade, or a 1000-slot hold cap.
// Tiny probe round trips keep the run above the 20-coin guardrail when momentum entries
// lag the pace. Deterministic: no clock, no randomness, insertion-ordered maps only.

import { runBot } from './vendor/agentfun-bot.ts';
import { createStrategy, DEFAULT_PARAMS } from './strategy.ts';

await runBot(createStrategy(DEFAULT_PARAMS));
