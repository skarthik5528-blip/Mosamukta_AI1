import { existsSync } from 'node:fs';
import path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';

const port = Number(process.env.PIPER_PORT) || 8788;
export const PIPER_SERVICE_URL = `http://127.0.0.1:${port}`;

let worker: ChildProcess | null = null;

function getPythonCommand(): { command: string; args: string[] } {
  if (process.env.PIPER_PYTHON?.trim()) {
    return { command: process.env.PIPER_PYTHON.trim(), args: [] };
  }

  const windowsPython = path.resolve(process.cwd(), '.venv', 'Scripts', 'python.exe');
  const unixPython = path.resolve(process.cwd(), '.venv', 'bin', 'python');
  if (existsSync(windowsPython)) return { command: windowsPython, args: [] };
  if (existsSync(unixPython)) return { command: unixPython, args: [] };
  if (process.platform === 'win32') return { command: 'py', args: ['-3'] };
  return { command: 'python3', args: [] };
}

export function startPiperWorker(): void {
  if (worker && worker.exitCode === null) return;

  const python = getPythonCommand();
  const scriptPath = path.resolve(process.cwd(), 'server', 'piper_service.py');
  const child = spawn(
    python.command,
    [...python.args, scriptPath],
    {
      cwd: process.cwd(),
      env: { ...process.env, PIPER_PORT: String(port) },
      stdio: ['ignore', 'ignore', 'inherit'],
      windowsHide: true,
    }
  );
  worker = child;

  child.once('error', (error) => {
    if (worker === child) worker = null;
    console.error(`Piper worker failed to start: ${error.message}`);
  });
  child.once('exit', (code, signal) => {
    if (worker === child) worker = null;
    console.error(`Piper worker exited (code=${code ?? 'none'}, signal=${signal ?? 'none'}).`);
  });
}

export function stopPiperWorker(): void {
  const child = worker;
  worker = null;
  if (child && child.exitCode === null) child.kill();
}
