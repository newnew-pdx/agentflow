import { createServer } from 'node:net';
import { mkdtemp, mkdir, rm, writeFile, access } from 'node:fs/promises';
import { constants } from 'node:fs';
import { tmpdir } from 'node:os';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import process from 'node:process';

const STEP = 'Step18';
const KIND = 'agentchat-compatibility-spike';
const EXPECTED_BODY = 'AGENTFLOW_STEP18_SMOKE_OK';
const requestedProvider = process.env.AGENTCHAT_PROVIDER ?? 'Gemini';
const artifactRoot = path.resolve(process.cwd(), process.env.STEP18_ARTIFACT_DIR ?? 'artifacts/spikes/step18-agentchat-compat');
const runId = `step18-${new Date().toISOString().replace(/[:.]/g, '-')}-${process.pid}`;
const runDir = path.join(artifactRoot, runId);

const now = () => new Date().toISOString();
const redactPath = (value) => value?.replaceAll(process.env.USERPROFILE ?? '', '<USERPROFILE>') ?? value;

function spawnCaptured(executable, args, { timeoutMs = 30_000, cwd, env } = {}) {
  return new Promise((resolve) => {
    const startedAt = now();
    const started = Date.now();
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let terminationMethod = null;
    let settled = false;
    let child;
    let timer = null;

    const finish = (extra = {}) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve({
        startedAt,
        finishedAt: now(),
        durationMs: Date.now() - started,
        stdout,
        stderr,
        timedOut,
        terminationMethod,
        pid: child?.pid ?? null,
        ...extra,
      });
    };

    try {
      child = spawn(executable, args, { shell: false, windowsHide: true, cwd, env });
    } catch (error) {
      finish({ exitCode: null, signal: null, spawnError: String(error) });
      return;
    }
    child.stdout?.on('data', (chunk) => { stdout += chunk; });
    child.stderr?.on('data', (chunk) => { stderr += chunk; });
    child.once('error', (error) => finish({ exitCode: null, signal: null, spawnError: String(error) }));
    child.once('close', (exitCode, signal) => finish({ exitCode, signal, spawnError: null }));
    timer = setTimeout(() => {
      timedOut = true;
      terminationMethod = process.platform === 'win32' ? 'taskkill /PID <recorded-pid> /T /F' : 'SIGTERM';
      if (process.platform === 'win32' && child.pid) {
        const killer = spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { shell: false, windowsHide: true });
        killer.once('error', (error) => { stderr += `\n[timeout cleanup error] ${error}`; });
      } else {
        child.kill('SIGTERM');
      }
    }, timeoutMs);
  });
}

async function exists(candidate) {
  try { await access(candidate, constants.X_OK); return true; } catch { return false; }
}

async function findExecutable(names) {
  for (const name of names) {
    const result = await spawnCaptured('where.exe', [name], { timeoutMs: 5_000 });
    const candidate = result.stdout.split(/\r?\n/).map((line) => line.trim()).find(Boolean);
    if (candidate) return { name, path: candidate };
  }
  return null;
}

async function windowsFileVersion(executable) {
  if (process.platform !== 'win32' || !executable) return null;
  const result = await spawnCaptured('powershell.exe', [
    '-NoProfile',
    '-NonInteractive',
    '-Command',
    '& { param([string]$file) (Get-Item -LiteralPath $file).VersionInfo.ProductVersion }',
    executable,
  ], { timeoutMs: 5_000 });
  return result.exitCode === 0 ? result.stdout.trim() || null : null;
}

async function unusedPort() {
  const server = createServer();
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  const address = server.address();
  await new Promise((resolve) => server.close(resolve));
  return address.port;
}

async function portReachable(port) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 500);
  try {
    const response = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: controller.signal });
    return response.ok;
  } catch { return false; } finally { clearTimeout(timer); }
}

async function waitForPort(port, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await portReachable(port)) return true;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return false;
}

async function killRecordedTree(pid) {
  if (!pid) return false;
  if (process.platform === 'win32') {
    const result = await spawnCaptured('taskkill', ['/PID', String(pid), '/T', '/F'], { timeoutMs: 10_000 });
    return result.exitCode === 0;
  }
  try { process.kill(pid, 'SIGTERM'); return true; } catch { return false; }
}

async function runChrome(chromePath) {
  const profileDir = await mkdtemp(path.join(tmpdir(), 'agentflow-step18-chrome-'));
  const cdpPort = await unusedPort();
  const args = [
    `--remote-debugging-port=${cdpPort}`,
    `--user-data-dir=${profileDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    'about:blank',
  ];
  const startedAt = now();
  const started = Date.now();
  const child = spawn(chromePath, args, { shell: false, windowsHide: true });
  let chromeProcessEnded = false;
  child.once('close', () => { chromeProcessEnded = true; });
  const cdpReachable = await waitForPort(cdpPort);
  const killed = await killRecordedTree(child.pid);
  const exitDeadline = Date.now() + 10_000;
  while (!chromeProcessEnded && Date.now() < exitDeadline) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  const cdpPortReleased = !(await portReachable(cdpPort));
  let tempProfileRemoved = false;
  try { await rm(profileDir, { recursive: true, force: true }); tempProfileRemoved = true; } catch { /* retained in receipt */ }
  return {
    startedAt,
    finishedAt: now(),
    durationMs: Date.now() - started,
    command: { executable: chromePath, args },
    chrome: { pid: child.pid ?? null, cdpPort, userDataDir: profileDir, usedDefaultProfile: false, cdpReachable },
    cleanup: { chromeTerminationRequested: killed, chromeProcessEnded, cdpPortReleased, tempProfileRemoved },
  };
}

function receipt(scenario, payload) {
  return {
    step: STEP,
    kind: KIND,
    runId,
    scenario,
    providerUnderTest: requestedProvider,
    ...payload,
  };
}

async function writeReceipt(name, payload) {
  await writeFile(path.join(runDir, `${name}.json`), `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
}

function extractAgentChatReceipt(stdout, stderr) {
  const rawLine = `${stdout}\n${stderr}`.split(/\r?\n/).find((line) => line.includes('[receipt] AGENTCHAT_RUN')) ?? null;
  if (!rawLine) return { rawLine: null, parsed: null };
  const jsonStart = rawLine.indexOf('{');
  if (jsonStart < 0) return { rawLine, parsed: null };
  try { return { rawLine, parsed: JSON.parse(rawLine.slice(jsonStart)) }; } catch { return { rawLine, parsed: null }; }
}

function enrichResult(result, expectedBody, expectedRunId) {
  const receiptInfo = extractAgentChatReceipt(result.stdout, result.stderr);
  return {
    ...result,
    expectedBodyFound: expectedBody ? result.stdout.includes(expectedBody) || result.stderr.includes(expectedBody) : false,
    expectedRunIdFound: expectedRunId ? result.stdout.includes(expectedRunId) || result.stderr.includes(expectedRunId) : false,
    bodyInStdout: expectedBody ? result.stdout.includes(expectedBody) : false,
    bodyInStderr: expectedBody ? result.stderr.includes(expectedBody) : false,
    ansiControlCharactersPresent: /\u001B\[[0-?]*[ -/]*[@-~]/.test(`${result.stdout}${result.stderr}`),
    agentChatReceipt: receiptInfo,
  };
}

async function cdpState() {
  try {
    const response = await fetch('http://127.0.0.1:9223/json/list');
    const pages = await response.json();
    const geminiPages = pages.filter((page) => page.type === 'page' && /gemini\.google\.com/.test(page.url));
    return { reachable: response.ok, pageCount: pages.length, geminiPageCount: geminiPages.length, geminiPages: geminiPages.map((page) => ({ title: page.title, url: page.url, type: page.type })) };
  } catch (error) {
    return { reachable: false, error: String(error), pageCount: 0, geminiPageCount: 0, geminiPages: [] };
  }
}

async function main() {
  await mkdir(runDir, { recursive: true });
  const globalAgentChat = await findExecutable(['agentchat', 'agent-chat']);
  const agentChatRoot = path.resolve(process.env.AGENTCHAT_ROOT ?? 'F:/web-agent/AgentChat');
  const agentChatEntry = path.resolve(process.env.AGENTCHAT_ENTRY ?? path.join(agentChatRoot, 'skills', 'AgentChat-OneWeb', 'index.js'));
  const agentChatEnvFile = path.resolve(process.env.AGENTCHAT_ENV_FILE ?? path.join(agentChatRoot, '.env'));
  const agentChatProvider = requestedProvider;
  const entryExists = await exists(agentChatEntry);
  const agentChatCommit = entryExists
    ? await spawnCaptured('git', ['-C', agentChatRoot, 'rev-parse', 'HEAD'], { timeoutMs: 5_000 })
    : { exitCode: null, stdout: '' };
  const chromeCandidates = [
    path.join(process.env.ProgramFiles ?? '', 'Google/Chrome/Application/chrome.exe'),
    path.join(process.env['ProgramFiles(x86)'] ?? '', 'Google/Chrome/Application/chrome.exe'),
    path.join(process.env.LOCALAPPDATA ?? '', 'Google/Chrome/Application/chrome.exe'),
  ];
  const chromePath = (await Promise.all(chromeCandidates.map(async (candidate) => (await exists(candidate)) ? candidate : null))).find(Boolean) ?? null;
  const npmCli = process.platform === 'win32'
    ? path.resolve(path.dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js')
    : null;
  const npmVersion = npmCli && await exists(npmCli)
    ? await spawnCaptured(process.execPath, [npmCli, '--version'], { timeoutMs: 5_000 })
    : { exitCode: null, stdout: '' };
  const platform = {
    os: `${os.type()} ${os.release()}`,
    node: process.version,
    npm: npmVersion.exitCode === 0 ? npmVersion.stdout.trim() : null,
    agentChatCommand: globalAgentChat?.name ?? null,
    agentChatPath: globalAgentChat?.path ?? null,
    agentChatRoot,
    agentChatEntry,
    agentChatEnvFile: '<configured externally>',
    agentChatProvider,
    agentChatCommit: agentChatCommit.exitCode === 0 ? agentChatCommit.stdout.trim() : null,
    agentChatEntryExists: entryExists,
    chromePath,
  };

  const childEnv = { ...process.env, AGENTCHAT_ENV_FILE: agentChatEnvFile };
  const timeoutOnly = process.env.STEP18_TIMEOUT_ONLY === '1';
  const skipTimeout = process.env.STEP18_SKIP_TIMEOUT === '1';
  const smokeTimeout = process.env.AGENTCHAT_SMOKE_TIMEOUT ?? '180000';
  const unavailable = (message) => ({ startedAt: now(), finishedAt: now(), durationMs: 0, stdout: '', stderr: message, exitCode: null, signal: null, timedOut: false, terminationMethod: null, pid: null });
  const doctor = entryExists
    ? await spawnCaptured(process.execPath, [agentChatEntry, '--doctor'], { cwd: agentChatRoot, env: childEnv })
    : unavailable(`AgentChat OneWeb entry does not exist: ${agentChatEntry}`);
  const chromeBefore = await cdpState();
  await writeReceipt('doctor', receipt('doctor', { platform, command: { executable: entryExists ? process.execPath : null, args: entryExists ? [agentChatEntry, '--doctor'] : [] }, prompt: null, chrome: chromeBefore, result: enrichResult(doctor, null, null), cleanup: { agentChatProcessEnded: entryExists ? doctor.exitCode !== null : true } }));

  const smokeResults = [];
  for (const smokeNumber of (timeoutOnly ? [] : [1, 2])) {
    const scenario = `smoke-${smokeNumber}`;
    const isChatGpt = agentChatProvider === 'ChatGPT';
    const expectedBody = isChatGpt ? 'AGENTFLOW_STEP18_CHATGPT_OK' : EXPECTED_BODY;
    const runMarker = isChatGpt ? `RUN_ID=CHATGPT_SMOKE_${smokeNumber}` : `RUN_ID=SMOKE_${smokeNumber}`;
    const prompt = isChatGpt
      ? `This is an isolated AgentFlow Step18 ChatGPT compatibility test.\nDo not access local files or project data.\nReply with exactly:\n${expectedBody}\n${runMarker}`
      : `This is an isolated AgentFlow Step18 compatibility test.\nDo not access local files or any project data.\nReply with exactly:\n${expectedBody}\n${runMarker}`;
    const args = [agentChatEntry, `--only=${agentChatProvider}`, '--no-download-images', `--timeout=${smokeTimeout}`, prompt];
    const result = entryExists
      ? await spawnCaptured(process.execPath, args, { cwd: agentChatRoot, env: childEnv, timeoutMs: 210_000 })
      : unavailable(`AgentChat OneWeb entry does not exist: ${agentChatEntry}`);
    const enriched = enrichResult(result, expectedBody, runMarker);
    smokeResults.push(enriched);
    await writeReceipt(scenario, receipt(scenario, {
      platform,
      command: { executable: entryExists ? process.execPath : null, args: entryExists ? args : [] },
      prompt,
      chrome: { pid: null, cdpPort: null, userDataDir: null, usedDefaultProfile: false },
      result: enriched,
      cleanup: { agentChatProcessEnded: result.exitCode !== null, chromeProcessEnded: false, cdpPortReleased: false, tempProfileRemoved: false },
    }));
  }

  const timeoutPrompt = 'This is an isolated timeout test. Reply with AGENTFLOW_STEP18_TIMEOUT_SHOULD_NOT_COMPLETE.';
  const runTimeout = async (timeoutValue) => {
    const args = [agentChatEntry, `--only=${agentChatProvider}`, '--no-download-images', `--timeout=${timeoutValue}`, timeoutPrompt];
    const result = entryExists
      ? await spawnCaptured(process.execPath, args, { cwd: agentChatRoot, env: childEnv, timeoutMs: timeoutValue <= 1 ? 30_000 : 130_000 })
      : unavailable(`AgentChat OneWeb entry does not exist: ${agentChatEntry}`);
    return { timeoutValue, args, result: enrichResult(result, 'AGENTFLOW_STEP18_TIMEOUT_SHOULD_NOT_COMPLETE', null) };
  };
  let timeoutRun = null;
  if (!skipTimeout) {
    timeoutRun = await runTimeout(Number(process.env.STEP18_TIMEOUT_VALUE ?? 100));
    if (timeoutRun.timeoutValue !== 1 && (timeoutRun.result.expectedBodyFound || timeoutRun.result.timedOut)) timeoutRun = await runTimeout(1);
    await writeReceipt('timeout', receipt('timeout', {
      platform,
      command: { executable: entryExists ? process.execPath : null, args: entryExists ? timeoutRun.args : [] },
      prompt: timeoutPrompt,
      chrome: { pid: null, cdpPort: 9223, userDataDir: '<managed externally>', usedDefaultProfile: false },
      result: timeoutRun.result,
      cleanup: { agentChatProcessEnded: timeoutRun.result.exitCode !== null, chromeProcessEnded: false, cdpPortReleased: false, tempProfileRemoved: false },
      configuredTimeoutMs: timeoutRun.timeoutValue,
    }));
  }

  const chromeAfter = await cdpState();
  await writeReceipt('chrome-state', receipt('chrome-state', { platform, command: { executable: null, args: [] }, prompt: null, chrome: { pid: null, cdpPort: 9223, userDataDir: '<managed externally>', usedDefaultProfile: false, before: chromeBefore, after: chromeAfter }, result: { exitCode: null, signal: null, timedOut: false, stdout: '', stderr: '', expectedBodyFound: false }, cleanup: {} }));
  const summary = { runId, artifactDirectory: runDir, providerUnderTest: agentChatProvider, agentChatEntryExists: entryExists, agentChatCommit: platform.agentChatCommit, chromePath, doctorExitCode: doctor.exitCode, smokeExitCodes: smokeResults.map((result) => result.exitCode), timeoutExitCode: timeoutRun?.result.exitCode ?? null, timeoutValue: timeoutRun?.timeoutValue ?? null, chromeCdpReachableAfter: chromeAfter.reachable };
  await writeFile(path.join(runDir, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`, 'utf8');
  console.log(JSON.stringify({ ...summary, artifactDirectory: redactPath(summary.artifactDirectory), chromePath: redactPath(chromePath) }, null, 2));
}

main().catch(async (error) => {
  await mkdir(runDir, { recursive: true });
  await writeFile(path.join(runDir, 'fatal-error.json'), `${JSON.stringify({ step: STEP, kind: KIND, runId, error: String(error) }, null, 2)}\n`, 'utf8');
  console.error(error);
  process.exitCode = 1;
});
