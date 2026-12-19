# Bundled AOT vs Node.js

Values show the median and [minimum, maximum] of six runs per runtime. The change compares the Medbun median with the Node.js median. Only throughput favors higher values.

## Throughput in valid requests/s

| Workload | Medbun | Medplum on Node.js | Change |
| --- | ---: | ---: | ---: |
| Patient read | 330.8 [319.6, 336.1] | 225.8 [224.0, 233.3] | +46.5% |
| Search | 247.5 [243.0, 260.5] | 161.9 [152.7, 169.6] | +52.8% |
| Transaction | 61.5 [59.2, 66.8] | 41.9 [38.3, 44.3] | +46.9% |
| VM Bot | 86.4 [84.4, 92.9] | 62.7 [56.1, 66.3] | +37.7% |

## Server CPU in ms per request

| Workload | Medbun | Medplum on Node.js | Change |
| --- | ---: | ---: | ---: |
| Patient read | 1.52 [1.50, 1.57] | 2.21 [2.14, 2.23] | -31.3% |
| Search | 2.05 [1.94, 2.09] | 3.10 [2.96, 3.29] | -33.9% |
| Transaction | 8.22 [7.58, 8.52] | 12.02 [11.40, 13.08] | -31.6% |
| VM Bot | 5.85 [5.49, 5.98] | 7.98 [7.60, 8.94] | -26.7% |

## Server memory in working set, MiB

| Workload | Medbun | Medplum on Node.js | Change |
| --- | ---: | ---: | ---: |
| Patient read | 105.4 [97.2, 112.7] | 602.4 [595.2, 609.5] | -82.5% |
| Search | 105.9 [103.6, 110.6] | 643.3 [637.4, 647.6] | -83.5% |
| Transaction | 117.8 [111.8, 124.5] | 633.7 [627.4, 644.3] | -81.4% |
| VM Bot | 116.6 [108.8, 122.2] | 634.3 [619.2, 645.8] | -81.6% |

## p95 latency in milliseconds

| Workload | Medbun | Medplum on Node.js | Change |
| --- | ---: | ---: | ---: |
| Patient read | 85.3 [85.1, 85.6] | 97.0 [96.4, 97.7] | -12.1% |
| Search | 92.5 [91.8, 93.2] | 109.3 [105.4, 172.2] | -15.4% |
| Transaction | 319.1 [301.4, 371.2] | 476.1 [437.5, 882.2] | -33.0% |
| VM Bot | 268.1 [206.0, 277.1] | 294.8 [285.6, 306.1] | -9.1% |

## p50 latency in milliseconds

| Workload | Medbun | Medplum on Node.js | Change |
| --- | ---: | ---: | ---: |
| Patient read | 18.3 [18.0, 20.7] | 87.7 [87.1, 88.4] | -79.1% |
| Search | 84.8 [84.2, 85.1] | 97.4 [95.7, 99.1] | -12.9% |
| Transaction | 272.2 [219.2, 278.6] | 379.3 [373.9, 394.2] | -28.3% |
| VM Bot | 190.3 [183.1, 192.6] | 220.1 [211.8, 285.1] | -13.5% |

## p99 latency in milliseconds

| Workload | Medbun | Medplum on Node.js | Change |
| --- | ---: | ---: | ---: |
| Patient read | 89.7 [88.5, 90.7] | 101.3 [100.6, 104.4] | -11.5% |
| Search | 131.9 [99.5, 183.3] | 465.5 [372.0, 596.0] | -71.7% |
| Transaction | 396.2 [382.9, 403.5] | 903.8 [492.5, 1084.5] | -56.2% |
| VM Bot | 302.5 [298.4, 375.0] | 776.9 [721.3, 799.7] | -61.1% |
