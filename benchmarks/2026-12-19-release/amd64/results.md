# Paired results

Values show the median and [minimum, maximum] of five runs per runtime. The change compares the Medbun median with the Node.js median. Only throughput favors higher values.

## Throughput in valid requests/s

| Workload | Medbun | Medplum on Node.js | Change |
| --- | ---: | ---: | ---: |
| Patient read | 290.7 [289.6, 292.9] | 188.7 [188.2, 189.3] | +54.1% |
| Search | 223.4 [220.1, 223.9] | 136.3 [135.3, 137.4] | +63.9% |
| Transaction | 64.0 [62.8, 65.6] | 44.4 [43.9, 45.1] | +44.3% |
| VM Bot | 86.8 [82.3, 87.7] | 66.5 [65.3, 69.7] | +30.6% |

## Server CPU in ms per request

| Workload | Medbun | Medplum on Node.js | Change |
| --- | ---: | ---: | ---: |
| Patient read | 1.71 [1.70, 1.72] | 2.64 [2.63, 2.65] | -35.1% |
| Search | 2.25 [2.24, 2.27] | 3.66 [3.64, 3.68] | -38.5% |
| Transaction | 7.86 [7.72, 8.04] | 11.32 [11.15, 11.41] | -30.5% |
| VM Bot | 5.80 [5.73, 6.09] | 7.57 [7.23, 7.71] | -23.4% |

## Server memory in working set, MiB

| Workload | Medbun | Medplum on Node.js | Change |
| --- | ---: | ---: | ---: |
| Patient read | 92.2 [89.9, 94.3] | 615.4 [608.8, 628.5] | -85.0% |
| Search | 98.2 [95.4, 102.4] | 647.9 [645.0, 660.1] | -84.8% |
| Transaction | 112.7 [91.6, 115.7] | 648.3 [646.8, 653.0] | -82.6% |
| VM Bot | 112.3 [93.6, 116.8] | 635.6 [630.5, 650.2] | -82.3% |

## p95 latency in milliseconds

| Workload | Medbun | Medplum on Node.js | Change |
| --- | ---: | ---: | ---: |
| Patient read | 92.3 [92.0, 92.7] | 102.7 [102.5, 103.2] | -10.1% |
| Search | 96.5 [95.9, 97.9] | 183.0 [182.0, 183.3] | -47.3% |
| Transaction | 302.8 [295.0, 330.6] | 426.6 [415.2, 465.5] | -29.0% |
| VM Bot | 213.4 [207.2, 276.8] | 293.6 [287.9, 298.3] | -27.3% |

## p50 latency in milliseconds

| Workload | Medbun | Medplum on Node.js | Change |
| --- | ---: | ---: | ---: |
| Patient read | 84.6 [84.2, 85.1] | 94.4 [94.3, 94.4] | -10.3% |
| Search | 90.0 [89.6, 90.2] | 102.6 [102.1, 102.8] | -12.4% |
| Transaction | 229.0 [223.2, 265.5] | 372.8 [366.3, 377.2] | -38.6% |
| VM Bot | 192.5 [190.5, 195.5] | 208.9 [202.5, 212.2] | -7.9% |

## p99 latency in milliseconds

| Workload | Medbun | Medplum on Node.js | Change |
| --- | ---: | ---: | ---: |
| Patient read | 96.6 [95.8, 97.5] | 183.2 [181.7, 187.2] | -47.3% |
| Search | 193.8 [168.8, 203.5] | 483.8 [415.0, 680.1] | -59.9% |
| Transaction | 379.6 [369.0, 416.4] | 485.4 [480.1, 487.0] | -21.8% |
| VM Bot | 297.2 [291.8, 307.5] | 810.9 [806.3, 875.0] | -63.3% |
