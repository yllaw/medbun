# Paired results

Values show the median and [minimum, maximum] of five runs per runtime. The change compares the Medbun median with the Node.js median. Only throughput favors higher values.

## Throughput in valid requests/s

| Workload | Medbun | Medplum on Node.js | Change |
| --- | ---: | ---: | ---: |
| Patient read | 319.2 [317.4, 327.7] | 226.3 [219.4, 228.2] | +41.1% |
| Search | 252.0 [240.1, 257.0] | 163.5 [152.1, 168.4] | +54.1% |
| Transaction | 63.8 [61.2, 68.2] | 45.2 [40.4, 47.4] | +41.1% |
| VM Bot | 95.8 [90.4, 100.5] | 67.3 [63.0, 70.0] | +42.2% |

## Server CPU in ms per request

| Workload | Medbun | Medplum on Node.js | Change |
| --- | ---: | ---: | ---: |
| Patient read | 1.57 [1.53, 1.58] | 2.21 [2.18, 2.28] | -28.7% |
| Search | 2.01 [1.96, 2.11] | 3.06 [2.98, 3.31] | -34.2% |
| Transaction | 7.91 [7.42, 8.28] | 11.15 [10.63, 12.47] | -29.0% |
| VM Bot | 5.35 [5.13, 5.58] | 7.46 [7.20, 7.99] | -28.2% |

## Server memory in working set, MiB

| Workload | Medbun | Medplum on Node.js | Change |
| --- | ---: | ---: | ---: |
| Patient read | 105.1 [90.7, 111.8] | 616.9 [607.8, 621.0] | -83.0% |
| Search | 106.9 [102.3, 110.7] | 648.7 [641.2, 653.6] | -83.5% |
| Transaction | 117.8 [110.4, 125.3] | 640.6 [632.1, 656.0] | -81.6% |
| VM Bot | 117.4 [100.0, 119.2] | 644.0 [637.6, 657.5] | -81.8% |

## p95 latency in milliseconds

| Workload | Medbun | Medplum on Node.js | Change |
| --- | ---: | ---: | ---: |
| Patient read | 85.5 [85.2, 85.7] | 96.8 [96.6, 96.9] | -11.7% |
| Search | 92.4 [90.9, 93.2] | 106.9 [103.7, 168.7] | -13.6% |
| Transaction | 313.6 [299.4, 320.9] | 415.1 [399.0, 492.7] | -24.5% |
| VM Bot | 202.4 [196.9, 207.4] | 289.1 [282.9, 291.9] | -30.0% |

## p50 latency in milliseconds

| Workload | Medbun | Medplum on Node.js | Change |
| --- | ---: | ---: | ---: |
| Patient read | 22.1 [18.7, 25.6] | 88.0 [87.6, 88.2] | -74.9% |
| Search | 84.6 [84.0, 86.0] | 96.7 [96.2, 98.1] | -12.5% |
| Transaction | 231.1 [217.6, 273.6] | 334.1 [319.3, 389.4] | -30.8% |
| VM Bot | 181.9 [176.9, 185.1] | 211.0 [206.9, 220.2] | -13.8% |

## p99 latency in milliseconds

| Workload | Medbun | Medplum on Node.js | Change |
| --- | ---: | ---: | ---: |
| Patient read | 90.2 [89.4, 91.6] | 102.1 [101.0, 105.1] | -11.6% |
| Search | 182.9 [120.4, 213.5] | 512.6 [399.8, 596.8] | -64.3% |
| Transaction | 391.7 [381.1, 402.8] | 482.9 [409.9, 915.8] | -18.9% |
| VM Bot | 268.6 [205.0, 402.5] | 775.1 [691.7, 809.3] | -65.3% |
