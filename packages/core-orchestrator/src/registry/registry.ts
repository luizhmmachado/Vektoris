import { ALL_PRESETS, FREE_CLOUD_PRESETS } from './presets.js';
import type { PresetTier, ProviderPreset } from './presets.js';

export class PresetRegistry {
  private readonly presets = new Map<string, ProviderPreset>();

  constructor(presets: readonly ProviderPreset[] = ALL_PRESETS) {
    for (const preset of presets) {
      if (this.presets.has(preset.id)) {
        throw new Error(`Duplicate provider preset "${preset.id}"`);
      }
      this.presets.set(preset.id, preset);
    }
  }

  get(providerId: string): ProviderPreset | undefined {
    return this.presets.get(providerId);
  }

  require(providerId: string): ProviderPreset {
    const preset = this.presets.get(providerId);
    if (!preset) throw new Error(`Unknown provider preset "${providerId}"`);
    return preset;
  }

  list(): readonly ProviderPreset[] {
    return [...this.presets.values()];
  }

  byTier(tier: PresetTier): ProviderPreset[] {
    return this.list().filter((preset) => preset.tier === tier);
  }

  freeCloud(): ProviderPreset[] {
    return this.list().filter((preset) => FREE_CLOUD_PRESETS.some((free) => free.id === preset.id));
  }

  cli(): ProviderPreset[] {
    return this.list().filter((preset) => preset.transport === 'cli');
  }

  has(providerId: string): boolean {
    return this.presets.has(providerId);
  }
}

export const defaultPresetRegistry = new PresetRegistry();
