# Paired results

Values show the median and [minimum, maximum] of five runs per runtime. The change compares the Medbun median with the Node.js median. Only throughput favors higher values.

## Throughput in valid requests/s

| Workload | Medbun | Medplum on Node.js | Change |
| --- | ---: | ---: | ---: |
| Patient read | 450.3 [427.5, 450.5] | 285.6 [268.9, 286.2] | +57.7% |
| Search | 299.3 [287.4, 310.2] | 190.0 [185.0, 200.0] | +57.6% |
| Transaction | 73.3 [71.6, 78.6] | 60.3 [56.1, 63.2] | +21.7% |
| VM Bot | 111.1 [104.8, 113.9] | 87.9 [75.4, 90.8] | +26.5% |

## Server CPU in ms per request

| Workload | Medbun | Medplum on Node.js | Change |
| --- | ---: | ---: | ---: |
| Patient read | 1.11 [1.11, 1.17] | 1.75 [1.74, 1.85] | -36.7% |
| Search | 1.69 [1.63, 1.76] | 2.62 [2.49, 2.72] | -35.4% |
| Transaction | 6.87 [6.40, 7.01] | 8.30 [7.97, 8.97] | -17.2% |
| VM Bot | 4.55 [4.42, 4.82] | 5.69 [5.52, 6.66] | -20.0% |

## Server memory in working set, MiB

| Workload | Medbun | Medplum on Node.js | Change |
| --- | ---: | ---: | ---: |
| Patient read | 337.5 [332.8, 346.7] | 614.4 [609.5, 622.4] | -45.1% |
| Search | 405.5 [379.4, 438.8] | 634.3 [631.0, 644.8] | -36.1% |
| Transaction | 351.6 [341.8, 474.6] | 626.9 [619.0, 644.0] | -43.9% |
| VM Bot | 379.3 [362.6, 393.3] | 623.8 [615.5, 633.8] | -39.2% |

## p95 latency in milliseconds

| Workload | Medbun | Medplum on Node.js | Change |
| --- | ---: | ---: | ---: |
| Patient read | 89.1 [88.5, 89.7] | 94.8 [94.1, 95.3] | -6.0% |
| Search | 94.5 [91.5, 96.5] | 101.4 [100.5, 103.5] | -6.8% |
| Transaction | 305.0 [284.0, 316.0] | 306.2 [300.7, 320.6] | -0.4% |
| VM Bot | 198.9 [197.9, 203.5] | 203.7 [198.2, 698.3] | -2.3% |

## p50 latency in milliseconds

| Workload | Medbun | Medplum on Node.js | Change |
| --- | ---: | ---: | ---: |
| Patient read | 9.6 [9.5, 10.6] | 83.5 [82.3, 84.3] | -88.5% |
| Search | 76.4 [65.3, 78.4] | 91.8 [90.7, 92.6] | -16.8% |
| Transaction | 201.0 [199.1, 206.1] | 266.0 [222.1, 283.5] | -24.4% |
| VM Bot | 118.8 [114.8, 168.5] | 183.4 [179.1, 191.8] | -35.2% |

## p99 latency in milliseconds

| Workload | Medbun | Medplum on Node.js | Change |
| --- | ---: | ---: | ---: |
| Patient read | 93.4 [92.9, 95.7] | 104.1 [101.8, 189.6] | -10.3% |
| Search | 100.7 [95.5, 107.8] | 411.2 [367.0, 516.6] | -75.5% |
| Transaction | 381.1 [293.7, 394.9] | 882.6 [308.9, 890.7] | -56.8% |
| VM Bot | 210.5 [202.7, 279.5] | 780.2 [710.8, 781.8] | -73.0% |
