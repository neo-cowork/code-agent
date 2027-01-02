import { describe, expect, it } from 'vitest';
import { BudgetService, type TokenUsage } from '../../../../src/host/services/core/budgetService';
import { MODEL_PRICING_PER_1M } from '../../../../src/shared/constants';

/** Generated from BudgetService for N-MODELCAT-PRICE-TIERS / 2026-12 catalog refresh. */
const GOLDEN_PROVIDERS = [
  "openai", "openai", "openai", "openai", "openai", "openai",
  "openai", "openai", "openai", "openai", "openai", "openai",
  "openai", "claude", "claude", "claude", "claude", "claude",
  "claude", "claude", "gemini", "gemini", "gemini", "gemini", "gemini",
  "gemini", "gemini", "gemini", "deepseek", "deepseek", "zhipu",
  "zhipu", "zhipu", "zhipu", "zhipu", "zhipu", "zhipu",
  "zhipu", "zhipu", "zhipu", "zhipu", "qwen", "qwen",
  "qwen", "qwen", "qwen", "qwen", "qwen", "qwen",
  "qwen", "qwen", "qwen", "moonshot", "moonshot", "moonshot",
  "moonshot", "moonshot", "moonshot", "minimax", "minimax", "minimax",
  "minimax", "longcat", "longcat", "xiaomi", "xiaomi", "xiaomi",
  "openrouter", "openrouter", "openrouter", "openrouter", "openrouter", "openrouter",
  "openrouter", "openrouter", "openrouter", "openrouter", "openrouter", "openrouter", "openrouter",
  "openrouter", "perplexity", "perplexity", "perplexity", "perplexity", "volcengine",
  "volcengine", "volcengine", "volcengine", "volcengine", "volcengine", "volcengine", "volcengine",
  "volcengine", "grok", "grok", "grok", "grok", "grok",
  "deepseek", "deepseek", "deepseek", "deepseek", "openai", "openai",
  "claude", "claude", "claude", "zhipu", "moonshot", "openai",
  "openai", "openai", "openai", "xiaomi", "xiaomi", "openai",
] as const;

const GOLDEN_USAGE_MATRIX: Record<string, Omit<TokenUsage, 'model' | 'provider' | 'timestamp'>> = {
  inputOutput: { inputTokens: 100_000, outputTokens: 50_000 },
  cacheRead: { inputTokens: 100_000, outputTokens: 50_000, cacheReadTokens: 20_000 },
  cacheCreation: { inputTokens: 100_000, outputTokens: 50_000, cacheCreationTokens: 25_000 },
  allFour: { inputTokens: 100_000, outputTokens: 50_000, cacheReadTokens: 20_000, cacheCreationTokens: 10_000 },
  zero: { inputTokens: 0, outputTokens: 0 },
  large: { inputTokens: 1_500_000, outputTokens: 500_000, cacheReadTokens: 400_000, cacheCreationTokens: 200_000 },
};

const GOLDEN_EXPECTED_COST_USD = [
  {
    "inputOutput": 0.7,
    "cacheRead": 0.702,
    "cacheCreation": 0.7625,
    "allFour": 0.727,
    "zero": 0,
    "large": 14.58
  },
  {
    "inputOutput": 2.8,
    "cacheRead": 2.808,
    "cacheCreation": 3.05,
    "allFour": 2.908,
    "zero": 0,
    "large": 58.32
  },
  {
    "inputOutput": 0.7,
    "cacheRead": 0.702,
    "cacheCreation": 0.7625,
    "allFour": 0.727,
    "zero": 0,
    "large": 14.58
  },
  {
    "inputOutput": 0.7,
    "cacheRead": 0.704,
    "cacheCreation": 0.7625,
    "allFour": 0.729,
    "zero": 0,
    "large": 14.66
  },
  {
    "inputOutput": 0.35,
    "cacheRead": 0.351,
    "cacheCreation": 0.38125,
    "allFour": 0.3635,
    "zero": 0,
    "large": 7.29
  },
  {
    "inputOutput": 0.035,
    "cacheRead": 0.0352,
    "cacheCreation": 0.038125000000000006,
    "allFour": 0.03645,
    "zero": 0,
    "large": 0.7330000000000001
  },
  {
    "inputOutput": 2,
    "cacheRead": 2.01,
    "cacheCreation": 2.15625,
    "allFour": 2.0725,
    "zero": 0,
    "large": 40.4
  },
  {
    "inputOutput": 12,
    "cacheRead": 12.06,
    "cacheCreation": 12.9375,
    "allFour": 12.435,
    "zero": 0,
    "large": 242.4
  },
  {
    "inputOutput": 1,
    "cacheRead": 1.005,
    "cacheCreation": 1.078125,
    "allFour": 1.03625,
    "zero": 0,
    "large": 20.2
  },
  {
    "inputOutput": 0.30000000000000004,
    "cacheRead": 0.30150000000000005,
    "cacheCreation": 0.32343750000000004,
    "allFour": 0.31087500000000007,
    "zero": 0,
    "large": 3.5925
  },
  {
    "inputOutput": 0.0825,
    "cacheRead": 0.0829,
    "cacheCreation": 0.08875000000000001,
    "allFour": 0.0854,
    "zero": 0,
    "large": 0.9830000000000001
  },
  {
    "inputOutput": 0.8750000000000001,
    "cacheRead": 0.8785000000000001,
    "cacheCreation": 0.9296875000000001,
    "allFour": 0.900375,
    "zero": 0,
    "large": 10.1325
  },
  {
    "inputOutput": 0.8750000000000001,
    "cacheRead": 0.8785000000000001,
    "cacheCreation": 0.9296875000000001,
    "allFour": 0.900375,
    "zero": 0,
    "large": 10.1325
  },
  {
    "inputOutput": 1.4,
    "cacheRead": 1.404,
    "cacheCreation": 1.525,
    "allFour": 1.454,
    "zero": 0,
    "large": 17.08
  },
  {
    "inputOutput": 0.7,
    "cacheRead": 0.702,
    "cacheCreation": 0.7625,
    "allFour": 0.727,
    "zero": 0,
    "large": 8.54
  },
  {
    "inputOutput": 0.035,
    "cacheRead": 0.176,
    "cacheCreation": 0.190625,
    "allFour": 0.18225,
    "zero": 0,
    "large": 2.145
  },
  {
    "inputOutput": 2.8,
    "cacheRead": 2.804,
    "cacheCreation": 3.05,
    "allFour": 2.904,
    "zero": 0,
    "large": 34.08
  },
  {
    "inputOutput": 1.75,
    "cacheRead": 1.76,
    "cacheCreation": 1.90625,
    "allFour": 1.8225,
    "zero": 0,
    "large": 21.45
  },
  {
    "inputOutput": 1.05,
    "cacheRead": 1.056,
    "cacheCreation": 1.14375,
    "allFour": 1.0935000000000001,
    "zero": 0,
    "large": 12.87
  },
  {
    "inputOutput": 0.35,
    "cacheRead": 0.352,
    "cacheCreation": 0.38125,
    "allFour": 0.3645,
    "zero": 0,
    "large": 4.29
  },
  {
    "inputOutput": 0.525,
    "cacheRead": 0.5265,
    "cacheCreation": 0.571875,
    "allFour": 0.54525,
    "zero": 0,
    "large": 6.405
  },
  {
    "inputOutput": 0.525,
    "cacheRead": 0.5265,
    "cacheCreation": 0.571875,
    "allFour": 0.54525,
    "zero": 0,
    "large": 6.405
  },
  {
    "inputOutput": 1.05,
    "cacheRead": 1.053,
    "cacheCreation": 1.14375,
    "allFour": 1.0905,
    "zero": 0,
    "large": 12.81
  },
  {
    "inputOutput": 1.4,
    "cacheRead": 1.404,
    "cacheCreation": 1.525,
    "allFour": 1.454,
    "zero": 0,
    "large": 17.08
  },
  {
    "inputOutput": 0.2625,
    "cacheRead": 0.264,
    "cacheCreation": 0.2859375,
    "allFour": 0.27337500000000003,
    "zero": 0,
    "large": 3.2175
  },
  {
    "inputOutput": 0.155,
    "cacheRead": 0.1556,
    "cacheCreation": 0.164375,
    "allFour": 0.15935,
    "zero": 0,
    "large": 1.787
  },
  {
    "inputOutput": 0.8,
    "cacheRead": 0.804,
    "cacheCreation": 0.8625,
    "allFour": 0.8290000000000001,
    "zero": 0,
    "large": 16.16
  },
  {
    "inputOutput": 0.2,
    "cacheRead": 0.201,
    "cacheCreation": 0.215625,
    "allFour": 0.20725000000000002,
    "zero": 0,
    "large": 2.395
  },
  {
    "inputOutput": 0.045,
    "cacheRead": 0.045059999999999996,
    "cacheCreation": 0.049687499999999996,
    "allFour": 0.046935,
    "zero": 0,
    "large": 0.5636999999999999
  },
  {
    "inputOutput": 0.165,
    "cacheRead": 0.16544,
    "cacheCreation": 0.185625,
    "allFour": 0.17369,
    "zero": 0,
    "large": 2.1538
  },
  {
    "inputOutput": 0.32866900000000004,
    "cacheRead": 0.3346448,
    "cacheCreation": 0.36601775000000003,
    "allFour": 0.3495843,
    "zero": 0,
    "large": 4.302576
  },
  {
    "inputOutput": 0.268911,
    "cacheRead": 0.2727952,
    "cacheCreation": 0.2969225625,
    "allFour": 0.28399982500000004,
    "zero": 0,
    "large": 3.4390715
  },
  {
    "inputOutput": 0.1942135,
    "cacheRead": 0.1972015,
    "cacheCreation": 0.212887875,
    "allFour": 0.20467125,
    "zero": 0,
    "large": 2.45008
  },
  {
    "inputOutput": 0.23903250000000004,
    "cacheRead": 0.24261790000000003,
    "cacheCreation": 0.26237562500000006,
    "allFour": 0.25195515,
    "zero": 0,
    "large": 3.0222680000000004
  },
  {
    "inputOutput": 0.14939550000000001,
    "cacheRead": 0.15118830000000003,
    "cacheCreation": 0.16340143750000002,
    "allFour": 0.15679067500000002,
    "zero": 0,
    "large": 1.8659535000000003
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
    "cacheRead": 0.030178299999999998,
    "cacheCreation": 0.032213875,
    "allFour": 0.03111205,
    "zero": 0,
    "large": 0.360796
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
    "cacheRead": 0.0379471,
    "cacheCreation": 0.04201825,
    "allFour": 0.0398146,
    "zero": 0,
    "large": 0.497497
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
    "cacheRead": 0.35472000000000004,
    "cacheCreation": 0.3974750000000001,
    "allFour": 0.37239000000000005,
    "zero": 0,
    "large": 4.6213
  },
  {
    "inputOutput": 0.5,
    "cacheRead": 0.505,
    "cacheCreation": 0.5625,
    "allFour": 0.53,
    "zero": 0,
    "large": 6.6
  },
  {
    "inputOutput": 0.08265,
    "cacheRead": 0.08377,
    "cacheCreation": 0.09125,
    "allFour": 0.08721,
    "zero": 0,
    "large": 3.1598724600000003
  },
  {
    "inputOutput": 0.2,
    "cacheRead": 0.201,
    "cacheCreation": 0.215625,
    "allFour": 0.20725000000000002,
    "zero": 0,
    "large": 6.58
  },
  {
    "inputOutput": 0.030400000000000003,
    "cacheRead": 0.030680000000000002,
    "cacheCreation": 0.034825,
    "allFour": 0.03245,
    "zero": 0,
    "large": 0.4015
  },
  {
    "inputOutput": 0.0385,
    "cacheRead": 0.03882,
    "cacheCreation": 0.043187500000000004,
    "allFour": 0.040695,
    "zero": 0,
    "large": 0.5039
  },
  {
    "inputOutput": 0.024,
    "cacheRead": 0.02406,
    "cacheCreation": 0.025875000000000002,
    "allFour": 0.024810000000000002,
    "zero": 0,
    "large": 0.2862
  },
  {
    "inputOutput": 0.42000000000000004,
    "cacheRead": 0.42480000000000007,
    "cacheCreation": 0.4575,
    "allFour": 0.4398000000000001,
    "zero": 0,
    "large": 5.196
  },
  {
    "inputOutput": 0.1,
    "cacheRead": 0.10160000000000001,
    "cacheCreation": 0.1125,
    "allFour": 0.10660000000000001,
    "zero": 0,
    "large": 1.3320000000000003
  },
  {
    "inputOutput": 0.0695,
    "cacheRead": 0.06994,
    "cacheCreation": 0.07637500000000001,
    "allFour": 0.07269,
    "zero": 0,
    "large": 0.8688
  },
  {
    "inputOutput": 0.10800000000000001,
    "cacheRead": 0.10886000000000001,
    "cacheCreation": 0.12143750000000002,
    "allFour": 0.11423500000000002,
    "zero": 0,
    "large": 1.4197
  },
  {
    "inputOutput": 0.7,
    "cacheRead": 0.704,
    "cacheCreation": 0.75,
    "allFour": 0.724,
    "zero": 0,
    "large": 8.48
  },
  {
    "inputOutput": 1.4,
    "cacheRead": 1.404,
    "cacheCreation": 1.5,
    "allFour": 1.444,
    "zero": 0,
    "large": 16.88
  },
  {
    "inputOutput": 1.05,
    "cacheRead": 1.056,
    "cacheCreation": 1.125,
    "allFour": 1.086,
    "zero": 0,
    "large": 12.719999999999999
  },
  {
    "inputOutput": 0.29500000000000004,
    "cacheRead": 0.2982,
    "cacheCreation": 0.3246875,
    "allFour": 0.31007500000000005,
    "zero": 0,
    "large": 3.7264999999999997
  },
  {
    "inputOutput": 0.515,
    "cacheRead": 0.5173,
    "cacheCreation": 0.5509375,
    "allFour": 0.531675,
    "zero": 0,
    "large": 6.0584999999999996
  },
  {
    "inputOutput": 0.185,
    "cacheRead": 0.1862,
    "cacheCreation": 0.20375,
    "allFour": 0.1937,
    "zero": 0,
    "large": 2.324
  },
  {
    "inputOutput": 0.23500000000000004,
    "cacheRead": 0.23600000000000004,
    "cacheCreation": 0.26000000000000006,
    "allFour": 0.24600000000000005,
    "zero": 0,
    "large": 2.97
  },
  {
    "inputOutput": 0.4700000000000001,
    "cacheRead": 0.4720000000000001,
    "cacheCreation": 0.5200000000000001,
    "allFour": 0.4920000000000001,
    "zero": 0,
    "large": 5.94
  },
  {
    "inputOutput": 0.09,
    "cacheRead": 0.0912,
    "cacheCreation": 0.09937499999999999,
    "allFour": 0.09495,
    "zero": 0,
    "large": 2.2979999999999996
  },
  {
    "inputOutput": 0.045,
    "cacheRead": 0.0453,
    "cacheCreation": 0.049687499999999996,
    "allFour": 0.047175,
    "zero": 0,
    "large": 0.5684999999999999
  },
  {
    "inputOutput": 0.09,
    "cacheRead": 0.09011999999999999,
    "cacheCreation": 0.09937499999999999,
    "allFour": 0.09387,
    "zero": 0,
    "large": 1.1273999999999997
  },
  {
    "inputOutput": 0.09,
    "cacheRead": 0.09011999999999999,
    "cacheCreation": 0.09937499999999999,
    "allFour": 0.09387,
    "zero": 0,
    "large": 1.1273999999999997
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
    "cacheRead": 1.404,
    "cacheCreation": 1.525,
    "allFour": 1.454,
    "zero": 0,
    "large": 17.08
  },
  {
    "inputOutput": 0.7,
    "cacheRead": 0.702,
    "cacheCreation": 0.7625,
    "allFour": 0.727,
    "zero": 0,
    "large": 8.54
  },
  {
    "inputOutput": 1.75,
    "cacheRead": 1.76,
    "cacheCreation": 1.90625,
    "allFour": 1.8225,
    "zero": 0,
    "large": 21.45
  },
  {
    "inputOutput": 1.05,
    "cacheRead": 1.056,
    "cacheCreation": 1.14375,
    "allFour": 1.0935000000000001,
    "zero": 0,
    "large": 12.87
  },
  {
    "inputOutput": 0.7,
    "cacheRead": 0.702,
    "cacheCreation": 0.7625,
    "allFour": 0.727,
    "zero": 0,
    "large": 14.58
  },
  {
    "inputOutput": 2,
    "cacheRead": 2.01,
    "cacheCreation": 2.15625,
    "allFour": 2.0725,
    "zero": 0,
    "large": 40.4
  },
  {
    "inputOutput": 1,
    "cacheRead": 1.005,
    "cacheCreation": 1.078125,
    "allFour": 1.03625,
    "zero": 0,
    "large": 20.2
  },
  {
    "inputOutput": 0.30000000000000004,
    "cacheRead": 0.30150000000000005,
    "cacheCreation": 0.32343750000000004,
    "allFour": 0.31087500000000007,
    "zero": 0,
    "large": 3.5925
  },
  {
    "inputOutput": 0.525,
    "cacheRead": 0.5265,
    "cacheCreation": 0.571875,
    "allFour": 0.54525,
    "zero": 0,
    "large": 6.405
  },
  {
    "inputOutput": 0.525,
    "cacheRead": 0.5265,
    "cacheCreation": 0.571875,
    "allFour": 0.54525,
    "zero": 0,
    "large": 6.405
  },
  {
    "inputOutput": 0.8,
    "cacheRead": 0.804,
    "cacheCreation": 0.8093750000000001,
    "allFour": 0.8077500000000001,
    "zero": 0,
    "large": 15.31
  },
  {
    "inputOutput": 0.2,
    "cacheRead": 0.201,
    "cacheCreation": 0.202083325,
    "allFour": 0.20183333,
    "zero": 0,
    "large": 2.2866666
  },
  {
    "inputOutput": 0.017,
    "cacheRead": 0.017480000000000002,
    "cacheCreation": 0.018562500000000003,
    "allFour": 0.018105000000000003,
    "zero": 0,
    "large": 0.21710000000000002
  },
  {
    "inputOutput": 0.26,
    "cacheRead": 0.262,
    "cacheCreation": 0.30062500000000003,
    "allFour": 0.27825,
    "zero": 0,
    "large": 3.615
  },
  {
    "inputOutput": 1.05,
    "cacheRead": 1.056,
    "cacheCreation": 1.14375,
    "allFour": 1.0935000000000001,
    "zero": 0,
    "large": 12.87
  },
  {
    "inputOutput": 0.15000000000000002,
    "cacheRead": 0.15200000000000002,
    "cacheCreation": 0.18125000000000002,
    "allFour": 0.16450000000000004,
    "zero": 0,
    "large": 2.29
  },
  {
    "inputOutput": 0.6000000000000001,
    "cacheRead": 0.6040000000000001,
    "cacheCreation": 0.6625000000000001,
    "allFour": 0.6290000000000001,
    "zero": 0,
    "large": 7.58
  },
  {
    "inputOutput": 0.6000000000000001,
    "cacheRead": 0.6040000000000001,
    "cacheCreation": 0.6625000000000001,
    "allFour": 0.6290000000000001,
    "zero": 0,
    "large": 7.58
  },
  {
    "inputOutput": 0.31440450000000003,
    "cacheRead": 0.31799770000000005,
    "cacheCreation": 0.34247637500000006,
    "allFour": 0.32922645000000006,
    "zero": 0,
    "large": 3.889634
  },
  {
    "inputOutput": 0.1566765,
    "cacheRead": 0.1571241,
    "cacheCreation": 0.1706655625,
    "allFour": 0.16271972499999998,
    "zero": 0,
    "large": 1.9114545000000003
  },
  {
    "inputOutput": 0.15585550000000004,
    "cacheRead": 0.15763670000000005,
    "cacheCreation": 0.16977112500000002,
    "allFour": 0.16320295000000004,
    "zero": 0,
    "large": 1.928154
  },
  {
    "inputOutput": 0.0321885,
    "cacheRead": 0.0326675,
    "cacheCreation": 0.0359313125,
    "allFour": 0.034164625000000004,
    "zero": 0,
    "large": 0.42129249999999996
  },
  {
    "inputOutput": 0.017812500000000002,
    "cacheRead": 0.0179313,
    "cacheCreation": 0.018740312500000002,
    "allFour": 0.018302425,
    "zero": 0,
    "large": 0.20276850000000002
  },
  {
    "inputOutput": 0.06999999999999999,
    "cacheRead": 0.07024,
    "cacheCreation": 0.07375,
    "allFour": 0.07174,
    "zero": 0,
    "large": 0.7948000000000001
  },
  {
    "inputOutput": 0.06999999999999999,
    "cacheRead": 0.07024,
    "cacheCreation": 0.07375,
    "allFour": 0.07174,
    "zero": 0,
    "large": 0.7948000000000001
  },
  {
    "inputOutput": 0.013000000000000001,
    "cacheRead": 0.013040000000000001,
    "cacheCreation": 0.013625000000000002,
    "allFour": 0.013290000000000001,
    "zero": 0,
    "large": 0.1458
  },
  {
    "inputOutput": 0.018000000000000002,
    "cacheRead": 0.018080000000000002,
    "cacheCreation": 0.019250000000000003,
    "allFour": 0.018580000000000003,
    "zero": 0,
    "large": 0.2116
  },
  {
    "inputOutput": 0.5,
    "cacheRead": 0.51,
    "cacheCreation": 0.5625,
    "allFour": 0.535,
    "zero": 0,
    "large": 13.4
  },
  {
    "inputOutput": 0.5,
    "cacheRead": 0.51,
    "cacheCreation": 0.5625,
    "allFour": 0.535,
    "zero": 0,
    "large": 13.4
  },
  {
    "inputOutput": 0.25,
    "cacheRead": 0.254,
    "cacheCreation": 0.2890625,
    "allFour": 0.269625,
    "zero": 0,
    "large": 7.035
  },
  {
    "inputOutput": 0.25,
    "cacheRead": 0.254,
    "cacheCreation": 0.2890625,
    "allFour": 0.269625,
    "zero": 0,
    "large": 7.035
  },
  {
    "inputOutput": 0.25,
    "cacheRead": 0.254,
    "cacheCreation": 0.2890625,
    "allFour": 0.269625,
    "zero": 0,
    "large": 7.035
  },
  {
    "inputOutput": 0.045,
    "cacheRead": 0.045059999999999996,
    "cacheCreation": 0.049687499999999996,
    "allFour": 0.046935,
    "zero": 0,
    "large": 0.5636999999999999
  },
  {
    "inputOutput": 0.028000000000000004,
    "cacheRead": 0.028280000000000003,
    "cacheCreation": 0.032375,
    "allFour": 0.030030000000000005,
    "zero": 0,
    "large": 0.39060000000000006
  },
  {
    "inputOutput": 0.028000000000000004,
    "cacheRead": 0.028280000000000003,
    "cacheCreation": 0.032375,
    "allFour": 0.030030000000000005,
    "zero": 0,
    "large": 0.39060000000000006
  },
  {
    "inputOutput": 0.1645,
    "cacheRead": 0.1656,
    "cacheCreation": 0.1816875,
    "allFour": 0.172475,
    "zero": 0,
    "large": 2.0795
  },
  {
    "inputOutput": 0.75,
    "cacheRead": 0.775,
    "cacheCreation": 0.828125,
    "allFour": 0.80625,
    "zero": 0,
    "large": 9.875
  },
  {
    "inputOutput": 0.045,
    "cacheRead": 0.0465,
    "cacheCreation": 0.049687499999999996,
    "allFour": 0.048375,
    "zero": 0,
    "large": 0.5924999999999999
  },
  {
    "inputOutput": 1.05,
    "cacheRead": 1.056,
    "cacheCreation": 1.14375,
    "allFour": 1.0935000000000001,
    "zero": 0,
    "large": 12.87
  },
  {
    "inputOutput": 1.05,
    "cacheRead": 1.056,
    "cacheCreation": 1.14375,
    "allFour": 1.0935000000000001,
    "zero": 0,
    "large": 12.87
  },
  {
    "inputOutput": 0.0875,
    "cacheRead": 0.088,
    "cacheCreation": 0.0953125,
    "allFour": 0.091125,
    "zero": 0,
    "large": 1.0725
  },
  {
    "inputOutput": 0.0075000000000000015,
    "cacheRead": 0.007600000000000002,
    "cacheCreation": 0.009062500000000001,
    "allFour": 0.008225000000000001,
    "zero": 0,
    "large": 0.1145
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
    "cacheRead": 0.018240000000000003,
    "cacheCreation": 0.021750000000000002,
    "allFour": 0.019740000000000004,
    "zero": 0,
    "large": 0.2748
  },
  {
    "inputOutput": 0.036000000000000004,
    "cacheRead": 0.036480000000000005,
    "cacheCreation": 0.043500000000000004,
    "allFour": 0.03948000000000001,
    "zero": 0,
    "large": 0.5496
  },
  {
    "inputOutput": 0.09,
    "cacheRead": 0.0912,
    "cacheCreation": 0.10875,
    "allFour": 0.09870000000000001,
    "zero": 0,
    "large": 1.374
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
    "inputOutput": 0.01194,
    "cacheRead": 0.012051999999999998,
    "cacheCreation": 0.013049999999999999,
    "allFour": 0.012495999999999998,
    "zero": 0,
    "large": 0.15272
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
    "cacheRead": 0.252,
    "cacheCreation": 0.28125,
    "allFour": 0.2645,
    "zero": 0,
    "large": 3.29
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
