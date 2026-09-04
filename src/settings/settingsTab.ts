import { App, PluginSettingTab, Setting } from 'obsidian';
import type SmartGraphPlugin from '../main';
import { GraphMode } from '../types';

export class SmartGraphSettingsTab extends PluginSettingTab {
  private plugin: SmartGraphPlugin;

  constructor(app: App, plugin: SmartGraphPlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();

    // 1. Default Initial Zoom Scale (Manual adjustment)
    new Setting(containerEl)
      .setName('Default Initial Zoom Scale')
      .setDesc('Manually set default initial camera zoom level (1.0x to 6.0x).')
      .addSlider((slider) =>
        slider
          .setLimits(1.0, 6.0, 0.2)
          .setValue(this.plugin.settings.defaultZoomLevel || 3.5)
          .onChange(async (val) => {
            this.plugin.settings.defaultZoomLevel = val;
            await this.plugin.saveSettings();
            // Instantly update canvas zoom in real time without lagging graph rebuild!
            this.plugin.updateZoomOnly(val);
          })
      );

    // 2. Follow Active Note
    new Setting(containerEl)
      .setName('Follow Active Note')
      .setDesc('Automatically update active note selection in graph when switching Obsidian tabs.')
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.followActiveNote)
          .onChange(async (val) => {
            this.plugin.settings.followActiveNote = val;
            await this.plugin.saveSettings();
          })
      );

    // 3. Focus Similarity Threshold
    new Setting(containerEl)
      .setName('Focus Similarity Threshold')
      .setDesc('Minimum vector similarity score (0.30 to 0.85) for semantic relationship discovery.')
      .addSlider((slider) =>
        slider
          .setLimits(0.3, 0.85, 0.05)
          .setValue(this.plugin.settings.focusSimilarityThreshold)
          .onChange(async (val) => {
            this.plugin.settings.focusSimilarityThreshold = val;
            await this.plugin.saveSettings();
            this.plugin.refreshView();
          })
      );

    // 4. Cluster Polygon Hull Opacity
    new Setting(containerEl)
      .setName('Cluster Polygon Hull Opacity')
      .setDesc('Fill opacity for semi-transparent cluster hulls (0.01 to 0.20).')
      .addSlider((slider) =>
        slider
          .setLimits(0.01, 0.2, 0.01)
          .setValue(this.plugin.settings.hullOpacity)
          .onChange(async (val) => {
            this.plugin.settings.hullOpacity = val;
            await this.plugin.saveSettings();
            this.plugin.refreshView();
          })
      );

    // 5. Default Graph Mode
    new Setting(containerEl)
      .setName('Default Graph Mode')
      .setDesc('Primary mode used for relationship discovery.')
      .addDropdown((dropdown) =>
        dropdown
          .addOption('neighborhood', 'Neighborhood (Semantic + Links + Tags)')
          .addOption('semantic', 'Semantic Only (Vector Similarity)')
          .addOption('links', 'Links Only (WikiLinks & Backlinks)')
          .setValue(this.plugin.settings.graphMode)
          .onChange(async (val) => {
            this.plugin.settings.graphMode = val as GraphMode;
            await this.plugin.saveSettings();
            this.plugin.refreshView();
          })
      );

    // 6. Cluster Hull Padding
    new Setting(containerEl)
      .setName('Cluster Hull Padding')
      .setDesc('How far the cluster membrane extends beyond its outermost notes (4 to 40).')
      .addSlider((slider) =>
        slider
          .setLimits(4, 40, 1)
          .setValue(this.plugin.settings.hullPadding)
          .setDynamicTooltip()
          .onChange(async (val) => {
            this.plugin.settings.hullPadding = val;
            await this.plugin.saveSettings();
            this.plugin.refreshView();
          })
      );

    // 7. Cluster Spacing
    new Setting(containerEl)
      .setName('Cluster Spacing')
      .setDesc('Distance from the focus cluster to the ring of surrounding clusters (60 to 320).')
      .addSlider((slider) =>
        slider
          .setLimits(60, 320, 10)
          .setValue(this.plugin.settings.clusterSpacing)
          .setDynamicTooltip()
          .onChange(async (val) => {
            this.plugin.settings.clusterSpacing = val;
            await this.plugin.saveSettings();
            this.plugin.refreshView();
          })
      );

    // 8. Maximum Cluster Count
    new Setting(containerEl)
      .setName('Maximum Cluster Count')
      .setDesc('Cap on how many clusters are shown. Smaller ones are folded into the cluster they link to most. Set to 0 for no limit.')
      .addSlider((slider) =>
        slider
          .setLimits(0, 12, 1)
          .setValue(this.plugin.settings.maximumClusterCount)
          .setDynamicTooltip()
          .onChange(async (val) => {
            this.plugin.settings.maximumClusterCount = val;
            await this.plugin.saveSettings();
            this.plugin.refreshView();
          })
      );

    // 9. Minimum Cluster Size
    new Setting(containerEl)
      .setName('Minimum Cluster Size')
      .setDesc('Clusters smaller than this are merged into their strongest neighbour. Notes with no connections are left on their own.')
      .addSlider((slider) =>
        slider
          .setLimits(1, 10, 1)
          .setValue(this.plugin.settings.minimumClusterSize)
          .setDynamicTooltip()
          .onChange(async (val) => {
            this.plugin.settings.minimumClusterSize = val;
            await this.plugin.saveSettings();
            this.plugin.refreshView();
          })
      );

    // 10. Max Semantic Edges Per Note
    new Setting(containerEl)
      .setName('Max Semantic Edges Per Note')
      .setDesc('Upper bound on similarity-based edges attached to a single note. WikiLinks and shared tags are not affected.')
      .addSlider((slider) =>
        slider
          .setLimits(0, 10, 1)
          .setValue(this.plugin.settings.maxSemanticEdgesPerNode)
          .setDynamicTooltip()
          .onChange(async (val) => {
            this.plugin.settings.maxSemanticEdgesPerNode = val;
            await this.plugin.saveSettings();
            this.plugin.refreshView();
          })
      );

    // 11. Max Bridges Per Cluster Pair
    new Setting(containerEl)
      .setName('Max Bridges Per Cluster Pair')
      .setDesc('How many cross-cluster connections are drawn between any two clusters (1 to 5).')
      .addSlider((slider) =>
        slider
          .setLimits(1, 5, 1)
          .setValue(this.plugin.settings.maxCrossClusterEdgesPerPair)
          .setDynamicTooltip()
          .onChange(async (val) => {
            this.plugin.settings.maxCrossClusterEdgesPerPair = val;
            await this.plugin.saveSettings();
            this.plugin.refreshView();
          })
      );

    // 12. Hide Unrelated / Unconnected Notes
    new Setting(containerEl)
      .setName('Hide Unrelated / Unconnected Notes')
      .setDesc('Only display notes with WikiLinks, shared tags, or semantic similarity above threshold. Prevents random vault notes from cluttering the graph.')
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.hideUnconnectedNodes !== false)
          .onChange(async (val) => {
            this.plugin.settings.hideUnconnectedNodes = val;
            await this.plugin.saveSettings();
            this.plugin.refreshView();
          })
      );
  }
}

