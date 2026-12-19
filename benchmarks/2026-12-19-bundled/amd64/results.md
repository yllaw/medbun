# Bundled AOT vs Node.js

Values show the median and [minimum, maximum] of six runs per runtime. The change compares the Medbun median with the Node.js median. Only throughput favors higher values.

## Throughput in valid requests/s

| Workload | Medbun | Medplum on Node.js | Change |
| --- | ---: | ---: | ---: |
| Patient read | 293.2 [291.9, 295.9] | 187.6 [175.7, 193.7] | +56.3% |
| Search | 223.5 [220.4, 227.2] | 136.5 [126.9, 140.1] | +63.8% |
| Transaction | 66.7 [65.8, 67.6] | 43.4 [41.0, 46.6] | +53.7% |
| VM Bot | 90.7 [89.2, 91.2] | 67.3 [59.4, 70.3] | +34.8% |

## Server CPU in ms per request

| Workload | Medbun | Medplum on Node.js | Change |
| --- | ---: | ---: | ---: |
| Patient read | 1.70 [1.69, 1.71] | 2.66 [2.57, 2.85] | -36.0% |
| Search | 2.25 [2.21, 2.28] | 3.66 [3.56, 3.93] | -38.4% |
| Transaction | 7.58 [7.41, 7.70] | 11.59 [10.75, 12.19] | -34.6% |
| VM Bot | 5.58 [5.50, 5.67] | 7.44 [7.15, 8.46] | -25.0% |

## Server memory in working set, MiB

| Workload | Medbun | Medplum on Node.js | Change |
| --- | ---: | ---: | ---: |
| Patient read | 92.5 [78.7, 104.1] | 617.2 [596.0, 627.4] | -85.0% |
| Search | 97.8 [85.9, 110.2] | 645.3 [623.2, 653.9] | -84.8% |
| Transaction | 113.9 [100.9, 118.2] | 644.1 [615.4, 657.8] | -82.3% |
| VM Bot | 98.5 [87.1, 114.3] | 636.0 [627.2, 646.5] | -84.5% |

## p95 latency in milliseconds

| Workload | Medbun | Medplum on Node.js | Change |
| --- | ---: | ---: | ---: |
| Patient read | 92.1 [91.7, 92.3] | 103.5 [102.1, 105.5] | -11.0% |
| Search | 96.7 [95.9, 97.4] | 182.9 [180.9, 186.0] | -47.1% |
| Transaction | 298.3 [290.8, 311.0] | 452.1 [402.6, 479.0] | -34.0% |
| VM Bot | 212.4 [202.4, 269.2] | 289.0 [284.0, 860.2] | -26.5% |

## p50 latency in milliseconds

| Workload | Medbun | Medplum on Node.js | Change |
| --- | ---: | ---: | ---: |
| Patient read | 84.4 [83.9, 84.5] | 94.4 [93.8, 94.9] | -10.7% |
| Search | 90.1 [89.6, 90.4] | 102.4 [101.7, 103.6] | -12.0% |
| Transaction | 220.0 [218.5, 220.7] | 344.9 [319.1, 384.6] | -36.2% |
| VM Bot | 187.8 [185.7, 189.5] | 207.2 [202.5, 212.7] | -9.4% |

## p99 latency in milliseconds

| Workload | Medbun | Medplum on Node.js | Change |
| --- | ---: | ---: | ---: |
| Patient read | 95.7 [94.7, 98.7] | 187.5 [179.4, 596.0] | -49.0% |
| Search | 181.3 [127.6, 207.9] | 550.7 [487.2, 700.1] | -67.1% |
| Transaction | 386.1 [357.6, 393.5] | 998.1 [462.0, 1006.7] | -61.3% |
| VM Bot | 300.3 [297.6, 308.6] | 843.2 [801.1, 891.8] | -64.4% |
