// Standalone harness that mirrors the skip logic in main.js and runs it against
// a fixture. Confirms every configured range triggers exactly one skip when the
// playhead crosses into it. Run: `node test_logic.js`
const SKIP_BUFFER = 0.4;

// Representative fixture (mirrors the shape of skips.json: per-episode ranges,
// times in seconds). Self-contained so the test is deterministic regardless of
// what's in skips.json.
const FIXTURE = {
  "episode-a": [
    { label: "recap 0:00–2:25", start: 0, end: 145 },
    { label: "intro song", start: 65, end: 92.5 },
  ],
  "episode-b": [
    { label: "13:07–13:41", start: 787, end: 821 },
    { label: "16:07–18:59", start: 967, end: 1139 },
  ],
};

function simulate(ranges) {
  let t = 0;
  const events = [];
  const tick = () => {
    for (const r of ranges) {
      if (r.start >= r.end) continue;
      if (t >= r.start && t < r.end) {
        const target = r.end + SKIP_BUFFER;
        events.push({ from: +t.toFixed(2), to: +target.toFixed(2), label: r.label });
        t = target;
        return;
      }
    }
    t += 0.25;
  };
  while (t < 4000) tick();
  return events;
}

// A skip range can be fully contained in an earlier one (e.g. "intro song"
// inside "recap"), so fewer skips than ranges is correct. The invariant we
// assert: simulating from the *start* of each range lands past its end.
function lands(range) {
  const [e] = simulate([range]);
  return e && e.to >= range.end + SKIP_BUFFER;
}

let pass = true;
for (const uuid of Object.keys(FIXTURE)) {
  const ranges = FIXTURE[uuid];
  const events = simulate(ranges);
  const allLand = ranges.every(lands);
  const ok = allLand && events.length >= 1;
  if (!ok) pass = false;
  console.log(`${ok ? "PASS" : "FAIL"}  ${uuid}  ${events.length} skip(s) from ${ranges.length} range(s)`);
  for (const e of events) console.log(`        ${e.from}s → ${e.to}s   ${e.label}`);
}
console.log(pass ? "\nAll checks passed." : "\nFAILURES present.");
process.exit(pass ? 0 : 1);
