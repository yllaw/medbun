# Paired results

Values show the median and [minimum, maximum] of five runs per runtime. The change compares the Medbun median with the Node.js median. Only throughput favors higher values.

## Throughput in valid requests/s

| Workload | Medbun | Medplum on Node.js | Change |
| --- | ---: | ---: | ---: |
| Patient read | 437.2 [421.0, 449.2] | 289.5 [261.8, 307.1] | +51.0% |
| Search | 297.4 [288.6, 314.6] | 201.4 [184.4, 206.2] | +47.6% |
| Transaction | 94.6 [86.3, 99.8] | 64.3 [62.6, 66.2] | +47.1% |
| VM Bot | 86.8 [84.2, 90.6] | 84.8 [81.5, 95.9] | +2.3% |

## Server CPU in ms per request

| Workload | Medbun | Medplum on Node.js | Change |
| --- | ---: | ---: | ---: |
| Patient read | 1.14 [1.11, 1.19] | 1.73 [1.63, 1.90] | -33.8% |
| Search | 1.69 [1.61, 1.75] | 2.48 [2.46, 2.72] | -31.8% |
| Transaction | 5.35 [5.07, 5.83] | 7.84 [7.57, 8.07] | -31.8% |
| VM Bot | 5.90 [5.59, 6.01] | 5.91 [5.27, 6.19] | -0.1% |

## Server memory in working set, MiB

| Workload | Medbun | Medplum on Node.js | Change |
| --- | ---: | ---: | ---: |
| Patient read | 349.0 [347.1, 351.8] | 614.4 [607.5, 626.9] | -43.2% |
| Search | 379.9 [376.8, 386.9] | 636.3 [634.2, 639.0] | -40.3% |
| Transaction | 328.5 [317.0, 448.9] | 627.9 [613.5, 637.6] | -47.7% |
| VM Bot | 371.6 [367.9, 380.8] | 622.4 [613.3, 634.4] | -40.3% |

## p95 latency in milliseconds

| Workload | Medbun | Medplum on Node.js | Change |
| --- | ---: | ---: | ---: |
| Patient read | 91.6 [91.2, 93.7] | 97.4 [94.0, 98.6] | -6.0% |
| Search | 96.0 [93.3, 99.6] | 104.9 [102.1, 106.6] | -8.4% |
| Transaction | 212.7 [206.9, 297.9] | 304.5 [302.0, 387.3] | -30.1% |
| VM Bot | 245.6 [216.0, 269.6] | 274.9 [208.0, 599.5] | -10.7% |

## p50 latency in milliseconds

| Workload | Medbun | Medplum on Node.js | Change |
| --- | ---: | ---: | ---: |
| Patient read | 10.2 [9.1, 11.0] | 74.6 [19.2, 80.5] | -86.3% |
| Search | 78.9 [50.4, 80.0] | 88.8 [87.8, 90.3] | -11.2% |
| Transaction | 179.3 [170.2, 183.0] | 213.6 [208.7, 218.4] | -16.1% |
| VM Bot | 188.2 [179.2, 190.0] | 175.6 [171.2, 184.5] | +7.2% |

## p99 latency in milliseconds

| Workload | Medbun | Medplum on Node.js | Change |
| --- | ---: | ---: | ---: |
| Patient read | 99.4 [97.0, 100.8] | 112.5 [108.5, 276.0] | -11.7% |
| Search | 105.4 [95.4, 127.9] | 574.4 [469.0, 705.0] | -81.7% |
| Transaction | 308.7 [267.2, 479.9] | 892.8 [879.4, 901.8] | -65.4% |
| VM Bot | 284.1 [257.8, 334.5] | 715.4 [580.0, 902.5] | -60.3% |
