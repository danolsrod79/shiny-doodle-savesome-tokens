/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Ollys Desk contributors.
 *  Licensed under the MIT License. See LICENSE in the repository root.
 *--------------------------------------------------------------------------------------------*/

import * as cp from 'child_process';
import * as path from 'path';
import * as vscode from 'vscode';

function killTree(child: cp.ChildProcess): void {
	if (child.pid === undefined) {
		return;
	}
	if (process.platform === 'win32') {
		cp.spawn('taskkill', ['/T', '/F', '/PID', String(child.pid)], { windowsHide: true });
	} else {
		child.kill('SIGKILL');
	}
}

/**
 * Sends a prompt to Claude Code headless (`claude -p`, prompt on stdin) and returns the text it prints.
 * Same call as `scripts/Get-JournalSummary.ps1` makes.
 */
export function runClaude(root: string, prompt: string, timeoutMs: number, log: vscode.OutputChannel): Promise<string> {
	return new Promise<string>((resolve, reject) => {
		const started = Date.now();
		log.appendLine(`▶ claude -p --model sonnet (${Math.max(1, Math.round(prompt.length / 1024))} KB prompt)`);
		const child = cp.spawn(
			process.platform === 'win32' ? 'pwsh.exe' : 'pwsh',
			['-NoProfile', '-Command', '[Console]::InputEncoding = [Console]::OutputEncoding = [Text.Encoding]::UTF8; $OutputEncoding = [Text.Encoding]::UTF8; $input | claude -p --model sonnet'],
			{ cwd: root, windowsHide: true }
		);
		let stdout = '';
		let stderr = '';
		let settled = false;
		const finish = (error: string | undefined) => {
			if (settled) {
				return;
			}
			settled = true;
			clearTimeout(timer);
			const seconds = ((Date.now() - started) / 1000).toFixed(1);
			if (error) {
				log.appendLine(`✗ claude -p · ${seconds}s · ${error}`);
				reject(new Error(error));
			} else {
				log.appendLine(`✓ claude -p · ${seconds}s`);
				resolve(stdout.trim());
			}
		};
		const timer = setTimeout(() => {
			killTree(child);
			finish(`timed out after ${Math.round(timeoutMs / 1000)}s`);
		}, timeoutMs);
		child.stdout.setEncoding('utf8').on('data', (chunk: string) => stdout += chunk);
		child.stderr.setEncoding('utf8').on('data', (chunk: string) => stderr += chunk);
		child.on('error', error => finish(error.message));
		child.on('close', code => finish(code === 0 && stdout.trim() ? undefined : stderr.trim().split(/\r?\n/)[0] || `no output (exit code ${code})`));
		child.stdin.end(prompt, 'utf8');
	});
}

/**
 * Runs `scripts/<name>` from the desk repo with PowerShell and returns the JSON it prints.
 * Mirrors `RunScriptAsync` in the WPF app: hidden window, JSON taken from the first `{`,
 * the whole process tree is killed on timeout, and every run is written to the Ollys Desk log.
 */
export function runScript<T>(root: string, name: string, args: readonly string[], timeoutMs: number, log: vscode.OutputChannel): Promise<T> {
	return new Promise<T>((resolve, reject) => {
		const started = Date.now();
		const shown = args.map(a => /\s/.test(a) ? `"${a}"` : a).join(' ');
		log.appendLine(`▶ scripts\\${name} ${shown}`.trimEnd());

		const child = cp.spawn(
			process.platform === 'win32' ? 'pwsh.exe' : 'pwsh',
			['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(root, 'scripts', name), ...args],
			{ cwd: root, windowsHide: true }
		);

		let stdout = '';
		let stderr = '';
		let settled = false;
		child.stdout.setEncoding('utf8').on('data', (chunk: string) => stdout += chunk);
		child.stderr.setEncoding('utf8').on('data', (chunk: string) => stderr += chunk);

		const fail = (message: string) => {
			if (settled) {
				return;
			}
			settled = true;
			clearTimeout(timer);
			for (const line of stderr.split(/\r?\n/).filter(l => l.trim()).slice(0, 8)) {
				log.appendLine(`  ${line}`);
			}
			log.appendLine(`✗ ${name} · ${((Date.now() - started) / 1000).toFixed(1)}s · ${message}`);
			reject(new Error(message));
		};

		const timer = setTimeout(() => {
			killTree(child);
			fail(`timed out after ${Math.round(timeoutMs / 1000)}s`);
		}, timeoutMs);

		child.on('error', error => fail(error.message));
		child.on('close', code => {
			if (settled) {
				return;
			}
			const start = stdout.indexOf('{');
			if (start < 0) {
				fail(stderr.trim().split(/\r?\n/)[0] || `no JSON output (exit code ${code})`);
				return;
			}
			try {
				const result = JSON.parse(stdout.slice(start)) as T;
				settled = true;
				clearTimeout(timer);
				log.appendLine(`✓ ${name} · ${((Date.now() - started) / 1000).toFixed(1)}s · ${Math.max(1, Math.round((stdout.length - start) / 1024))} KB JSON`);
				resolve(result);
			} catch {
				fail('output was not valid JSON');
			}
		});
	});
}
