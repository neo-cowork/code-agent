import { describe, expect, it } from 'vitest';
import { BudgetService, type TokenUsage } from '../../../../src/host/services/core/budgetService';
import { MODEL_PRICING_PER_1M } from '../../../../src/shared/constants';

/** Generated from BudgetService for N-MODELCAT-PRICE-TIERS / 2026-12 catalog refresh. */
const GOLDEN_PROVIDERS = [
  "openai",
  "openai",
  "openai",
  "openai",
  "openai",
  "openai",
  "openai",
  "openai",
  "openai",
  "openai",
  "openai",
  "claude",
  "claude",
  "claude",
  "claude",
  "claude",
  "claude",
  "claude",
  "gemini",
  "gemini",
  "gemini",
  "gemini",
  "gemini",
  "gemini",
  "gemini",
  "deepseek",
  "deepseek",
  "zhipu",
  "zhipu",
  "zhipu",
  "zhipu",
  "zhipu",
  "zhipu",
  "zhipu",
  "zhipu",
  "zhipu",
  "zhipu",
  "zhipu",
  "qwen",
  "qwen",
  "qwen",
  "qwen",
  "qwen",
  "qwen",
  "qwen",
  "moonshot",
  "moonshot",
  "moonshot",
  "minimax",
  "minimax",
  "minimax",
  "minimax",
  "longcat",
  "longcat",
  "xiaomi",
  "xiaomi",
  "xiaomi",
  "openrouter",
  "openrouter",
  "openrouter",
  "openrouter",
  "openrouter",
  "openrouter",
  "openrouter",
  "openrouter",
  "openrouter",
  "openrouter",
  "openrouter",
  "openrouter",
  "openrouter",
  "perplexity",
  "perplexity",
  "perplexity",
  "perplexity",
  "volcengine",
  "volcengine",
  "volcengine",
  "volcengine",
  "grok",
  "grok",
  "grok",
  "grok",
  "grok",
  "deepseek",
  "deepseek",
  "deepseek",
  "deepseek",
  "openai",
  "openai",
  "claude",
  "claude",
  "claude",
  "zhipu",
  "moonshot",
  "moonshot",
  "moonshot",
  "moonshot",
  "moonshot",
  "xiaomi",
  "xiaomi",
  "custom"
] as const;

const GOLDEN_USAGE_MATRIX = {
  "inputOutput": {
    "inputTokens": 100000,
    "outputTokens": 50000
  },
  "cacheRead": {
    "inputTokens": 100000,
    "outputTokens": 50000,
    "cacheReadTokens": 25000
  },
  "cacheCreation": {
    "inputTokens": 100000,
    "outputTokens": 50000,
    "cacheCreationTokens": 25000
  },
  "allFour": {
    "inputTokens": 100000,
    "outputTokens": 50000,
    "cacheReadTokens": 25000,
    "cacheCreationTokens": 10000
  },
  "zero": {
    "inputTokens": 0,
    "outputTokens": 0
  },
  "large": {
    "inputTokens": 1000000,
    "outputTokens": 500000,
    "cacheReadTokens": 1000000,
    "cacheCreationTokens": 500000
  }
} as const satisfies Record<string, Omit<TokenUsage, 'model' | 'provider' | 'timestamp'>>;

const GOLDEN_EXPECTED_COST_USD = [
  {
    "inputOutput": 0.7,
    "cacheRead": 0.7024999999999999,
    "cacheCreation": 0.7625,
    "allFour": 0.7274999999999999,
    "zero": 0,
    "large": 14.2
  },
  {
    "inputOutput": 2.8,
    "cacheRead": 2.8099999999999996,
    "cacheCreation": 3.05,
    "allFour": 2.9099999999999997,
    "zero": 0,
    "large": 56.8
  },
  {
    "inputOutput": 0.7,
    "cacheRead": 0.7024999999999999,
    "cacheCreation": 0.7625,
    "allFour": 0.7274999999999999,
    "zero": 0,
    "large": 14.2
  },
  {
    "inputOutput": 0.7,
    "cacheRead": 0.705,
    "cacheCreation": 0.7625,
    "allFour": 0.73,
    "zero": 0,
    "large": 14.4
  },
  {
    "inputOutput": 0.35,
    "cacheRead": 0.35124999999999995,
    "cacheCreation": 0.38125,
    "allFour": 0.36374999999999996,
    "zero": 0,
    "large": 7.1
  },
  {
    "inputOutput": 0.035,
    "cacheRead": 0.035250000000000004,
    "cacheCreation": 0.038125000000000006,
    "allFour": 0.036500000000000005,
    "zero": 0,
    "large": 0.72
  },
  {
    "inputOutput": 2,
    "cacheRead": 2.0125,
    "cacheCreation": 2.15625,
    "allFour": 2.075,
    "zero": 0,
    "large": 39.75
  },
  {
    "inputOutput": 12,
    "cacheRead": 12.075,
    "cacheCreation": 12.9375,
    "allFour": 12.45,
    "zero": 0,
    "large": 238.5
  },
  {
    "inputOutput": 1,
    "cacheRead": 1.00625,
    "cacheCreation": 1.078125,
    "allFour": 1.0375,
    "zero": 0,
    "large": 19.875
  },
  {
    "inputOutput": 0.30000000000000004,
    "cacheRead": 0.30187500000000006,
    "cacheCreation": 0.32343750000000004,
    "allFour": 0.3112500000000001,
    "zero": 0,
    "large": 3.54375
  },
  {
    "inputOutput": 0.8750000000000001,
    "cacheRead": 0.8793750000000001,
    "cacheCreation": 0.9296875000000001,
    "allFour": 0.9012500000000001,
    "zero": 0,
    "large": 10.01875
  },
  {
    "inputOutput": 1.4,
    "cacheRead": 1.4049999999999998,
    "cacheCreation": 1.525,
    "allFour": 1.4549999999999998,
    "zero": 0,
    "large": 16.7
  },
  {
    "inputOutput": 0.7,
    "cacheRead": 0.7024999999999999,
    "cacheCreation": 0.7625,
    "allFour": 0.7274999999999999,
    "zero": 0,
    "large": 8.35
  },
  {
    "inputOutput": 0.035,
    "cacheRead": 0.17625,
    "cacheCreation": 0.190625,
    "allFour": 0.1825,
    "zero": 0,
    "large": 2.1125
  },
  {
    "inputOutput": 2.8,
    "cacheRead": 2.8049999999999997,
    "cacheCreation": 3.05,
    "allFour": 2.905,
    "zero": 0,
    "large": 33.2
  },
  {
    "inputOutput": 1.75,
    "cacheRead": 1.7625,
    "cacheCreation": 1.90625,
    "allFour": 1.825,
    "zero": 0,
    "large": 21.125
  },
  {
    "inputOutput": 1.05,
    "cacheRead": 1.0575,
    "cacheCreation": 1.14375,
    "allFour": 1.0950000000000002,
    "zero": 0,
    "large": 12.675
  },
  {
    "inputOutput": 0.35,
    "cacheRead": 0.3525,
    "cacheCreation": 0.38125,
    "allFour": 0.365,
    "zero": 0,
    "large": 4.225
  },
  {
    "inputOutput": 0.525,
    "cacheRead": 0.526875,
    "cacheCreation": 0.571875,
    "allFour": 0.545625,
    "zero": 0,
    "large": 6.2625
  },
  {
    "inputOutput": 1.05,
    "cacheRead": 1.05375,
    "cacheCreation": 1.14375,
    "allFour": 1.09125,
    "zero": 0,
    "large": 12.525
  },
  {
    "inputOutput": 1.4,
    "cacheRead": 1.4049999999999998,
    "cacheCreation": 1.525,
    "allFour": 1.4549999999999998,
    "zero": 0,
    "large": 16.7
  },
  {
    "inputOutput": 0.2625,
    "cacheRead": 0.264375,
    "cacheCreation": 0.2859375,
    "allFour": 0.27375000000000005,
    "zero": 0,
    "large": 3.16875
  },
  {
    "inputOutput": 0.155,
    "cacheRead": 0.15575,
    "cacheCreation": 0.164375,
    "allFour": 0.1595,
    "zero": 0,
    "large": 1.7675
  },
  {
    "inputOutput": 0.8,
    "cacheRead": 0.805,
    "cacheCreation": 0.8625,
    "allFour": 0.8300000000000001,
    "zero": 0,
    "large": 15.9
  },
  {
    "inputOutput": 0.2,
    "cacheRead": 0.20125,
    "cacheCreation": 0.215625,
    "allFour": 0.20750000000000002,
    "zero": 0,
    "large": 2.3625
  },
  {
    "inputOutput": 0.045,
    "cacheRead": 0.045075,
    "cacheCreation": 0.049687499999999996,
    "allFour": 0.04695,
    "zero": 0,
    "large": 0.54675
  },
  {
    "inputOutput": 0.165,
    "cacheRead": 0.16555,
    "cacheCreation": 0.185625,
    "allFour": 0.1738,
    "zero": 0,
    "large": 2.0845
  },
  {
    "inputOutput": 0.32866900000000004,
    "cacheRead": 0.33613875000000004,
    "cacheCreation": 0.36601775000000003,
    "allFour": 0.35107825000000004,
    "zero": 0,
    "large": 4.3324549999999995
  },
  {
    "inputOutput": 0.268911,
    "cacheRead": 0.27376625,
    "cacheCreation": 0.2969225625,
    "allFour": 0.284970875,
    "zero": 0,
    "large": 3.4435512499999996
  },
  {
    "inputOutput": 0.1942135,
    "cacheRead": 0.1979485,
    "cacheCreation": 0.212887875,
    "allFour": 0.20541825,
    "zero": 0,
    "large": 2.4650225
  },
  {
    "inputOutput": 0.23903250000000004,
    "cacheRead": 0.24351425000000004,
    "cacheCreation": 0.26237562500000006,
    "allFour": 0.25285150000000006,
    "zero": 0,
    "large": 3.0364574999999996
  },
  {
    "inputOutput": 0.14939550000000001,
    "cacheRead": 0.1516365,
    "cacheCreation": 0.16340143750000002,
    "allFour": 0.157238875,
    "zero": 0,
    "large": 1.86371375
  },
  {
    "inputOutput": 0,
    "cacheRead": 0,
    "cacheCreation": 0,
    "allFour": 0,
    "zero": 0,
    "large": 0
  },
  {
    "inputOutput": 0.0298795,
    "cacheRead": 0.030253,
    "cacheCreation": 0.032213875,
    "allFour": 0.03118675,
    "zero": 0,
    "large": 0.3604225
  },
  {
    "inputOutput": 0,
    "cacheRead": 0,
    "cacheCreation": 0,
    "allFour": 0,
    "zero": 0,
    "large": 0
  },
  {
    "inputOutput": 0,
    "cacheRead": 0,
    "cacheCreation": 0,
    "allFour": 0,
    "zero": 0,
    "large": 0
  },
  {
    "inputOutput": 0.0373495,
    "cacheRead": 0.0380965,
    "cacheCreation": 0.04201825,
    "allFour": 0.039964,
    "zero": 0,
    "large": 0.49675
  },
  {
    "inputOutput": 0,
    "cacheRead": 0,
    "cacheCreation": 0,
    "allFour": 0,
    "zero": 0,
    "large": 0
  },
  {
    "inputOutput": 0.35330000000000006,
    "cacheRead": 0.3550750000000001,
    "cacheCreation": 0.3974750000000001,
    "allFour": 0.3727450000000001,
    "zero": 0,
    "large": 4.487500000000001
  },
  {
    "inputOutput": 0.5,
    "cacheRead": 0.50625,
    "cacheCreation": 0.5625,
    "allFour": 0.53125,
    "zero": 0,
    "large": 6.5
  },
  {
    "inputOutput": 0.08265,
    "cacheRead": 0.08405,
    "cacheCreation": 0.09125,
    "allFour": 0.08749,
    "zero": 0,
    "large": 3.1523822999999997
  },
  {
    "inputOutput": 0.2,
    "cacheRead": 0.20125,
    "cacheCreation": 0.215625,
    "allFour": 0.20750000000000002,
    "zero": 0,
    "large": 6.45
  },
  {
    "inputOutput": 0.030400000000000003,
    "cacheRead": 0.030750000000000003,
    "cacheCreation": 0.034825,
    "allFour": 0.03252,
    "zero": 0,
    "large": 0.4065
  },
  {
    "inputOutput": 0.0385,
    "cacheRead": 0.0389,
    "cacheCreation": 0.043187500000000004,
    "allFour": 0.040775,
    "zero": 0,
    "large": 0.49475
  },
  {
    "inputOutput": 0.024,
    "cacheRead": 0.024075,
    "cacheCreation": 0.025875000000000002,
    "allFour": 0.024825,
    "zero": 0,
    "large": 0.28049999999999997
  },
  {
    "inputOutput": 0.7,
    "cacheRead": 0.705,
    "cacheCreation": 0.75,
    "allFour": 0.725,
    "zero": 0,
    "large": 8.2
  },
  {
    "inputOutput": 1.4,
    "cacheRead": 1.4049999999999998,
    "cacheCreation": 1.5,
    "allFour": 1.4449999999999998,
    "zero": 0,
    "large": 16.2
  },
  {
    "inputOutput": 1.05,
    "cacheRead": 1.0575,
    "cacheCreation": 1.125,
    "allFour": 1.0875000000000001,
    "zero": 0,
    "large": 12.3
  },
  {
    "inputOutput": 0.23500000000000004,
    "cacheRead": 0.23625000000000004,
    "cacheCreation": 0.26000000000000006,
    "allFour": 0.24625000000000005,
    "zero": 0,
    "large": 2.9
  },
  {
    "inputOutput": 0.4700000000000001,
    "cacheRead": 0.4725000000000001,
    "cacheCreation": 0.5200000000000001,
    "allFour": 0.4925000000000001,
    "zero": 0,
    "large": 5.8
  },
  {
    "inputOutput": 0.09,
    "cacheRead": 0.0915,
    "cacheCreation": 0.09937499999999999,
    "allFour": 0.09525,
    "zero": 0,
    "large": 2.295
  },
  {
    "inputOutput": 0.045,
    "cacheRead": 0.045375,
    "cacheCreation": 0.049687499999999996,
    "allFour": 0.04725,
    "zero": 0,
    "large": 0.55875
  },
  {
    "inputOutput": 0.09,
    "cacheRead": 0.09015,
    "cacheCreation": 0.09937499999999999,
    "allFour": 0.0939,
    "zero": 0,
    "large": 1.0935
  },
  {
    "inputOutput": 0.09,
    "cacheRead": 0.09015,
    "cacheCreation": 0.09937499999999999,
    "allFour": 0.0939,
    "zero": 0,
    "large": 1.0935
  },
  {
    "inputOutput": 0,
    "cacheRead": 0,
    "cacheCreation": 0,
    "allFour": 0,
    "zero": 0,
    "large": 0
  },
  {
    "inputOutput": 0,
    "cacheRead": 0,
    "cacheCreation": 0,
    "allFour": 0,
    "zero": 0,
    "large": 0
  },
  {
    "inputOutput": 0,
    "cacheRead": 0,
    "cacheCreation": 0,
    "allFour": 0,
    "zero": 0,
    "large": 0
  },
  {
    "inputOutput": 1.4,
    "cacheRead": 1.4049999999999998,
    "cacheCreation": 1.525,
    "allFour": 1.4549999999999998,
    "zero": 0,
    "large": 16.7
  },
  {
    "inputOutput": 0.7,
    "cacheRead": 0.7024999999999999,
    "cacheCreation": 0.7625,
    "allFour": 0.7274999999999999,
    "zero": 0,
    "large": 8.35
  },
  {
    "inputOutput": 1.75,
    "cacheRead": 1.7625,
    "cacheCreation": 1.90625,
    "allFour": 1.825,
    "zero": 0,
    "large": 21.125
  },
  {
    "inputOutput": 1.05,
    "cacheRead": 1.0575,
    "cacheCreation": 1.14375,
    "allFour": 1.0950000000000002,
    "zero": 0,
    "large": 12.675
  },
  {
    "inputOutput": 0.7,
    "cacheRead": 0.7024999999999999,
    "cacheCreation": 0.7625,
    "allFour": 0.7274999999999999,
    "zero": 0,
    "large": 14.2
  },
  {
    "inputOutput": 2,
    "cacheRead": 2.0125,
    "cacheCreation": 2.15625,
    "allFour": 2.075,
    "zero": 0,
    "large": 39.75
  },
  {
    "inputOutput": 1,
    "cacheRead": 1.00625,
    "cacheCreation": 1.078125,
    "allFour": 1.0375,
    "zero": 0,
    "large": 19.875
  },
  {
    "inputOutput": 0.30000000000000004,
    "cacheRead": 0.30187500000000006,
    "cacheCreation": 0.32343750000000004,
    "allFour": 0.3112500000000001,
    "zero": 0,
    "large": 3.54375
  },
  {
    "inputOutput": 0.525,
    "cacheRead": 0.526875,
    "cacheCreation": 0.527083325,
    "allFour": 0.52770833,
    "zero": 0,
    "large": 5.3666665
  },
  {
    "inputOutput": 0.8,
    "cacheRead": 0.805,
    "cacheCreation": 0.8093750000000001,
    "allFour": 0.8087500000000001,
    "zero": 0,
    "large": 13.775
  },
  {
    "inputOutput": 0.2,
    "cacheRead": 0.20125,
    "cacheCreation": 0.202083325,
    "allFour": 0.20208333,
    "zero": 0,
    "large": 2.0916664999999997
  },
  {
    "inputOutput": 0.029,
    "cacheRead": 0.02945,
    "cacheCreation": 0.030562500000000003,
    "allFour": 0.030075,
    "zero": 0,
    "large": 0.33925
  },
  {
    "inputOutput": 0.1367366,
    "cacheRead": 0.14223660000000002,
    "cacheCreation": 0.15591210000000003,
    "allFour": 0.1499068,
    "zero": 0,
    "large": 1.970876
  },
  {
    "inputOutput": 1.05,
    "cacheRead": 1.0575,
    "cacheCreation": 1.14375,
    "allFour": 1.0950000000000002,
    "zero": 0,
    "large": 12.675
  },
  {
    "inputOutput": 0.15000000000000002,
    "cacheRead": 0.15250000000000002,
    "cacheCreation": 0.18125000000000002,
    "allFour": 0.16500000000000004,
    "zero": 0,
    "large": 2.225
  },
  {
    "inputOutput": 0.6000000000000001,
    "cacheRead": 0.6050000000000001,
    "cacheCreation": 0.6625000000000001,
    "allFour": 0.6300000000000001,
    "zero": 0,
    "large": 7.45
  },
  {
    "inputOutput": 0.6000000000000001,
    "cacheRead": 0.6050000000000001,
    "cacheCreation": 0.6625000000000001,
    "allFour": 0.6300000000000001,
    "zero": 0,
    "large": 7.45
  },
  {
    "inputOutput": 0.31440450000000003,
    "cacheRead": 0.318896,
    "cacheCreation": 0.34247637500000006,
    "allFour": 0.33012475,
    "zero": 0,
    "large": 3.8851424999999997
  },
  {
    "inputOutput": 0.15585550000000004,
    "cacheRead": 0.15808200000000003,
    "cacheCreation": 0.16977112500000002,
    "allFour": 0.16364825000000002,
    "zero": 0,
    "large": 1.9259275
  },
  {
    "inputOutput": 0.0321885,
    "cacheRead": 0.032787250000000004,
    "cacheCreation": 0.0359313125,
    "allFour": 0.034284375000000006,
    "zero": 0,
    "large": 0.42069125
  },
  {
    "inputOutput": 0.017812500000000002,
    "cacheRead": 0.017961,
    "cacheCreation": 0.018740312500000002,
    "allFour": 0.018332125,
    "zero": 0,
    "large": 0.20262125
  },
  {
    "inputOutput": 0.5,
    "cacheRead": 0.5125,
    "cacheCreation": 0.5625,
    "allFour": 0.5375,
    "zero": 0,
    "large": 13.5
  },
  {
    "inputOutput": 0.5,
    "cacheRead": 0.5125,
    "cacheCreation": 0.5625,
    "allFour": 0.5375,
    "zero": 0,
    "large": 13.5
  },
  {
    "inputOutput": 0.25,
    "cacheRead": 0.255,
    "cacheCreation": 0.2890625,
    "allFour": 0.270625,
    "zero": 0,
    "large": 6.9625
  },
  {
    "inputOutput": 0.25,
    "cacheRead": 0.255,
    "cacheCreation": 0.2890625,
    "allFour": 0.270625,
    "zero": 0,
    "large": 6.9625
  },
  {
    "inputOutput": 0.25,
    "cacheRead": 0.255,
    "cacheCreation": 0.2890625,
    "allFour": 0.270625,
    "zero": 0,
    "large": 6.9625
  },
  {
    "inputOutput": 0.045,
    "cacheRead": 0.045075,
    "cacheCreation": 0.049687499999999996,
    "allFour": 0.04695,
    "zero": 0,
    "large": 0.54675
  },
  {
    "inputOutput": 0.028000000000000004,
    "cacheRead": 0.028350000000000004,
    "cacheCreation": 0.032375,
    "allFour": 0.030100000000000005,
    "zero": 0,
    "large": 0.38150000000000006
  },
  {
    "inputOutput": 0.028000000000000004,
    "cacheRead": 0.028350000000000004,
    "cacheCreation": 0.032375,
    "allFour": 0.030100000000000005,
    "zero": 0,
    "large": 0.38150000000000006
  },
  {
    "inputOutput": 0.1645,
    "cacheRead": 0.165875,
    "cacheCreation": 0.1816875,
    "allFour": 0.17275,
    "zero": 0,
    "large": 2.04375
  },
  {
    "inputOutput": 0.75,
    "cacheRead": 0.78125,
    "cacheCreation": 0.828125,
    "allFour": 0.8125,
    "zero": 0,
    "large": 10.3125
  },
  {
    "inputOutput": 0.045,
    "cacheRead": 0.046875,
    "cacheCreation": 0.049687499999999996,
    "allFour": 0.04875,
    "zero": 0,
    "large": 0.6187499999999999
  },
  {
    "inputOutput": 1.05,
    "cacheRead": 1.0575,
    "cacheCreation": 1.14375,
    "allFour": 1.0950000000000002,
    "zero": 0,
    "large": 12.675
  },
  {
    "inputOutput": 1.05,
    "cacheRead": 1.0575,
    "cacheCreation": 1.14375,
    "allFour": 1.0950000000000002,
    "zero": 0,
    "large": 12.675
  },
  {
    "inputOutput": 0.0875,
    "cacheRead": 0.088125,
    "cacheCreation": 0.0953125,
    "allFour": 0.09125,
    "zero": 0,
    "large": 1.05625
  },
  {
    "inputOutput": 0.0075000000000000015,
    "cacheRead": 0.007625000000000002,
    "cacheCreation": 0.009062500000000001,
    "allFour": 0.008250000000000002,
    "zero": 0,
    "large": 0.11125000000000002
  },
  {
    "inputOutput": 0.29500000000000004,
    "cacheRead": 0.29900000000000004,
    "cacheCreation": 0.3246875,
    "allFour": 0.31087500000000007,
    "zero": 0,
    "large": 3.7037500000000003
  },
  {
    "inputOutput": 0,
    "cacheRead": 0,
    "cacheCreation": 0,
    "allFour": 0,
    "zero": 0,
    "large": 0
  },
  {
    "inputOutput": 0.018000000000000002,
    "cacheRead": 0.018300000000000004,
    "cacheCreation": 0.021750000000000002,
    "allFour": 0.019800000000000005,
    "zero": 0,
    "large": 0.267
  },
  {
    "inputOutput": 0.036000000000000004,
    "cacheRead": 0.03660000000000001,
    "cacheCreation": 0.043500000000000004,
    "allFour": 0.03960000000000001,
    "zero": 0,
    "large": 0.534
  },
  {
    "inputOutput": 0.09,
    "cacheRead": 0.0915,
    "cacheCreation": 0.10875,
    "allFour": 0.099,
    "zero": 0,
    "large": 1.335
  },
  {
    "inputOutput": 0,
    "cacheRead": 0,
    "cacheCreation": 0,
    "allFour": 0,
    "zero": 0,
    "large": 0
  },
  {
    "inputOutput": 0,
    "cacheRead": 0,
    "cacheCreation": 0,
    "allFour": 0,
    "zero": 0,
    "large": 0
  },
  {
    "inputOutput": 0.25,
    "cacheRead": 0.2525,
    "cacheCreation": 0.28125,
    "allFour": 0.265,
    "zero": 0,
    "large": 3.225
  }
] as const;

describe('pricing golden baseline (N-MODELCAT-PRICE-TIERS)', () => {
  it('preserves the unchanged cost for every catalogue key and usage row', () => {
    const catalogueModels = Object.keys(MODEL_PRICING_PER_1M);
    expect(GOLDEN_PROVIDERS).toHaveLength(catalogueModels.length);
    expect(GOLDEN_EXPECTED_COST_USD).toHaveLength(catalogueModels.length);

    for (const [index, model] of catalogueModels.entries()) {
      for (const [row, usage] of Object.entries(GOLDEN_USAGE_MATRIX)) {
        const service = new BudgetService({ enabled: true, maxBudget: 1_000_000, resetPeriodHours: 24 });
        service.recordUsage({
          ...usage,
          model,
          provider: GOLDEN_PROVIDERS[index],
          timestamp: 1,
        });
        const expectedCost = (GOLDEN_EXPECTED_COST_USD[index] as Record<string, number>)[row];
        expect(service.getCurrentCost()).toBe(expectedCost);
      }
    }
  });
});
