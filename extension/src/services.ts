/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Ollys Desk contributors.
 *  Licensed under the MIT License. See LICENSE in the repository root.
 *--------------------------------------------------------------------------------------------*/

import * as http from 'http';
import * as https from 'https';
import * as net from 'net';
import * as vscode from 'vscode';
import { deskSetting } from './repo';
import { createDeskTerminal } from './terminals';

// Local services from the `devdesk.services` setting. Status comes from a port check and an
// optional health ping. Start runs the configured command in a "script" terminal; Stop closes
// that terminal, so only services started from here can be stopped from here.

interface ServiceConfig {
	name: string;
	cwd: string;
	start: string;
	port: number;
	healthUrl?: string;
}

export interface ServiceStatus {
	name: string;
	port: number;
	up: boolean;
	/** HTTP status of the health URL, 0 when it did not answer, undefined when none is configured. */
	health?: number;
	startedHere: boolean;
}

function portOpen(port: number): Promise<boolean> {
	return new Promise(resolve => {
		const socket = net.connect({ host: '127.0.0.1', port });
		const finish = (open: boolean) => {
			socket.destroy();
			resolve(open);
		};
		socket.setTimeout(600);
		socket.once('connect', () => finish(true));
		socket.once('timeout', () => finish(false));
		socket.once('error', () => finish(false));
	});
}

function ping(url: string): Promise<number> {
	return new Promise(resolve => {
		try {
			const request = (url.startsWith('https:') ? https : http).get(url, { timeout: 1500 }, response => {
				response.resume();
				resolve(response.statusCode ?? 0);
			});
			request.once('timeout', () => request.destroy());
			request.once('error', () => resolve(0));
		} catch {
			resolve(0);
		}
	});
}

export class Services {

	private readonly terminals = new Map<string, vscode.Terminal>();

	constructor(context: vscode.ExtensionContext) {
		context.subscriptions.push(vscode.window.onDidCloseTerminal(terminal => {
			for (const [name, t] of this.terminals) {
				if (t === terminal) {
					this.terminals.delete(name);
				}
			}
		}));
	}

	private configured(): ServiceConfig[] {
		const value = deskSetting<ServiceConfig[]>('services', []);
		return (Array.isArray(value) ? value : []).filter(s => s && typeof s.name === 'string' && Number.isInteger(s.port) && s.port > 0 && s.port < 65536);
	}

	async status(): Promise<ServiceStatus[]> {
		return Promise.all(this.configured().map(async s => {
			const [up, health] = await Promise.all([
				portOpen(s.port),
				s.healthUrl && /^https?:\/\//i.test(s.healthUrl) ? ping(s.healthUrl) : Promise.resolve(undefined),
			]);
			return { name: s.name, port: s.port, up, health, startedHere: this.terminals.has(s.name) };
		}));
	}

	start(name: string): void {
		const service = this.configured().find(s => s.name === name);
		if (!service || !service.start || !service.cwd) {
			return;
		}
		const existing = this.terminals.get(name);
		if (existing) {
			existing.show();
			return;
		}
		this.terminals.set(name, createDeskTerminal({ role: 'script', name: `service · ${name}`, cwd: service.cwd, command: service.start }));
	}

	stop(name: string): void {
		this.terminals.get(name)?.dispose();
		this.terminals.delete(name);
	}

	showLogs(name: string): void {
		this.terminals.get(name)?.show();
	}
}
