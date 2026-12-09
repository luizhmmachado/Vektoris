import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Animated,
  AppState,
  ActivityIndicator,
  FlatList,
  Keyboard,
  KeyboardAvoidingView,
  PermissionsAndroid,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  type AppStateStatus,
} from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { Linking } from 'react-native';
import {
  LanWebSocketTransport,
  type WebSocketLike,
  bridgeWebSocketUrls,
  pairingPayloadSchema,
  type BridgeCommand,
  type BridgeEvent,
  type CommandRequest,
  type PairingPayload,
  type PendingPatch,
  type PatchSummary,
  type ChatSessionDetail,
  type ChatSessionSummary,
  type ProjectSummary,
  type SessionChatMessage,
  highlightCodeLine,
} from '@vektoris/shared-protocol';
import {
  notificationsAvailable,
  setAppVisible,
  startNotificationService,
  stopNotificationService,
} from 'vektoris-notifications';
import appInfo from './app.json';
import { chatStyles } from './chatStyles';
import { BrowserScanner, CameraScanner } from './src/qr';
import { multiGet, multiRemove, setItem } from './src/storage';

const colors = {
  bg: '#14171c',
  panel: '#191d24',
  elevated: '#222831',
  line: '#343c48',
  text: '#eceef2',
  muted: '#a9b0ba',
  green: '#70c981',
  accent: '#bacdf8',
  red: '#e97873',
  amber: '#d29922',
};
const isWeb = Platform.OS === 'web';

function parsePairing(value: string): PairingPayload {
  return pairingPayloadSchema.parse(JSON.parse(value));
}

/**
 * When the site itself is served by the desktop bridge, the pairing payload is
 * one same-origin request away, so an iPhone pairs by opening the URL instead of
 * scanning anything. Any other host (or the APK) simply gets null.
 */
async function fetchLocalPairing(): Promise<PairingPayload | null> {
  if (!isWeb) return null;
  try {
    const response = await fetch('/api/pair', { cache: 'no-store' });
    if (!response.ok) return null;
    const payload = (await response.json()) as Record<string, unknown>;
    return pairingPayloadSchema.parse({
      version: payload.version,
      ip: payload.ip,
      port: payload.port,
      sessionToken: payload.sessionToken,
      workspaceName: payload.workspaceName,
      expiresAt: payload.expiresAt,
      ...(typeof payload.fingerprint === 'string' ? { fingerprint: payload.fingerprint } : {}),
      ...(Array.isArray(payload.hosts) && payload.hosts.length > 0 ? { hosts: payload.hosts } : {}),
    });
  } catch {
    return null;
  }
}

/** Public download used when the site points people at the Android app. */
const APK_URL = 'https://github.com/luizhmmachado/Vektoris/releases/latest';

/**
 * On an iPhone or iPad the site *is* the app, so it must not send people to an
 * APK they cannot install. The site says so while the desktop UI keeps the full
 * explanation; both are the only place a first-time visitor can learn it.
 */
const isIosBrowser =
  isWeb &&
  /iPad|iPhone|iPod/.test(
    (globalThis as { navigator?: { userAgent?: string } }).navigator?.userAgent ?? '',
  );

/** Opens a link outside the app: a new tab on the web, the system browser natively. */
function openInBrowser(url: string) {
  if (isWeb) {
    window.open(url, '_blank', 'noopener,noreferrer');
    return;
  }
  void Linking.openURL(url).catch(() => undefined);
}

const STORAGE_KEYS = {
  pairing: 'vektoris.mobile.pairing.v1',
  chat: 'vektoris.mobile.chat.v1',
  sessions: 'vektoris.mobile.sessions.v1',
  patches: 'vektoris.mobile.patches.v1',
  notifications: 'vektoris.mobile.notifications.v1',
  route: 'vektoris.mobile.route.v1',
  webNotice: 'vektoris.mobile.webNotice.v1',
} as const;

function parseStored<T>(value: string | null | undefined, fallback: T): T {
  if (!value) return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

const CONNECT_TIMEOUT_MS = 5_000;

/**
 * Which builds are compatible.
 *
 * The bridge speaks the same commands for both sides of a minor line, so a
 * mismatch only means one of the two is older: say so instead of leaving the
 * phone guessing.
 */
const PHONE_VERSION: string = appInfo.expo.version;

function describeVersionMismatch(
  phoneVersion: string,
  desktopVersion: string | null | undefined,
): string | null {
  if (!desktopVersion) return null;
  const line = (version: string) => version.split('.').slice(0, 2).join('.');
  if (line(desktopVersion) === line(phoneVersion)) return null;
  return `Este app é o ${phoneVersion} e o Vektoris do computador é o ${desktopVersion}. Atualize o lado mais antigo — o app no iPhone/iPad sempre pega a versão do site do desktop.`;
}

function hostLabel(url: string): string {
  const match = url.match(/^wss?:\/\/(\[[^\]]+\]|[^/]+)/);
  return match?.[1] ?? url;
}

/** Last working route first, then the LAN address, then the tailnet alternates. */
function orderCandidates(pairing: PairingPayload, preferred: string | null): string[] {
  const urls = bridgeWebSocketUrls(pairing);
  if (!preferred || !urls.includes(preferred)) return urls;
  return [preferred, ...urls.filter((url) => url !== preferred)];
}

function ChatBubble({ message }: { message: SessionChatMessage }) {
  if (message.role === 'tool') {
    return (
      <View style={chatStyles.toolBubble}>
        <Text style={chatStyles.toolLabel}>tool · {message.toolCallId ?? 'call'}</Text>
        <Text numberOfLines={5} style={chatStyles.toolText}>
          {message.content ?? ''}
        </Text>
      </View>
    );
  }
  const mine = message.role === 'user';
  return (
    <View style={[chatStyles.bubble, mine ? chatStyles.userBubble : chatStyles.assistantBubble]}>
      <Text style={chatStyles.bubbleMeta}>{mine ? 'você' : (message.providerId ?? 'IA')}</Text>
      <Text style={chatStyles.bubbleText}>{message.content ?? '…'}</Text>
    </View>
  );
}

/** Shown while a prompt sent from anywhere is still waiting for the assistant's text. */
function TypingBubble({ providerId }: { providerId?: string | null }) {
  const opacity = useRef(new Animated.Value(0.3)).current;
  useEffect(() => {
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(opacity, { toValue: 1, duration: 350, useNativeDriver: true }),
        Animated.timing(opacity, { toValue: 0.3, duration: 350, useNativeDriver: true }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [opacity]);
  return (
    <View
      accessibilityLabel="IA formulando a resposta"
      style={[chatStyles.bubble, chatStyles.assistantBubble, chatStyles.typingBubble]}
    >
      <Text style={chatStyles.bubbleMeta}>{providerId ?? 'IA'}</Text>
      <Animated.Text style={[chatStyles.typingDots, { opacity }]}>...</Animated.Text>
    </View>
  );
}

export default function App() {
  const [scanning, setScanning] = useState(false);
  const [pairingText, setPairingText] = useState('');
  const [localPairing, setLocalPairing] = useState<PairingPayload | null>(null);
  const [pairing, setPairing] = useState<PairingPayload | null>(null);
  const [connected, setConnected] = useState(false);
  const [patches, setPatches] = useState<PatchSummary[]>([]);
  const [selectedPatch, setSelectedPatch] = useState<PendingPatch | null>(null);
  const [feed, setFeed] = useState<string[]>([]);
  const [prompt, setPrompt] = useState('');
  const [sessions, setSessions] = useState<ChatSessionSummary[]>([]);
  const [projects, setProjects] = useState<{
    current: ProjectSummary | null;
    recents: ProjectSummary[];
    allowAnyPath: boolean;
  } | null>(null);
  const [projectPickerOpen, setProjectPickerOpen] = useState(false);
  const [projectPath, setProjectPath] = useState('');
  const [projectError, setProjectError] = useState<string | null>(null);
  const [sessionSheet, setSessionSheet] = useState<'rename' | 'delete' | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [chat, setChat] = useState<ChatSessionDetail | null>(null);
  const [sending, setSending] = useState(false);
  /** A command the desktop's AI wants to run, waiting for a person to agree. */
  const [pendingCommand, setPendingCommand] = useState<CommandRequest | null>(null);
  const [keyboardVisible, setKeyboardVisible] = useState(false);
  const [restoring, setRestoring] = useState(true);
  const [connecting, setConnecting] = useState(false);
  const [desktopVersion, setDesktopVersion] = useState<string | null>(null);
  const [webNoticeDismissed, setWebNoticeDismissed] = useState(false);
  const [connectionError, setConnectionError] = useState<string | null>(null);
  const [notificationsEnabled, setNotificationsEnabled] = useState(true);
  const notificationsEnabledRef = useRef(true);
  const transport = useRef<LanWebSocketTransport | null>(null);
  const chatRef = useRef<ChatSessionDetail | null>(null);
  const messagesRef = useRef<ScrollView | null>(null);
  chatRef.current = chat;
  const [activeHost, setActiveHost] = useState<string | null>(null);
  const pairingRef = useRef<PairingPayload | null>(null);
  const preferredUrlRef = useRef<string | null>(null);
  const reconnectTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const reconnectAttempt = useRef(0);
  const manualStop = useRef(false);
  pairingRef.current = pairing;

  const addFeed = (line: string) => setFeed((current) => [line, ...current].slice(0, 40));

  const clearReconnect = () => {
    if (reconnectTimer.current) {
      clearTimeout(reconnectTimer.current);
      reconnectTimer.current = null;
    }
  };

  const scheduleReconnect = () => {
    if (!pairingRef.current || manualStop.current || reconnectTimer.current) return;
    reconnectAttempt.current += 1;
    const delay = Math.min(30_000, 2_000 * reconnectAttempt.current);
    reconnectTimer.current = setTimeout(() => {
      reconnectTimer.current = null;
      const target = pairingRef.current;
      if (!target || manualStop.current) return;
      void connect(target, { persist: false, silent: true }).catch(() => scheduleReconnect());
    }, delay);
  };

  const persistNotificationPreference = async (enabled: boolean) => {
    notificationsEnabledRef.current = enabled;
    setNotificationsEnabled(enabled);
    await setItem(STORAGE_KEYS.notifications, enabled ? 'true' : 'false').catch(() => undefined);
  };

  const ensureAndroidNotificationPermission = async (): Promise<boolean> => {
    if (Platform.OS !== 'android') return false;
    if (Number(Platform.Version) < 33) return true;
    const permission = 'android.permission.POST_NOTIFICATIONS' as Parameters<
      typeof PermissionsAndroid.check
    >[0];
    try {
      if (await PermissionsAndroid.check(permission)) return true;
      return (await PermissionsAndroid.request(permission)) === PermissionsAndroid.RESULTS.GRANTED;
    } catch {
      return false;
    }
  };

  const startNotificationsFor = async (
    nextPairing: PairingPayload,
    announce = false,
  ): Promise<void> => {
    if (!notificationsEnabledRef.current) return;
    if (isWeb) {
      if (announce) {
        addFeed(
          'Notificações em segundo plano precisam do aplicativo Vektoris (APK no Android). O site só avisa com a página aberta.',
        );
      }
      return;
    }
    if (Platform.OS !== 'android' || !notificationsAvailable) {
      if (announce) addFeed('Notificações em segundo plano exigem o APK Android do Vektoris.');
      return;
    }
    if (!(await ensureAndroidNotificationPermission())) {
      await persistNotificationPreference(false);
      if (announce) {
        addFeed('Permissão de notificações negada. Ative nas configurações do Android.');
      }
      return;
    }
    try {
      const urls = orderCandidates(nextPairing, preferredUrlRef.current);
      await startNotificationService(urls.join('\n'), nextPairing.workspaceName);
      setAppVisible(AppState.currentState === 'active');
      if (announce) addFeed('Notificações ativas: avisamos quando a IA concluir.');
    } catch (error) {
      if (announce) addFeed(`Não foi possível ativar notificações: ${String(error)}`);
    }
  };

  const toggleNotifications = async () => {
    const next = !notificationsEnabledRef.current;
    await persistNotificationPreference(next);
    if (!next) {
      await stopNotificationService();
      addFeed('Notificações desativadas.');
      return;
    }
    if (!pairing) {
      addFeed('Conecte ao desktop para ativar as notificações.');
      return;
    }
    await startNotificationsFor(pairing, true);
  };

  const handleEvent = (event: BridgeEvent) => {
    if (event.type === 'server_hello') {
      setDesktopVersion(event.desktopVersion ?? null);
      setPatches(event.pendingPatches);
      setSessions(event.sessions);
      // A request made while this phone was away is still shown on arrival.
      const first = event.pendingCommands?.[0];
      if (first) setPendingCommand(first);
      const preferred =
        chatRef.current && event.sessions.some((item) => item.id === chatRef.current?.id)
          ? chatRef.current.id
          : event.sessions[0]?.id;
      if (preferred) {
        void transport.current
          ?.sendCommand({ type: 'request_chat', sessionId: preferred })
          .catch(() => undefined);
      }
      // The project can change while this phone is connected, so the label and
      // the recent list are re-read on every hello, not only at pairing time.
      void transport.current?.sendCommand({ type: 'request_projects' }).catch(() => undefined);
    }
    if (event.type === 'projects') {
      setProjects({
        current: event.current ?? null,
        recents: event.recents,
        allowAnyPath: event.allowAnyPath ?? false,
      });
      setProjectError(null);
      setProjectPath('');
    }
    if (event.type === 'chat_sessions') {
      setSessions(event.sessions);
      const open = chatRef.current;
      if (open) {
        const fresh = event.sessions.find((item) => item.id === open.id);
        if (fresh) {
          // A rename elsewhere (desktop or another phone) updates the title in place.
          setChat((current) => (current ? { ...current, title: fresh.title } : current));
        } else {
          // Deleted somewhere: close it here and show the next conversation.
          setChat(null);
          const next = event.sessions[0]?.id;
          if (next) {
            void transport.current
              ?.sendCommand({ type: 'request_chat', sessionId: next })
              .catch(() => undefined);
          }
        }
      }
    }
    if (event.type === 'chat_history') {
      setSessions(event.sessions);
      setChat(event.session);
      // Reconcile the typing bubble with the loaded history: a session whose last
      // conversational message is the user's is still waiting for the assistant,
      // even if this phone did not send that prompt.
      const lastConversational = [...(event.session?.messages ?? [])]
        .reverse()
        .find(
          (message) =>
            message.role === 'user' ||
            (message.role === 'assistant' && Boolean(message.content?.trim())),
        );
      setSending(lastConversational?.role === 'user');
    }
    if (event.type === 'chat_message') {
      // The desktop echoes the user's own message (and any tool-call rows) before
      // the answer exists, so only a finished assistant text ends the wait.
      if (event.message.role === 'assistant' && event.message.content?.trim()) {
        setSending(false);
      }
      setChat((current) => {
        if (!current || current.id !== event.sessionId) return current;
        if (current.messages.some((message) => message.id === event.message.id)) return current;
        return {
          ...current,
          messages: [...current.messages, event.message],
          messageCount: current.messageCount + 1,
          updatedAt: event.message.createdAt,
          providerId: event.message.providerId ?? current.providerId,
          model: event.message.model ?? current.model,
        };
      });
      setSessions((current) =>
        current.map((item) =>
          item.id === event.sessionId
            ? { ...item, messageCount: item.messageCount + 1, updatedAt: event.message.createdAt }
            : item,
        ),
      );
    }
    if (event.type === 'patches_updated') {
      setPatches(event.patches);
      setSelectedPatch((current) => {
        if (!current) return current;
        const fresh = event.patches.find((patch) => patch.id === current.id);
        // A decision taken elsewhere removes the change from the review queue, so
        // close the detail instead of leaving a resolved patch on screen.
        return fresh && fresh.status === 'pending' ? { ...current, status: fresh.status } : null;
      });
    }
    if (event.type === 'patch_updated') {
      setSelectedPatch((current) => {
        if (event.patch.status !== 'pending') {
          return current?.id === event.patch.id ? null : current;
        }
        return event.patch;
      });
      setPatches((current) =>
        current.some((patch) => patch.id === event.patch.id)
          ? current.map((patch) =>
              patch.id === event.patch.id ? { ...patch, status: event.patch.status } : patch,
            )
          : [...current, event.patch],
      );
    }
    if (event.type === 'timeline_append') addFeed(event.entry.message);
    if (event.type === 'agent_status') addFeed(`${event.status}: ${event.detail ?? ''}`);
    if (event.type === 'command_requested') {
      setPendingCommand(event.request);
      addFeed(`O desktop pediu autorização: ${event.request.description.split('\n')[0]}`);
    }
    if (event.type === 'command_resolved') {
      // Someone answered — this phone, another one, or the window: the card
      // must not linger as if it were still waiting.
      setPendingCommand((current) => (current?.id === event.id ? null : current));
    }
    if (event.type === 'error') {
      setSending(false);
      addFeed(`Erro: ${event.error.message}`);
      setConnectionError(event.error.message);
      setProjectError(event.error.message);
    }
  };

  /**
   * Connects to the first reachable candidate: the last working route, the LAN
   * address, then any tailnet/tunnel host carried by the pairing payload. This
   * is what lets the same phone work at home and away without re-pairing.
   */
  const connect = async (
    nextPairing: PairingPayload,
    options: { persist?: boolean; silent?: boolean } = {},
  ) => {
    if (options.silent) return connectToDesktop(nextPairing, options);
    setConnecting(true);
    try {
      await connectToDesktop(nextPairing, options);
    } finally {
      setConnecting(false);
    }
  };

  const connectToDesktop = async (
    nextPairing: PairingPayload,
    options: { persist?: boolean; silent?: boolean },
  ) => {
    if (!options.silent) reconnectAttempt.current = 0;
    manualStop.current = false;
    clearReconnect();
    setConnectionError(null);
    const previous = transport.current;
    transport.current = null;
    setConnected(false);
    await previous?.disconnect();
    const candidates = orderCandidates(nextPairing, preferredUrlRef.current);
    let lastError: unknown = null;
    for (const url of candidates) {
      const attempt = new LanWebSocketTransport(
        url,
        (target) => new WebSocket(target) as unknown as WebSocketLike,
        CONNECT_TIMEOUT_MS,
      );
      let opened = false;
      attempt.onConnectionChange((value) => {
        if (transport.current !== attempt) return;
        setConnected(value);
        if (value) {
          opened = true;
          reconnectAttempt.current = 0;
          return;
        }
        if (opened && !manualStop.current) {
          setConnectionError('Conexão com o desktop encerrada. Tentando reconectar…');
          scheduleReconnect();
        }
      });
      attempt.onEvent(handleEvent);
      transport.current = attempt;
      try {
        await attempt.connect();
      } catch (error) {
        lastError = error;
        if (transport.current === attempt) transport.current = null;
        await attempt.disconnect();
        continue;
      }
      preferredUrlRef.current = url;
      setActiveHost(hostLabel(url));
      setPairing(nextPairing);
      setScanning(false);
      setConnectionError(null);
      if (options.persist !== false) {
        await setItem(STORAGE_KEYS.pairing, JSON.stringify(nextPairing)).catch(() => undefined);
      }
      await setItem(STORAGE_KEYS.route, url).catch(() => undefined);
      if (notificationsEnabledRef.current) {
        void startNotificationsFor(nextPairing);
      } else {
        void stopNotificationService();
      }
      addFeed(`Conectado a ${nextPairing.workspaceName} · ${hostLabel(url)}`);
      return;
    }
    transport.current = null;
    setActiveHost(null);
    setPairing(nextPairing);
    const message =
      lastError instanceof Error
        ? `Não foi possível conectar: ${lastError.message}`
        : 'Não foi possível conectar ao desktop.';
    setConnectionError(message);
    throw lastError instanceof Error ? lastError : new Error(message);
  };

  const handlePairing = () => {
    try {
      void connect(parsePairing(pairingText.trim())).catch(() => undefined);
    } catch {
      setConnectionError('Payload de pareamento inválido.');
      addFeed('Payload de pareamento inválido.');
    }
  };

  const reconnect = () => {
    if (!pairing) return;
    void connect(pairing, { persist: false }).catch(() => undefined);
  };

  /** Fire-and-forget: every result comes back as an event the UI already handles. */
  const sendBridgeCommand = (command: BridgeCommand) => {
    void transport.current?.sendCommand(command).catch(() => undefined);
  };

  const openProject = (path: string) => {
    const trimmed = path.trim();
    if (!trimmed) return;
    sendBridgeCommand({ type: 'open_project', path: trimmed });
    setProjectPickerOpen(false);
    setProjectError(null);
    addFeed(`Abrindo ${trimmed} no desktop…`);
  };

  const deleteChat = () => {
    if (!chat) return;
    sendBridgeCommand({ type: 'delete_chat_session', sessionId: chat.id });
    setSessionSheet(null);
  };

  const renameChat = () => {
    const title = renameDraft.trim();
    if (!chat || !title) return;
    sendBridgeCommand({ type: 'rename_chat_session', sessionId: chat.id, title });
    setSessionSheet(null);
  };

  const forgetDesktop = () => {
    manualStop.current = true;
    clearReconnect();
    preferredUrlRef.current = null;
    setActiveHost(null);
    void transport.current?.disconnect();
    void stopNotificationService();
    setPairing(null);
    setConnected(false);
    setChat(null);
    setSessions([]);
    setPatches([]);
    setSelectedPatch(null);
    setPairingText('');
    setConnectionError(null);
    setProjects(null);
    setProjectPickerOpen(false);
    setProjectError(null);
    setSessionSheet(null);
    void multiRemove(Object.values(STORAGE_KEYS)).catch(() => undefined);
  };

  const scan = () => setScanning(true);

  const currentPatches = useMemo(
    () => patches.filter((patch) => patch.status === 'pending'),
    [patches],
  );

  const nextPending = (list: PatchSummary[], currentId: string): PatchSummary | undefined => {
    const index = list.findIndex((item) => item.id === currentId);
    const start = index === -1 ? 0 : index + 1;
    const ordered = [...list.slice(start), ...list.slice(0, start)];
    return ordered.find((item) => item.id !== currentId && item.status === 'pending');
  };

  const decidePatch = (item: PatchSummary, decision: 'approve' | 'deny') => {
    const active = transport.current;
    if (!active || !connected) return;
    // Only follow the queue when the decided patch was open; otherwise the tap
    // came from the list and there is nothing to advance in the detail card.
    const wasOpen = selectedPatch?.id === item.id;
    const next = wasOpen ? nextPending(currentPatches, item.id) : undefined;
    const command =
      decision === 'approve'
        ? { type: 'approve_patch' as const, patchId: item.id }
        : { type: 'deny_patch' as const, patchId: item.id, reason: 'Denied from companion' };
    void active
      .sendCommand(command)
      .then(() => {
        if (!wasOpen) return undefined;
        if (next) return active.sendCommand({ type: 'request_patch', patchId: next.id });
        setSelectedPatch(null);
        return undefined;
      })
      .catch(() => undefined);
  };
  // Tool rows and empty assistant tool-call rows are not conversational turns:
  // skipping them keeps the typing bubble up while the agent is still working.
  const lastConversationalMessage = [...(chat?.messages ?? [])]
    .reverse()
    .find(
      (message) =>
        message.role === 'user' ||
        (message.role === 'assistant' && Boolean(message.content?.trim())),
    );
  const awaitingReply = lastConversationalMessage?.role === 'user';
  const showTypingBubble = sending || awaitingReply;
  const canSend = connected && !showTypingBubble;

  const sendPrompt = () => {
    const text = prompt.trim();
    if (!text || !canSend) return;
    const active = transport.current;
    if (!active) {
      addFeed('Sem conexão com o desktop.');
      return;
    }
    setSending(true);
    void active
      .sendCommand({ type: 'prompt', prompt: text, ...(chat ? { sessionId: chat.id } : {}) })
      .then(() => {
        setPrompt('');
        addFeed(`Você: ${text}`);
        // If the desktop was busy it drops the prompt without answering, so ask
        // for the history once: the reply reconciles `sending` (see chat_history)
        // instead of leaving the typing bubble up forever.
        void active
          .sendCommand({
            type: 'request_chat',
            ...(chat ? { sessionId: chat.id } : {}),
          })
          .catch(() => undefined);
      })
      .catch((error: unknown) => {
        setSending(false);
        addFeed(`Falha ao enviar: ${String(error)}`);
      });
  };

  useEffect(() => {
    let active = true;
    void (async () => {
      const entries = await multiGet(Object.values(STORAGE_KEYS));
      if (!active) return;
      const stored = Object.fromEntries(entries) as Record<string, string | null>;
      const notificationsOn = stored[STORAGE_KEYS.notifications] !== 'false';
      notificationsEnabledRef.current = notificationsOn;
      setNotificationsEnabled(notificationsOn);
      setSessions(parseStored<ChatSessionSummary[]>(stored[STORAGE_KEYS.sessions], []));
      setChat(parseStored<ChatSessionDetail | null>(stored[STORAGE_KEYS.chat], null));
      setPatches(parseStored<PatchSummary[]>(stored[STORAGE_KEYS.patches], []));
      preferredUrlRef.current = stored[STORAGE_KEYS.route] ?? null;
      setWebNoticeDismissed(stored[STORAGE_KEYS.webNotice] === 'true');
      const rawPairing = stored[STORAGE_KEYS.pairing];
      if (rawPairing) {
        try {
          const saved = parsePairing(rawPairing);
          setPairing(saved);
          await connect(saved, { persist: false, silent: true }).catch(() => undefined);
        } catch {
          await multiRemove([STORAGE_KEYS.pairing]).catch(() => undefined);
        }
      }
    })()
      .catch(() => undefined)
      .finally(() => {
        if (active) setRestoring(false);
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    // The notification service is a native foreground service, so a browser has
    // nothing to tell; calling through `setAppVisible` is a no-op without it.
    const applyVisibility = (state: AppStateStatus) => {
      if (!isWeb) setAppVisible(state === 'active');
    };
    applyVisibility(AppState.currentState);
    const subscription = AppState.addEventListener('change', applyVisibility);
    return () => subscription.remove();
  }, []);

  useEffect(() => {
    if (isWeb) return;
    const showSubscription = Keyboard.addListener('keyboardDidShow', () =>
      setKeyboardVisible(true),
    );
    const hideSubscription = Keyboard.addListener('keyboardDidHide', () =>
      setKeyboardVisible(false),
    );
    return () => {
      showSubscription.remove();
      hideSubscription.remove();
    };
  }, []);

  useEffect(() => {
    // Safari on iOS cannot run the native scanner, so when the desktop serves
    // this page its own payload is offered as a one-tap pairing.
    if (!isWeb) return;
    let active = true;
    void fetchLocalPairing().then((payload) => {
      if (active && payload) setLocalPairing(payload);
    });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (restoring) return;
    void setItem(STORAGE_KEYS.sessions, JSON.stringify(sessions)).catch(() => undefined);
  }, [sessions, restoring]);

  useEffect(() => {
    if (restoring) return;
    void setItem(STORAGE_KEYS.chat, JSON.stringify(chat)).catch(() => undefined);
  }, [chat, restoring]);

  useEffect(() => {
    if (restoring) return;
    void setItem(STORAGE_KEYS.patches, JSON.stringify(patches)).catch(() => undefined);
  }, [patches, restoring]);

  useEffect(() => {
    const timer = setTimeout(() => messagesRef.current?.scrollToEnd({ animated: false }), 80);
    return () => clearTimeout(timer);
  }, [chat?.messages.length, showTypingBubble, keyboardVisible]);

  useEffect(
    () => () => {
      manualStop.current = true;
      clearReconnect();
      void transport.current?.disconnect();
    },
    [],
  );

  // A browser cannot run the background notification service and cannot hold a
  // camera preview the way the APK does, so the site says which app covers that.
  const notificationsOnThisPlatform = !isWeb && notificationsAvailable;
  const showWebNotice = isWeb && !webNoticeDismissed && !scanning;
  const versionMismatch = connected ? describeVersionMismatch(PHONE_VERSION, desktopVersion) : null;

  const dismissWebNotice = () => {
    setWebNoticeDismissed(true);
    void setItem(STORAGE_KEYS.webNotice, 'true').catch(() => undefined);
  };

  const onScanned = (data: string) => {
    // Leave the camera either way: a rejected code has to explain itself on the
    // pairing screen instead of freezing on a preview that keeps scanning.
    setScanning(false);
    try {
      void connect(parsePairing(data)).catch(() => undefined);
    } catch {
      setConnectionError('O QR não contém um payload de pareamento do Vektoris.');
      addFeed('O QR não contém um payload do Vektoris.');
    }
  };

  if (scanning) {
    return (
      <View style={styles.camera}>
        {isWeb ? (
          <View style={styles.cameraHint}>
            <Text style={styles.title}>Ler o QR do desktop</Text>
            <Text style={styles.muted}>
              Aponte a câmera para o código exibido em Vektoris → Gerenciar IAs → Runtime.
            </Text>
            <View style={{ height: 16 }} />
            <BrowserScanner onScanned={onScanned} />
            <Pressable style={styles.secondary} onPress={() => setScanning(false)}>
              <Text style={styles.text}>Cancelar</Text>
            </Pressable>
          </View>
        ) : (
          <CameraScanner onScanned={onScanned} />
        )}
        <StatusBar style="light" />
      </View>
    );
  }

  return (
    <KeyboardAvoidingView
      style={styles.screen}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <StatusBar style="light" />
      {showWebNotice ? (
        <View style={styles.webNotice}>
          <Text style={styles.webNoticeText}>
            {isIosBrowser
              ? 'No iPhone ou iPad você não instala nada: este site é o app. Pareie com um toque; avisos em segundo plano pedem o APK no Android.'
              : 'Você está no site. Para instalar como aplicativo (câmera nativa e avisos em segundo plano), use o APK do Vektoris no Android.'}
          </Text>
          <View style={styles.noticeActions}>
            {isIosBrowser ? null : (
              <Pressable
                accessibilityRole="link"
                onPress={() => void openInBrowser(APK_URL)}
                style={styles.noticeLink}
              >
                <Text style={styles.noticeLinkText}>Baixar o APK</Text>
              </Pressable>
            )}
            <Pressable onPress={dismissWebNotice} style={styles.noticeLink}>
              <Text style={styles.muted}>{isIosBrowser ? 'Entendi' : 'Agora não'}</Text>
            </Pressable>
          </View>
        </View>
      ) : null}
      {versionMismatch ? (
        <View style={[styles.webNotice, styles.versionNotice]}>
          <Text style={styles.webNoticeText}>{versionMismatch}</Text>
        </View>
      ) : null}
      <View style={styles.header}>
        <View style={styles.brandRow}>
          <View style={styles.brandMark}>
            <Text style={styles.brandMarkText}>V</Text>
          </View>
          <Pressable
            disabled={!connected}
            accessibilityRole="button"
            accessibilityLabel="Trocar o projeto aberto no desktop"
            onPress={() => {
              setProjectPickerOpen((open) => !open);
              setProjectError(null);
              if (!projects) sendBridgeCommand({ type: 'request_projects' });
            }}
          >
            <Text style={styles.kicker}>
              {isWeb ? 'VEKTORIS / CELULAR · SITE' : 'VEKTORIS / CELULAR'}
            </Text>
            <View style={styles.titleRow}>
              <Text style={styles.title} numberOfLines={1}>
                {projects?.current?.name ?? pairing?.workspaceName ?? 'Pareamento local'}
              </Text>
              {connected ? <Text style={styles.switchHint}>trocar ▾</Text> : null}
            </View>
          </Pressable>
        </View>
        <View style={[styles.dot, connected ? styles.online : styles.offline]} />
      </View>
      {projectPickerOpen && connected ? (
        <View style={styles.card}>
          <View style={styles.patchHeader}>
            <Text style={styles.section}>Projeto ativo no desktop</Text>
            <Pressable accessibilityRole="button" onPress={() => setProjectPickerOpen(false)}>
              <Text style={styles.muted}>Fechar</Text>
            </Pressable>
          </View>
          <Text style={styles.muted}>
            Trocar aqui abre a pasta no computador: a conversa passa a ser a daquele projeto.
          </Text>
          {(projects?.recents ?? []).length === 0 ? (
            <Text style={styles.muted}>O desktop ainda não abriu nenhum projeto.</Text>
          ) : (
            (projects?.recents ?? []).map((item) => {
              const active = projects?.current?.path === item.path;
              return (
                <Pressable
                  key={item.path}
                  accessibilityRole="button"
                  onPress={() => openProject(item.path)}
                  style={[styles.projectRow, active && styles.projectRowActive]}
                >
                  <Text style={styles.text}>{item.name}</Text>
                  <Text style={styles.muted} numberOfLines={1}>
                    {active ? 'aberto agora' : item.path}
                  </Text>
                </Pressable>
              );
            })
          )}
          {projects?.allowAnyPath ? (
            <>
              <Text style={styles.muted}>
                Troca livre liberada: cole o caminho de qualquer pasta deste computador.
              </Text>
              <TextInput
                value={projectPath}
                onChangeText={setProjectPath}
                placeholder="/home/usuario/outro-projeto"
                placeholderTextColor={colors.muted}
                autoCapitalize="none"
                autoCorrect={false}
                style={styles.input}
              />
              <Pressable style={styles.primary} onPress={() => openProject(projectPath)}>
                <Text style={styles.buttonText}>Abrir esta pasta</Text>
              </Pressable>
            </>
          ) : (
            <Text style={styles.muted}>
              Para abrir uma pasta que não está na lista, ative a troca livre no desktop: Gerenciar
              IAs → Runtime → Troca de projetos pelo celular.
            </Text>
          )}
          {projectError ? <Text style={styles.offlineText}>{projectError}</Text> : null}
        </View>
      ) : null}
      {pairing ? (
        <Text style={styles.routeHint}>
          {connected
            ? `conectado via ${activeHost ?? '…'}`
            : 'procurando o desktop na rede local e na tailnet…'}
        </Text>
      ) : null}
      {pairing ? (
        <Pressable
          accessibilityRole="button"
          onPress={() => void toggleNotifications()}
          style={styles.notificationRow}
        >
          <View
            style={[
              styles.notificationDot,
              notificationsEnabled && notificationsOnThisPlatform && styles.notificationDotOn,
            ]}
          />
          <Text style={styles.notificationText}>
            {!notificationsOnThisPlatform
              ? 'Notificações em segundo plano exigem o aplicativo (APK no Android)'
              : notificationsEnabled
                ? 'Notificações ativas · avisamos quando a IA concluir'
                : 'Notificações desligadas · toque para ativar'}
          </Text>
        </Pressable>
      ) : null}
      {restoring && !pairing ? (
        <View style={styles.card}>
          <Text style={styles.section}>Abrindo histórico salvo…</Text>
          <Text style={styles.muted}>Carregando a última conversa deste celular.</Text>
        </View>
      ) : null}
      {connecting && !connected ? (
        <View style={styles.card}>
          <ActivityIndicator size="large" color={colors.muted} />
          <Text style={styles.section}>Conectando ao desktop…</Text>
          <Text style={styles.muted}>Procurando o computador na rede local e na tailnet.</Text>
        </View>
      ) : null}
      {!connected && !connecting && pairing ? (
        <View style={styles.card}>
          <Text style={styles.section}>Sem conexão com o desktop</Text>
          <Text style={styles.muted}>
            {connectionError ??
              'O desktop está fechado ou fora de alcance. Reconectando sozinho: o histórico salvo continua disponível abaixo.'}
          </Text>
          <Pressable style={styles.primary} onPress={reconnect}>
            <Text style={styles.buttonText}>Reconectar</Text>
          </Pressable>
          <Pressable style={styles.secondary} onPress={() => void scan()}>
            <Text style={styles.text}>Ler novo QR code</Text>
          </Pressable>
          <Pressable style={styles.secondary} onPress={forgetDesktop}>
            <Text style={styles.text}>Esquecer este desktop</Text>
          </Pressable>
        </View>
      ) : null}
      {!connected && !connecting && !pairing && !restoring ? (
        <View style={styles.card}>
          <Text style={styles.section}>Conectar ao desktop</Text>
          <Text style={styles.muted}>
            {isWeb && localPairing
              ? 'O Vektoris deste computador abriu o site. Entre com um toque — ou use o QR para outro desktop.'
              : isWeb
                ? 'Escaneie o QR em Vektoris → Gerenciar IAs → Runtime, ou cole o payload JSON.'
                : 'Escaneie o QR em Gerenciar IAs → Runtime ou cole o payload JSON.'}
          </Text>
          {connectionError ? <Text style={styles.offlineText}>{connectionError}</Text> : null}

          {isWeb && localPairing ? (
            <Pressable
              style={styles.primary}
              onPress={() => void connect(localPairing).catch(() => undefined)}
            >
              <Text style={styles.buttonText}>Conectar a este computador</Text>
            </Pressable>
          ) : null}
          <Pressable style={styles.primary} onPress={() => void scan()}>
            <Text style={styles.buttonText}>
              {isWeb ? 'Ler o QR com a câmera' : 'Escanear QR code'}
            </Text>
          </Pressable>
          <TextInput
            value={pairingText}
            onChangeText={setPairingText}
            placeholder="Cole o JSON de pareamento"
            placeholderTextColor={colors.muted}
            style={styles.input}
            multiline
          />
          <Pressable style={styles.secondary} onPress={handlePairing}>
            <Text style={styles.text}>Conectar com este payload</Text>
          </Pressable>
        </View>
      ) : null}
      {connected || chat ? (
        <>
          {pendingCommand ? (
            <View style={[styles.card, styles.commandCard]}>
              <Text style={styles.section}>Autorizar comando no desktop?</Text>
              <Text style={styles.text}>{pendingCommand.description}</Text>
              <Text style={styles.muted}>
                Isto roda no computador com o Vektoris aberto, no projeto aberto. Só autorize se foi
                você quem pediu — a IA não pode rodar nada sem este sim.
              </Text>
              <View style={styles.patchActions}>
                <Pressable
                  disabled={!connected}
                  onPress={() => {
                    sendBridgeCommand({
                      type: 'answer_command',
                      id: pendingCommand.id,
                      approved: false,
                    });
                    setPendingCommand(null);
                  }}
                >
                  <Text style={styles.deny}>Recusar</Text>
                </Pressable>
                <Pressable
                  disabled={!connected}
                  onPress={() => {
                    sendBridgeCommand({
                      type: 'answer_command',
                      id: pendingCommand.id,
                      approved: true,
                    });
                    setPendingCommand(null);
                  }}
                >
                  <Text style={styles.approve}>Autorizar</Text>
                </Pressable>
              </View>
            </View>
          ) : null}
          <View style={styles.card}>
            <View style={chatStyles.chatHeader}>
              <Text style={styles.section}>Conversa</Text>
              <View style={styles.chatActions}>
                {chat ? (
                  <>
                    <Pressable
                      disabled={!connected}
                      accessibilityRole="button"
                      onPress={() => {
                        setRenameDraft(chat.title);
                        setSessionSheet('rename');
                      }}
                    >
                      <Text style={chatStyles.newChat}>Renomear</Text>
                    </Pressable>
                    <Pressable
                      disabled={!connected}
                      accessibilityRole="button"
                      onPress={() => setSessionSheet('delete')}
                    >
                      <Text style={chatStyles.deleteChat}>Excluir</Text>
                    </Pressable>
                  </>
                ) : null}
                <Pressable
                  disabled={!connected}
                  onPress={() => {
                    void transport.current
                      ?.sendCommand({ type: 'new_chat_session' })
                      .catch(() => undefined);
                  }}
                >
                  <Text style={chatStyles.newChat}>+ Nova</Text>
                </Pressable>
              </View>
            </View>
            {sessionSheet === 'rename' ? (
              <View style={styles.inlineSheet}>
                <Text style={styles.section}>Renomear conversa</Text>
                <TextInput
                  value={renameDraft}
                  onChangeText={setRenameDraft}
                  maxLength={120}
                  autoFocus
                  onSubmitEditing={renameChat}
                  returnKeyType="done"
                  placeholder="Nome da conversa"
                  placeholderTextColor={colors.muted}
                  style={styles.input}
                />
                <View style={styles.noticeActions}>
                  <Pressable style={styles.secondary} onPress={() => setSessionSheet(null)}>
                    <Text style={styles.text}>Cancelar</Text>
                  </Pressable>
                  <Pressable
                    style={[styles.primarySmall, !renameDraft.trim() && chatStyles.sendDisabled]}
                    disabled={!renameDraft.trim()}
                    onPress={renameChat}
                  >
                    <Text style={styles.buttonText}>Salvar</Text>
                  </Pressable>
                </View>
              </View>
            ) : null}
            {sessionSheet === 'delete' ? (
              <View style={styles.inlineSheet}>
                <Text style={styles.section}>Excluir “{chat?.title ?? 'conversa'}”?</Text>
                <Text style={styles.muted}>
                  Todo o histórico desta conversa é apagado do computador junto com as mensagens.
                  Não dá para desfazer.
                </Text>
                <View style={styles.noticeActions}>
                  <Pressable style={styles.secondary} onPress={() => setSessionSheet(null)}>
                    <Text style={styles.text}>Cancelar</Text>
                  </Pressable>
                  <Pressable style={styles.dangerSmall} onPress={deleteChat}>
                    <Text style={styles.buttonText}>Excluir</Text>
                  </Pressable>
                </View>
              </View>
            ) : null}
            {sessions.length > 1 ? (
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                style={chatStyles.sessionStrip}
                contentContainerStyle={chatStyles.sessionStripContent}
              >
                {sessions.map((item) => (
                  <Pressable
                    key={item.id}
                    disabled={!connected}
                    onPress={() => {
                      void transport.current
                        ?.sendCommand({ type: 'request_chat', sessionId: item.id })
                        .catch(() => undefined);
                    }}
                    style={[
                      chatStyles.sessionChip,
                      chat?.id === item.id && chatStyles.sessionChipActive,
                    ]}
                  >
                    <Text
                      numberOfLines={1}
                      style={[
                        chatStyles.sessionChipText,
                        chat?.id === item.id && chatStyles.sessionChipTextActive,
                      ]}
                    >
                      {item.title}
                    </Text>
                  </Pressable>
                ))}
              </ScrollView>
            ) : null}
            <ScrollView
              ref={messagesRef}
              style={[chatStyles.transcript, keyboardVisible && chatStyles.transcriptKeyboardOpen]}
              contentContainerStyle={chatStyles.transcriptContent}
              onContentSizeChange={() => messagesRef.current?.scrollToEnd({ animated: false })}
            >
              {chat && chat.messages.length > 0 ? (
                chat.messages.map((message) => <ChatBubble key={message.id} message={message} />)
              ) : (
                <Text style={styles.muted}>
                  Envie um prompt. O histórico fica salvo no desktop e continua disponível quando
                  outra IA assumir.
                </Text>
              )}
              {showTypingBubble ? <TypingBubble providerId={chat?.providerId} /> : null}
            </ScrollView>
            {chat?.providerId ? (
              <Text style={chatStyles.providerLine}>último provedor: {chat.providerId}</Text>
            ) : null}
            <View style={styles.promptRow}>
              <TextInput
                value={prompt}
                onChangeText={setPrompt}
                placeholder={
                  connected
                    ? 'Pergunte para a cadeia de IAs'
                    : 'Offline — histórico somente leitura'
                }
                placeholderTextColor={colors.muted}
                editable={connected}
                style={[styles.input, styles.promptInput]}
                onSubmitEditing={sendPrompt}
                returnKeyType="send"
              />
              <Pressable
                style={[styles.primarySmall, !canSend && chatStyles.sendDisabled]}
                onPress={sendPrompt}
                disabled={!canSend}
              >
                <Text style={styles.buttonText}>{canSend ? 'Enviar' : '…'}</Text>
              </Pressable>
            </View>
          </View>
          <Text style={styles.sectionLabel}>ALTERAÇÕES PENDENTES · {currentPatches.length}</Text>
          <FlatList
            data={currentPatches}
            keyExtractor={(item) => item.id}
            style={styles.shrinkableList}
            ListEmptyComponent={<Text style={styles.muted}>Nenhuma alteração pendente.</Text>}
            renderItem={({ item }) => (
              <Pressable
                style={styles.patch}
                disabled={!connected}
                onPress={() =>
                  void transport.current
                    ?.sendCommand({ type: 'request_patch', patchId: item.id })
                    .catch(() => undefined)
                }
              >
                <View style={styles.patchCopy}>
                  <Text style={styles.text}>{item.filePath}</Text>
                  <Text style={styles.muted}>
                    +{item.additions} / -{item.deletions} · {item.generatedByModel}
                  </Text>
                </View>
                <View style={styles.patchActions}>
                  <Pressable disabled={!connected} onPress={() => decidePatch(item, 'deny')}>
                    <Text style={styles.deny}>Recusar</Text>
                  </Pressable>
                  <Pressable disabled={!connected} onPress={() => decidePatch(item, 'approve')}>
                    <Text style={styles.approve}>Aprovar</Text>
                  </Pressable>
                </View>
              </Pressable>
            )}
          />
          {selectedPatch ? (
            <View style={styles.card}>
              <View style={styles.patchHeader}>
                <Text style={styles.section}>{selectedPatch.filePath}</Text>
                <Pressable onPress={() => setSelectedPatch(null)}>
                  <Text style={styles.muted}>Fechar</Text>
                </Pressable>
              </View>
              <Text style={styles.muted}>Gerado por {selectedPatch.generatedByModel}</Text>
              <ScrollView horizontal style={styles.diff}>
                <Text style={styles.diffText}>
                  {selectedPatch.unifiedDiff.split('\n').map((line, index) => (
                    <Text
                      key={index}
                      style={
                        line.startsWith('+')
                          ? styles.addition
                          : line.startsWith('-')
                            ? styles.deletion
                            : undefined
                      }
                    >
                      {highlightCodeLine(line).map((token, tokenIndex) => (
                        <Text
                          key={tokenIndex}
                          style={styles[`syntax${token.kind}` as keyof typeof styles] as object}
                        >
                          {token.text}
                        </Text>
                      ))}
                      {`\n`}
                    </Text>
                  ))}
                </Text>
              </ScrollView>
            </View>
          ) : null}
          <Text style={styles.sectionLabel}>ATIVIDADE</Text>
          <FlatList
            data={feed}
            keyExtractor={(_, index) => `${index}`}
            style={styles.shrinkableList}
            renderItem={({ item }) => <Text style={styles.feed}>{item}</Text>}
          />
        </>
      ) : null}
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg, padding: 20, paddingTop: 54 },
  // Lists below the chat must give up height when the keyboard shrinks the
  // window (Android adjustResize), instead of pushing the prompt row off-screen.
  shrinkableList: { flexShrink: 1 },
  brandRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  switchHint: { color: colors.accent, fontSize: 11, fontWeight: '600', marginTop: 4 },
  chatActions: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  inlineSheet: {
    gap: 8,
    padding: 12,
    marginBottom: 10,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: 12,
    backgroundColor: colors.elevated,
  },
  projectRow: {
    gap: 2,
    paddingVertical: 8,
    paddingHorizontal: 10,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: 10,
    backgroundColor: colors.panel,
  },
  projectRowActive: { borderColor: colors.accent },
  dangerSmall: {
    paddingVertical: 8,
    paddingHorizontal: 14,
    borderRadius: 10,
    backgroundColor: '#7a2f2c',
  },
  brandMark: {
    width: 38,
    height: 38,
    borderRadius: 8,
    backgroundColor: colors.accent,
    alignItems: 'center',
    justifyContent: 'center',
  },
  brandMarkText: { color: '#18243a', fontSize: 21, fontWeight: '700' },
  camera: { flex: 1, backgroundColor: colors.bg },
  cameraHint: {
    position: 'absolute',
    bottom: 48,
    left: 20,
    right: 20,
    padding: 20,
    borderRadius: 16,
    backgroundColor: '#111318ee',
  },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 20,
  },
  kicker: { color: colors.muted, fontSize: 9, letterSpacing: 1.1 },
  title: { color: colors.text, fontSize: 23, fontWeight: '600', marginTop: 3, letterSpacing: -0.4 },
  section: { color: colors.text, fontSize: 16, fontWeight: '600', marginBottom: 8 },
  sectionLabel: {
    color: colors.muted,
    fontSize: 9,
    letterSpacing: 1.1,
    marginTop: 22,
    marginBottom: 10,
  },
  muted: { color: colors.muted, lineHeight: 20 },
  offlineText: { color: colors.amber, lineHeight: 20, marginTop: 8 },
  text: { color: colors.text },
  card: {
    backgroundColor: colors.panel,
    borderColor: colors.line,
    borderWidth: 1,
    borderRadius: 10,
    padding: 16,
    marginBottom: 14,
  },
  primary: {
    backgroundColor: colors.accent,
    padding: 13,
    borderRadius: 8,
    alignItems: 'center',
    marginTop: 16,
  },
  primarySmall: {
    backgroundColor: colors.accent,
    paddingHorizontal: 14,
    borderRadius: 8,
    justifyContent: 'center',
  },
  buttonText: { color: '#18243a', fontWeight: '600' },
  secondary: {
    borderColor: colors.line,
    borderWidth: 1,
    padding: 13,
    borderRadius: 8,
    alignItems: 'center',
    marginTop: 10,
  },
  input: {
    backgroundColor: '#111315',
    color: colors.text,
    borderColor: colors.line,
    borderWidth: 1,
    borderRadius: 8,
    padding: 12,
    marginTop: 12,
    minHeight: 48,
  },
  promptRow: { flexDirection: 'row', gap: 8 },
  promptInput: { flex: 1, marginTop: 0 },
  dot: { width: 10, height: 10, borderRadius: 10 },
  online: { backgroundColor: colors.green },
  offline: { backgroundColor: colors.red },
  patch: {
    backgroundColor: colors.panel,
    borderBottomColor: colors.line,
    borderBottomWidth: 1,
    paddingVertical: 14,
    flexDirection: 'row',
    justifyContent: 'space-between',
    gap: 12,
  },
  patchCopy: { flex: 1 },
  patchHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  diff: { maxHeight: 260, backgroundColor: '#0f1114', marginTop: 12, padding: 10 },
  diffText: { color: colors.text, fontFamily: 'monospace', fontSize: 11 },
  syntaxkeyword: { color: '#bacdf8' },
  syntaxstring: { color: '#c6e7ce' },
  syntaxnumber: { color: '#ebc589' },
  syntaxcomment: { color: '#7d8590' },
  syntaxpunctuation: { color: '#a9b0ba' },
  syntaxplain: { color: colors.text },
  addition: { color: '#70c981' },
  deletion: { color: '#e97873' },
  patchActions: { flexDirection: 'row', alignItems: 'center', gap: 14 },
  approve: { color: colors.green, fontWeight: '600' },
  deny: { color: colors.red, fontWeight: '600' },
  feed: { color: colors.muted, paddingVertical: 5 },
  notificationRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginBottom: 14,
    paddingHorizontal: 2,
  },
  notificationDot: { width: 8, height: 8, borderRadius: 4, backgroundColor: colors.muted },
  notificationDotOn: { backgroundColor: colors.green },
  notificationText: { color: colors.muted, fontSize: 11, flex: 1 },
  webNotice: {
    borderColor: colors.line,
    borderWidth: 1,
    borderRadius: 10,
    backgroundColor: colors.panel,
    padding: 12,
    marginBottom: 14,
  },
  webNoticeText: { color: colors.muted, fontSize: 12, lineHeight: 18 },
  // Same box as the site notice, tinted amber: it reports a problem, not news.
  versionNotice: { borderColor: colors.amber, marginBottom: 10 },
  commandCard: { borderColor: colors.amber },
  noticeActions: { flexDirection: 'row', gap: 16, marginTop: 8 },
  noticeLink: { paddingVertical: 2 },
  noticeLinkText: { color: colors.accent, fontWeight: '600', fontSize: 12 },
  routeHint: {
    color: colors.muted,
    fontSize: 10,
    letterSpacing: 0.4,
    marginTop: -10,
    marginBottom: 12,
  },
});
