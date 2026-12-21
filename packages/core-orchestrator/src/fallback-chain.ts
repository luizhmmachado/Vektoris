/**
 * Default priority queue. Paid keys sit late on purpose: free tiers are exhausted
 * first, then the user's paid fallback, then the local model.
 */
export const DEFAULT_FALLBACK_CHAIN = [
  'openrouter',
  'freeai',
  'deepai',
  'google-ai-studio',
  'cerebras',
  'groq',
  'github-models',
  'opencode-cli',
  'codex-cli',
  'copilot-cli',
  'nvidia-nim',
  'mistral',
  'cloudflare-workers-ai',
  'openai',
  'ollama',
] as const;

export type DefaultFallbackProviderId = (typeof DEFAULT_FALLBACK_CHAIN)[number];

export class FallbackChain {
  private order: string[];

  constructor(order: readonly string[] = DEFAULT_FALLBACK_CHAIN) {
    this.order = FallbackChain.validate(order);
  }

  get ids(): readonly string[] {
    return this.order;
  }

  get length(): number {
    return this.order.length;
  }

  has(providerId: string): boolean {
    return this.order.includes(providerId);
  }

  indexOf(providerId: string): number {
    return this.order.indexOf(providerId);
  }

  /**
   * Replace the chain preserving set equality. Used by the draggable chain editor.
   */
  reorder(nextOrder: readonly string[]): void {
    const validated = FallbackChain.validate(nextOrder);
    if (validated.length !== this.order.length) {
      throw new Error('Reordered chain must keep the same number of providers');
    }
    const current = new Set(this.order);
    for (const id of validated) {
      if (!current.has(id)) {
        throw new Error(`Cannot add unknown provider "${id}" while reordering; use add/remove`);
      }
    }
    this.order = validated;
  }

  move(providerId: string, toIndex: number): void {
    const fromIndex = this.order.indexOf(providerId);
    if (fromIndex === -1) throw new Error(`Provider "${providerId}" is not in the chain`);
    if (!Number.isInteger(toIndex) || toIndex < 0 || toIndex >= this.order.length) {
      throw new Error(`Invalid chain index ${toIndex}`);
    }
    if (fromIndex === toIndex) return;
    const [moved] = this.order.splice(fromIndex, 1);
    if (!moved) throw new Error(`Provider "${providerId}" is not in the chain`);
    this.order.splice(toIndex, 0, moved);
  }

  add(providerId: string, position: number = this.order.length): void {
    if (this.has(providerId)) throw new Error(`Provider "${providerId}" is already in the chain`);
    const bounded = Math.max(0, Math.min(position, this.order.length));
    this.order.splice(bounded, 0, providerId);
  }

  remove(providerId: string): void {
    if (this.order.length <= 1) throw new Error('Fallback chain must keep at least one provider');
    const index = this.order.indexOf(providerId);
    if (index === -1) throw new Error(`Provider "${providerId}" is not in the chain`);
    this.order.splice(index, 1);
  }

  after(providerId: string): readonly string[] {
    const index = this.order.indexOf(providerId);
    return index === -1 ? [...this.order] : this.order.slice(index + 1);
  }

  snapshot(): string[] {
    return [...this.order];
  }

  private static validate(order: readonly string[]): string[] {
    if (order.length === 0) throw new Error('Fallback chain must contain at least one provider');
    const seen = new Set<string>();
    for (const id of order) {
      if (typeof id !== 'string' || id.trim().length === 0) {
        throw new Error('Fallback chain contains an invalid provider id');
      }
      if (seen.has(id)) throw new Error(`Fallback chain contains duplicate provider "${id}"`);
      seen.add(id);
    }
    return [...order];
  }
}
