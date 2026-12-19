import unittest

from verify_telemetry import METRICS, PREFIX, verify


class TelemetryTests(unittest.TestCase):
    def setUp(self):
        self.state = {'ExitCode': 0, 'OOMKilled': False}
        self.spans = [
            dict(id='http', parent='caller', scope=PREFIX + 'http', name='GET /fhir/R4/{*splat}'),
            dict(id='route', parent='http', scope=PREFIX + 'express'),
            dict(id='sql', parent='route', scope=PREFIX + 'pg', name='pg.query:SELECT medplum'),
            dict(id='redis', parent='route', scope=PREFIX + 'ioredis'),
        ]
        self.report = dict(traceRequests=2, metricRequests=1, decodeErrors=[], probe=self.spans,
                           metrics=dict.fromkeys(METRICS, 1))

    def test_accepts_out_of_order_spans(self):
        self.spans.reverse()
        verify(self.report, 'caller', self.state)

    def test_requires_named_route_and_incoming_context(self):
        with self.assertRaisesRegex(ValueError, 'traceparent'):
            verify(self.report, 'other', self.state)
        self.spans[0]['name'] = 'GET'
        with self.assertRaisesRegex(ValueError, 'named FHIR'):
            verify(self.report, 'caller', self.state)

    def test_requires_express_and_nested_database_spans(self):
        for i, key, value in [(1, 'scope', PREFIX + 'other'), (2, 'parent', 'http'),
                              (3, 'parent', 'http'), (2, 'name', 'pg-pool.connect')]:
            original = self.spans[i][key]
            with self.subTest(index=i, value=value), self.assertRaises(ValueError):
                self.spans[i][key] = value
                verify(self.report, 'caller', self.state)
            self.spans[i][key] = original

    def test_rejects_duplicate_and_disconnected_spans(self):
        self.spans.append(self.spans[-1])
        with self.assertRaisesRegex(ValueError, 'duplicate'):
            verify(self.report, 'caller', self.state)
        self.spans[-1] = dict(id='extra', parent='missing', scope=PREFIX + 'pg')
        with self.assertRaisesRegex(ValueError, 'Disconnected'):
            verify(self.report, 'caller', self.state)

    def test_requires_decodable_exports_and_actual_data_points(self):
        for invalid in [dict(traceRequests=0), dict(metricRequests=0), dict(decodeErrors=['invalid']),
                        dict(metrics={}), dict(metrics=self.report['metrics'] | {METRICS[0]: 0})]:
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                verify(self.report | invalid, 'caller', self.state)

    def test_rejects_failed_shutdown(self):
        for invalid in [dict(ExitCode=137), dict(OOMKilled=True)]:
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                verify(self.report, 'caller', self.state | invalid)
