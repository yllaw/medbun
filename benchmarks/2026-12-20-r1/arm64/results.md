# Paired results

Values show the median and [minimum, maximum] of five runs per runtime. The change compares the Medbun median with the Node.js median. Only throughput favors higher values.

## Throughput in valid requests/s

| Workload | Medbun | Medplum on Node.js | Change |
| --- | ---: | ---: | ---: |
| Patient read | 308.0 [298.6, 309.1] | 204.2 [201.4, 209.0] | +50.8% |
| Search | 230.2 [223.3, 236.1] | 138.7 [136.1, 157.4] | +66.1% |
| Transaction | 58.6 [58.0, 62.4] | 39.9 [39.4, 41.3] | +46.9% |
| VM Bot | 84.6 [83.3, 92.0] | 60.6 [57.2, 63.1] | +39.5% |

## Server CPU in ms per request

| Workload | Medbun | Medplum on Node.js | Change |
| --- | ---: | ---: | ---: |
| Patient read | 1.64 [1.62, 1.69] | 2.45 [2.40, 2.52] | -33.1% |
| Search | 2.18 [2.14, 2.24] | 3.62 [3.18, 3.68] | -39.9% |
| Transaction | 8.62 [8.08, 8.66] | 12.62 [12.15, 12.70] | -31.7% |
| VM Bot | 5.95 [5.51, 6.01] | 8.32 [7.96, 8.80] | -28.5% |

## Server memory in working set, MiB

| Workload | Medbun | Medplum on Node.js | Change |
| --- | ---: | ---: | ---: |
| Patient read | 108.4 [95.1, 116.1] | 611.9 [610.0, 621.0] | -82.3% |
| Search | 109.4 [104.3, 117.7] | 643.7 [641.2, 649.9] | -83.0% |
| Transaction | 121.0 [109.5, 125.5] | 638.1 [626.2, 657.0] | -81.0% |
| VM Bot | 119.8 [118.4, 124.7] | 644.6 [630.2, 661.6] | -81.4% |

## p95 latency in milliseconds

| Workload | Medbun | Medplum on Node.js | Change |
| --- | ---: | ---: | ---: |
| Patient read | 87.2 [86.6, 87.9] | 99.6 [99.0, 101.0] | -12.4% |
| Search | 95.9 [93.9, 96.8] | 174.8 [164.2, 178.7] | -45.1% |
| Transaction | 320.8 [312.5, 378.6] | 488.6 [477.9, 833.2] | -34.4% |
| VM Bot | 226.4 [207.5, 273.8] | 298.7 [292.6, 720.3] | -24.2% |

## p50 latency in milliseconds

| Workload | Medbun | Medplum on Node.js | Change |
| --- | ---: | ---: | ---: |
| Patient read | 79.3 [73.4, 80.0] | 90.1 [89.8, 90.6] | -12.0% |
| Search | 86.0 [85.6, 87.5] | 100.7 [98.3, 101.5] | -14.6% |
| Transaction | 281.8 [266.1, 283.1] | 386.8 [381.3, 393.5] | -27.1% |
| VM Bot | 191.5 [184.0, 195.9] | 227.0 [219.7, 270.0] | -15.6% |

## p99 latency in milliseconds

| Workload | Medbun | Medplum on Node.js | Change |
| --- | ---: | ---: | ---: |
| Patient read | 92.9 [91.0, 96.0] | 178.9 [170.9, 211.3] | -48.1% |
| Search | 202.9 [163.2, 280.8] | 599.0 [389.0, 626.6] | -66.1% |
| Transaction | 403.2 [398.7, 516.7] | 908.7 [899.6, 971.5] | -55.6% |
| VM Bot | 372.3 [296.9, 408.3] | 784.0 [780.6, 798.5] | -52.5% |
