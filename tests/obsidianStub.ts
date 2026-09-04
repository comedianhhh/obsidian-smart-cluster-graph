/**
 * Stand-in for the `obsidian` module, which only exists inside the Obsidian
 * runtime. The runner aliases `obsidian` to this file so plugin modules can be
 * imported by tests; only the names our source files import need to exist.
 */
export class App {}
export class TFile {}
export class Menu {}
export class ItemView {}
export class WorkspaceLeaf {}
export class PluginSettingTab {}
export class Setting {}
export function setIcon(): void {
  /* no-op */
}
