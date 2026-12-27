import { register } from 'tsx/esm/api';
import { workerData } from 'node:worker_threads';
import '../tests/xml-dom.mjs';

// Keep stdout exclusively for the MCP transport, including while loading alphaTab.
console.log = console.info = console.debug = console.error;
register({ tsconfig: false });
if (workerData?.task === 'tabplayer-export') {
  const { renderJob } = await import('../src/mcp/jobs.ts');
  await renderJob(workerData);
} else {
  await import('../src/mcp/server.ts');
}
