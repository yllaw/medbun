# Paired results

Values show the median and [minimum, maximum] of five runs per runtime. The change compares the Medbun median with the Node.js median. Only throughput favors higher values.

## Throughput in valid requests/s

| Workload | Medbun | Medplum on Node.js | Change |
| --- | ---: | ---: | ---: |
| Patient read | 323.2 [319.0, 327.9] | 213.1 [204.8, 220.6] | +51.7% |
| Search | 239.5 [223.5, 248.7] | 151.7 [140.4, 164.3] | +57.9% |
| Transaction | 57.3 [54.3, 62.4] | 45.5 [43.9, 49.0] | +26.0% |
| VM Bot | 84.6 [81.8, 90.9] | 66.4 [64.9, 72.1] | +27.3% |

## Server CPU in ms per request

| Workload | Medbun | Medplum on Node.js | Change |
| --- | ---: | ---: | ---: |
| Patient read | 1.56 [1.54, 1.58] | 2.35 [2.28, 2.44] | -33.5% |
| Search | 2.13 [2.05, 2.27] | 3.31 [3.05, 3.57] | -35.5% |
| Transaction | 8.83 [8.06, 9.32] | 11.03 [10.24, 11.43] | -19.9% |
| VM Bot | 5.95 [5.53, 6.18] | 7.53 [6.94, 7.74] | -20.9% |

## Server memory in working set, MiB

| Workload | Medbun | Medplum on Node.js | Change |
| --- | ---: | ---: | ---: |
| Patient read | 366.0 [332.0, 367.7] | 615.6 [606.2, 625.7] | -40.6% |
| Search | 396.3 [381.8, 415.0] | 637.1 [629.6, 644.0] | -37.8% |
| Transaction | 370.1 [339.1, 416.4] | 635.1 [615.4, 646.5] | -41.7% |
| VM Bot | 389.2 [362.8, 399.5] | 634.0 [621.1, 652.5] | -38.6% |

## p95 latency in milliseconds

| Workload | Medbun | Medplum on Node.js | Change |
| --- | ---: | ---: | ---: |
| Patient read | 92.2 [90.9, 93.1] | 99.1 [97.8, 102.2] | -6.9% |
| Search | 101.3 [97.4, 102.4] | 170.8 [108.2, 172.2] | -40.7% |
| Transaction | 407.5 [323.3, 439.2] | 402.1 [387.0, 416.4] | +1.3% |
| VM Bot | 275.4 [267.9, 286.4] | 286.8 [279.7, 291.4] | -4.0% |

## p50 latency in milliseconds

| Workload | Medbun | Medplum on Node.js | Change |
| --- | ---: | ---: | ---: |
| Patient read | 19.7 [18.6, 24.3] | 89.2 [88.2, 89.9] | -77.9% |
| Search | 83.5 [81.1, 85.1] | 99.6 [96.9, 100.6] | -16.2% |
| Transaction | 277.7 [231.6, 290.8] | 321.3 [312.4, 369.6] | -13.6% |
| VM Bot | 191.9 [187.0, 197.5] | 210.6 [203.3, 216.5] | -8.8% |

## p99 latency in milliseconds

| Workload | Medbun | Medplum on Node.js | Change |
| --- | ---: | ---: | ---: |
| Patient read | 104.6 [99.1, 108.7] | 200.0 [169.9, 222.7] | -47.7% |
| Search | 317.7 [306.6, 333.2] | 527.1 [378.6, 592.5] | -39.7% |
| Transaction | 591.6 [518.1, 666.0] | 469.4 [401.6, 809.1] | +26.0% |
| VM Bot | 295.9 [285.0, 403.9] | 771.1 [675.4, 779.3] | -61.6% |
