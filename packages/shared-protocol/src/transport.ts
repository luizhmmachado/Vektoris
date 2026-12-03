import { bridgeEventSchema, bridgeCommandSchema, type BridgeCommand, type BridgeEvent, type BridgeEventHandler, type BridgeConnectionHandler, type BridgeTransport } from './bridge.js';

export interface WebSocketLike {
  readonly readyState: number;
  onopen: (() => void) | null;
  onclose: (() => void) | null;
  onmessage: ((event: { data: string }) => void) | null;
  onerror: (() => void) | null;
  send(data: string): void;
  close(): void;
}

export type WebSocketFactory = (url: string) => WebSocketLike;

/** Platform-neutral LAN implementation. React Native and browsers provide the factory. */
export class LanWebSocketTransport implements BridgeTransport {
  readonly kind = 'lan-websocket' as const;
  private socket: WebSocketLike | null = null;
  private readonly eventHandlers = new Set<BridgeEventHandler>();
  private readonly connectionHandlers = new Set<BridgeConnectionHandler>();
  private isConnected = false;

  constructor(
    private readonly url: string,
    private readonly createSocket: WebSocketFactory,
  ) {}

  get connected(): boolean {
    return this.isConnected;
  }

  async connect(): Promise<void> {
    if (this.socket) return;
    await new Promise<void>((resolve, reject) => {
      const socket = this.createSocket(this.url);
      this.socket = socket;
      socket.onopen = () => {
        this.isConnected = true;
        this.connectionHandlers.forEach((handler) => handler(true));
        resolve();
      };
      socket.onmessage = (message) => {
        try {
          const event = bridgeEventSchema.parse(JSON.parse(message.data));
          this.eventHandlers.forEach((handler) => handler(event));
        } catch {
          // Ignore malformed frames; the server remains available for the next event.
        }
      };
      socket.onerror = () => {
        if (!this.isConnected) reject(new Error('Could not connect to Vektoris desktop'));
      };
      socket.onclose = () => {
        this.socket = null;
        this.isConnected = false;
        this.connectionHandlers.forEach((handler) => handler(false));
      };
    });
  }

  async disconnect(): Promise<void> {
    this.socket?.close();
    this.socket = null;
    this.isConnected = false;
  }

  async sendCommand(command: BridgeCommand): Promise<void> {
    const socket = this.socket;
    if (!socket || !this.isConnected) throw new Error('Bridge is not connected');
    socket.send(JSON.stringify(bridgeCommandSchema.parse(command)));
  }

  onEvent(handler: BridgeEventHandler): () => void {
    this.eventHandlers.add(handler);
    return () => this.eventHandlers.delete(handler);
  }

  onConnectionChange(handler: BridgeConnectionHandler): () => void {
    this.connectionHandlers.add(handler);
    return () => this.connectionHandlers.delete(handler);
  }
}
