/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Ollys Desk contributors.
 *  Licensed under the MIT License. See LICENSE in the repository root.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';

/** One row of a Ollys Desk sidebar tree. Clicking it runs `command` with the node itself as the first argument unless `args` is given. */
export interface TreeNode {
	readonly label: string;
	readonly id?: string;
	readonly description?: string;
	readonly tooltip?: string;
	/** Codicon id. */
	readonly icon?: string;
	/** Theme colour id for the icon. */
	readonly color?: string;
	readonly command?: string;
	readonly args?: readonly unknown[];
	readonly contextValue?: string;
	readonly children?: readonly TreeNode[];
	readonly collapsed?: boolean;
}

/** A native tree view whose rows come from a function. Call `refresh()` when the data behind it changes. */
export class DeskTree implements vscode.TreeDataProvider<TreeNode> {

	private readonly changed = new vscode.EventEmitter<void>();
	readonly onDidChangeTreeData = this.changed.event;

	constructor(private readonly roots: () => TreeNode[]) { }

	refresh(): void {
		this.changed.fire();
	}

	getTreeItem(node: TreeNode): vscode.TreeItem {
		const item = new vscode.TreeItem(node.label, node.children
			? (node.collapsed ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.Expanded)
			: vscode.TreeItemCollapsibleState.None);
		item.description = node.description;
		item.tooltip = node.tooltip;
		item.contextValue = node.contextValue;
		if (node.icon) {
			item.iconPath = new vscode.ThemeIcon(node.icon, node.color ? new vscode.ThemeColor(node.color) : undefined);
		}
		if (node.command) {
			item.command = { command: node.command, title: node.label, arguments: node.args ? [...node.args] : [node] };
		}
		return item;
	}

	getChildren(node?: TreeNode): TreeNode[] {
		return node ? [...node.children ?? []] : this.roots();
	}
}
