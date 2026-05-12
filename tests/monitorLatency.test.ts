import test from 'node:test';
import assert from 'node:assert/strict';
import {
  formatMonitorLatencySeconds,
  resolveMonitorLogLatencyMetrics,
} from '../src/utils/monitor.ts';

test('请求日志耗时应同时保留总耗时和首字耗时', () => {
  const metrics = resolveMonitorLogLatencyMetrics({
    total_duration_ms: 7400,
    first_token_latency_ms: 320,
  });

  assert.deepEqual(metrics, {
    totalDurationMs: 7400,
    firstTokenLatencyMs: 320,
  });
});

test('请求日志耗时缺失时应归零', () => {
  const metrics = resolveMonitorLogLatencyMetrics({});

  assert.deepEqual(metrics, {
    totalDurationMs: 0,
    firstTokenLatencyMs: 0,
  });
});

test('耗时展示应始终使用秒单位', () => {
  assert.equal(formatMonitorLatencySeconds(320), '0.3s');
  assert.equal(formatMonitorLatencySeconds(7400), '7.4s');
  assert.equal(formatMonitorLatencySeconds(61234), '61.2s');
  assert.equal(formatMonitorLatencySeconds(0), '-');
});
