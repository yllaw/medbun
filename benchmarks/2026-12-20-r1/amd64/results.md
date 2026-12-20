# Paired results

Values show the median and [minimum, maximum] of five runs per runtime. The change compares the Medbun median with the Node.js median. Only throughput favors higher values.

## Throughput in valid requests/s

| Workload | Medbun | Medplum on Node.js | Change |
| --- | ---: | ---: | ---: |
| Patient read | 495.7 [490.9, 505.7] | 290.9 [289.5, 295.9] | +70.4% |
| Search | 354.8 [349.0, 357.2] | 198.0 [192.1, 203.1] | +79.2% |
| Transaction | 100.2 [94.5, 102.1] | 62.8 [61.2, 65.7] | +59.6% |
| VM Bot | 139.7 [130.2, 147.9] | 92.6 [84.3, 94.0] | +50.8% |

## Server CPU in ms per request

| Workload | Medbun | Medplum on Node.js | Change |
| --- | ---: | ---: | ---: |
| Patient read | 1.01 [0.99, 1.02] | 1.71 [1.68, 1.71] | -41.0% |
| Search | 1.42 [1.41, 1.45] | 2.51 [2.46, 2.60] | -43.4% |
| Transaction | 5.04 [4.95, 5.34] | 7.99 [7.65, 8.21] | -36.9% |
| VM Bot | 3.62 [3.48, 3.90] | 5.43 [5.35, 5.99] | -33.3% |

## Server memory in working set, MiB

| Workload | Medbun | Medplum on Node.js | Change |
| --- | ---: | ---: | ---: |
| Patient read | 90.9 [84.5, 104.7] | 620.3 [606.7, 632.7] | -85.3% |
| Search | 108.5 [86.8, 116.2] | 649.0 [635.2, 652.8] | -83.3% |
| Transaction | 94.8 [90.7, 100.1] | 655.2 [643.0, 659.9] | -85.5% |
| VM Bot | 99.5 [95.5, 104.1] | 643.6 [627.3, 650.7] | -84.5% |

## p95 latency in milliseconds

| Workload | Medbun | Medplum on Node.js | Change |
| --- | ---: | ---: | ---: |
| Patient read | 86.0 [85.6, 86.5] | 94.8 [94.3, 95.7] | -9.2% |
| Search | 88.2 [87.5, 90.2] | 99.5 [98.5, 102.0] | -11.4% |
| Transaction | 195.9 [195.0, 199.6] | 304.4 [300.2, 311.4] | -35.6% |
| VM Bot | 176.5 [172.1, 180.6] | 196.9 [193.5, 698.7] | -10.3% |

## p50 latency in milliseconds

| Workload | Medbun | Medplum on Node.js | Change |
| --- | ---: | ---: | ---: |
| Patient read | 8.1 [8.0, 8.3] | 83.5 [82.1, 83.8] | -90.2% |
| Search | 14.3 [14.1, 14.6] | 91.8 [91.3, 92.6] | -84.4% |
| Transaction | 177.0 [173.4, 182.8] | 221.4 [219.0, 262.5] | -20.1% |
| VM Bot | 104.5 [103.3, 108.5] | 176.3 [173.6, 180.6] | -40.7% |

## p99 latency in milliseconds

| Workload | Medbun | Medplum on Node.js | Change |
| --- | ---: | ---: | ---: |
| Patient read | 88.5 [88.4, 90.1] | 102.2 [101.0, 103.5] | -13.4% |
| Search | 126.5 [123.3, 130.2] | 598.0 [508.4, 600.1] | -78.8% |
| Transaction | 217.7 [203.9, 268.3] | 764.1 [322.1, 819.1] | -71.5% |
| VM Bot | 199.6 [183.0, 262.6] | 715.9 [702.2, 774.0] | -72.1% |
