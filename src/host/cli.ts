/**
 * tukesburry CLI
 *   serve  [projectDir]   Engine host: editor GUI + MCP (Streamable HTTP at /mcp) + preview.
 *   mcp    [projectDir]   MCP over stdio. Shares state with a running host on --port if there is one,
 *                         otherwise starts the host in-process (the editor is then available too).
 *   export <projectDir>   Headless build of the website (add --test to browser-test the output).
 */
import { resolve } from 'node:path';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {
  CallToolRequestSchema, ListResourcesRequestSchema, ListToolsRequestSchema, ReadResourceRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import { closeBrowser } from './browser';
import { createMcpServer } from './mcp';
import { VERSION, startHost } from './server';

// Logs never go to stdout: stdout is the MCP channel in stdio mode.
const log = (...a: unknown[]) => console.error('[tukesburry]', ...a);

function parse(argv: string[]) {
  const flags: Record<string, string | boolean> = {};
  const pos: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const [k, v] = a.slice(2).split('=');
      if (v !== undefined) flags[k] = v;
      else if (argv[i + 1] && !argv[i + 1].startsWith('--') && ['port', 'projects', 'host', 'autosave'].includes(k)) flags[k] = argv[++i];
      else flags[k] = true;
    } else pos.push(a);
  }
  return { cmd: pos[0] ?? 'help', args: pos.slice(1), flags };
}

async function ping(port: number): Promise<boolean> {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/api/ping`, { signal: AbortSignal.timeout(800) });
    const j = (await r.json()) as { app?: string };
    return j.app === 'tukesburry';
  } catch {
    return false;
  }
}

async function main() {
  const { cmd, args, flags } = parse(process.argv.slice(2));
  const port = Number(flags.port ?? process.env.TK_PORT ?? 7777);
  const projectsRoot = resolve(String(flags.projects ?? process.env.TK_PROJECTS ?? 'projects'));
  const autosave = flags['no-autosave'] ? 0 : Number(flags.autosave ?? 30);
  const dataDir = process.env.TK_DATA_DIR || undefined;

  if (cmd === 'serve') {
    const host = await startHost({ port, host: String(flags.host ?? '127.0.0.1'), projectsRoot, autosaveSeconds: autosave, dataDir, log });
    if (args[0]) await host.session.open(resolve(args[0]));
    log(`engine host ${VERSION} on ${host.url}`);
    log(`  editor:  ${host.url}/`);
    log(`  MCP:     ${host.url}/mcp   (Streamable HTTP)`);
    log(`  preview: ${host.url}/preview/`);
    log(`  project: ${host.session.dir ?? '(none open — create one in the editor or via MCP project_create)'}`);
    const stop = async () => {
      if (host.session.dir && host.session.engine.dirty) await host.session.save().catch(() => undefined);
      await host.close();
      await closeBrowser();
      process.exit(0);
    };
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
    return;
  }

  if (cmd === 'mcp') {
    if (!flags.standalone && (await ping(port))) {
      // Proxy to the running host so the agent edits the same live project as the editor.
      log(`connecting stdio MCP to running host on port ${port}`);
      const client = new Client({ name: 'tukesburry-stdio-bridge', version: VERSION });
      await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`)));
      if (args[0]) await client.callTool({ name: 'project_open', arguments: { dir: resolve(args[0]) } });
      const server = new Server({ name: 'tukesburry', version: VERSION }, { capabilities: { tools: {}, resources: {} }, instructions: client.getInstructions() });
      const long = { timeout: 30 * 60 * 1000, resetTimeoutOnProgress: true };
      server.setRequestHandler(ListToolsRequestSchema, (r) => client.listTools(r.params));
      server.setRequestHandler(CallToolRequestSchema, (r) => client.callTool(r.params, undefined, long) as any);
      server.setRequestHandler(ListResourcesRequestSchema, (r) => client.listResources(r.params));
      server.setRequestHandler(ReadResourceRequestSchema, (r) => client.readResource(r.params));
      await server.connect(new StdioServerTransport());
      return;
    }
    // In-process host (port 0 = any free port when the requested one is busy with something else)
    let host;
    try {
      host = await startHost({ port, projectsRoot, autosaveSeconds: autosave, dataDir, log });
    } catch {
      host = await startHost({ port: 0, projectsRoot, autosaveSeconds: autosave, dataDir, log });
    }
    if (args[0]) await host.session.open(resolve(args[0])).catch((e) => log('could not open project:', e.message));
    log(`stdio MCP ready; editor for this session at ${host.url}/`);
    const server = createMcpServer(host.services);
    const transport = new StdioServerTransport();
    transport.onclose = async () => {
      if (host.session.dir && host.session.engine.dirty) await host.session.save().catch(() => undefined);
      await host.close();
      await closeBrowser();
      process.exit(0);
    };
    await server.connect(transport);
    return;
  }

  if (cmd === 'export') {
    if (!args[0]) throw new Error('usage: tukesburry export <projectDir> [--force] [--test]');
    const host = await startHost({ port: 0, projectsRoot, dataDir, log });
    try {
      await host.session.open(resolve(args[0]));
      const report = await host.services.exporter.build({ force: !!flags.force, onProgress: (p) => log(`${p.stage} ${Math.round(p.progress * 100)}% ${p.message ?? ''}`) });
      for (const i of report.issues.filter((x) => x.severity !== 'info')) log(`${i.severity.toUpperCase()} ${i.where}: ${i.message}`);
      for (const w of report.warnings) log(`warning: ${w}`);
      if (!report.ok) {
        log('export failed');
        process.exitCode = 1;
        return;
      }
      log(`exported ${report.totals.files} files, ${(report.totals.bytes / 1048576).toFixed(2)} MB (${(report.totals.gzipBytes / 1048576).toFixed(2)} MB gzipped) to ${report.outDir}`);
      if (flags.test) {
        const t = await host.services.exporter.test();
        for (const r of t.results) log(`${r.pass ? 'PASS' : 'FAIL'} ${r.page} [${r.profile}] load ${r.loadMs}ms ready ${r.readyMs ?? '-'}ms ${((r.consoleErrors as string[]) ?? []).join(' | ')} ${((r.failedRequests as string[]) ?? []).join(' | ')}`);
        if (!t.pass) process.exitCode = 1;
      }
    } finally {
      await host.close();
      await closeBrowser();
    }
    return;
  }

  console.error(`tukesburry ${VERSION}
usage:
  tukesburry serve  [projectDir] [--port 7777] [--projects ./projects] [--autosave 30 | --no-autosave]
  tukesburry mcp    [projectDir] [--port 7777] [--standalone]
  tukesburry export <projectDir> [--force] [--test]`);
}

main().catch((e) => {
  log(e?.stack ?? e);
  process.exit(1);
});
