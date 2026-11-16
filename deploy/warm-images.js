// Runs inside the app container (see warm-images.sh): reads image paths, one per line, from stdin and
// asks the app's own image optimizer for each one at each width, so the resized copies are cached
// before a customer asks for them. Sends the same Accept header a browser does, because the cache
// is keyed by the format that header negotiates.
const widths = (process.env.WIDTHS || "384 640 750 828").split(/\s+/).filter(Boolean);
const QUALITY = 75; // next/image default, which is what the pages request
const CONCURRENCY = 2; // one vCPU: leave room for customers

let input = "";
process.stdin.setEncoding("utf8");
for await (const chunk of process.stdin) input += chunk;
const paths = [...new Set(input.split("\n").map((s) => s.trim()).filter((s) => s.startsWith("/")))];

const jobs = paths.flatMap((p) => widths.map((w) => ({ p, w })));
const stats = { ok: 0, failed: 0 };
const failures = [];
let next = 0;

async function worker() {
  while (next < jobs.length) {
    const { p, w } = jobs[next++];
    const url = `http://127.0.0.1:${process.env.PORT || 3000}/_next/image?url=${encodeURIComponent(p)}&w=${w}&q=${QUALITY}`;
    try {
      const res = await fetch(url, {
        headers: { accept: "image/webp,image/avif;q=0.5,image/*;q=0.8,*/*;q=0.5" },
        signal: AbortSignal.timeout(60_000),
      });
      await res.arrayBuffer();
      if (res.ok) stats.ok++;
      else {
        stats.failed++;
        failures.push(`${res.status} ${p} w=${w}`);
      }
    } catch (e) {
      stats.failed++;
      failures.push(`${e.name} ${p} w=${w}`);
    }
  }
}

const started = Date.now();
await Promise.all(Array.from({ length: CONCURRENCY }, worker));
console.log(
  `warmed ${paths.length} images at widths ${widths.join(",")}: ${stats.ok} ok, ${stats.failed} failed in ${Math.round((Date.now() - started) / 1000)}s`,
);
for (const f of failures.slice(0, 10)) console.log(`  failed: ${f}`);
