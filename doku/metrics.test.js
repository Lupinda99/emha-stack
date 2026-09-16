const { test } = require("node:test");
const assert = require("node:assert/strict");
const m = require("./metrics");

test("Anfragen werden nach Statusklasse gezählt und die Dauer summiert", () => {
  m.observeRequest(200, 12);
  m.observeRequest(404, 3);
  m.observeRequest(500, 40);
  const text = m.render({ commands_queued: 2 });
  assert.match(text, /http_requests_total\{class="2xx"\} 1/);
  assert.match(text, /http_requests_total\{class="4xx"\} 1/);
  assert.match(text, /http_requests_total\{class="5xx"\} 1/);
  assert.match(text, /http_request_duration_ms_sum 55/);
  assert.match(text, /commands_queued 2/);
});

test("Zähler mit und ohne Label", () => {
  m.inc("agent_heartbeats_total");
  m.inc("agent_command_results_total", "success");
  const text = m.render({});
  assert.match(text, /agent_heartbeats_total 1/);
  assert.match(text, /agent_command_results_total\{status="success"\} 1/);
});

test("kaputte Gauges werden zu 0, nie zu NaN", () => {
  assert.match(m.render({ x_y: NaN }), /x_y 0/);
});
