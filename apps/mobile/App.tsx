import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Animated,
  AppState,
  ActivityIndicator,
  Dimensions,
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
  useColorScheme,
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
  parseMarkdown,
  isSafeHref,
  type InlineSpan,
  type MarkdownBlock,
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

/** Where the phone reaches this desktop through the bridge HTTP API. */
const DESKTOP_GATEWAY_PATH = '/api/invoke';

/** Public download used when the site points people at the Android app. */
const APK_URL = 'https://github.com/luizhmmachado/Vektoris/releases/latest';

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
/** One inline run: bold, italic, strikethrough, code and links, as spans. */
function MarkdownSpans({ spans, color }: { spans: InlineSpan[]; color: string }) {
  return (
    <>
      {spans.map((span, index) => {
        switch (span.type) {
          case 'strong':
            return (
              <Text key={index} style={[chatStyles.bubbleText, { color, fontWeight: '700' }]}>
                {span.text}
              </Text>
            );
          case 'em':
            return (
              <Text key={index} style={[chatStyles.bubbleText, { color, fontStyle: 'italic' }]}>
                {span.text}
              </Text>
            );
          case 'strike':
            return (
              <Text
                key={index}
                style={[chatStyles.bubbleText, { color, textDecorationLine: 'line-through' }]}
              >
                {span.text}
              </Text>
            );
          case 'code':
            return (
              <Text
                key={index}
                style={[
                  chatStyles.bubbleText,
                  { color, fontFamily: Platform.select({ default: 'monospace' }), opacity: 0.95 },
                ]}
              >
                {span.text}
              </Text>
            );
          case 'link':
            return (
              <Text
                key={index}
                style={[chatStyles.bubbleText, { color, textDecorationLine: 'underline' }]}
                onPress={() => {
                  if (isSafeHref(span.href)) void Linking.openURL(span.href).catch(() => {});
                }}
              >
                {span.text}
              </Text>
            );
          default:
            return (
              <Text key={index} style={[chatStyles.bubbleText, { color }]}>
                {span.text}
              </Text>
            );
        }
      })}
    </>
  );
}

/**
 * An AI answer drawn as the Markdown it is written in, so what the model
 * emphasized does not reach the reader as a pair of asterisks.
 */
function MarkdownText({ text, color }: { text: string; color: string }) {
  const blocks: MarkdownBlock[] = parseMarkdown(text);
  return (
    <View>
      {blocks.map((block, index) => {
        switch (block.type) {
          case 'heading':
            return (
              <Text
                key={index}
                style={[
                  chatStyles.bubbleText,
                  {
                    color,
                    fontWeight: '700',
                    fontSize: block.level <= 3 ? 15 : 13.5,
                    marginBottom: 4,
                  },
                ]}
              >
                <MarkdownSpans spans={block.spans} color={color} />
              </Text>
            );
          case 'code':
            return (
              <View key={index} style={markdownStyles.codeBlock}>
                <Text style={markdownStyles.codeText} selectable>
                  {block.text}
                </Text>
              </View>
            );
          case 'list': {
            const marker = (position: number) =>
              block.ordered ? `${block.start + position}.` : '•';
            return (
              <View key={index} style={markdownStyles.list}>
                {block.items.map((item, position) => (
                  <View key={position} style={markdownStyles.listRow}>
                    <Text style={[chatStyles.bubbleText, { color }]}>{`${marker(position)} `}</Text>
                    <View style={markdownStyles.listBody}>
                      <Text style={[chatStyles.bubbleText, { color }]}>
                        <MarkdownSpans spans={item} color={color} />
                      </Text>
                    </View>
                  </View>
                ))}
              </View>
            );
          }
          case 'quote':
            return (
              <View key={index} style={markdownStyles.quote}>
                <Text style={[chatStyles.bubbleText, { color }]}>
                  <MarkdownSpans spans={block.spans} color={color} />
                </Text>
              </View>
            );
          case 'rule':
            return <View key={index} style={markdownStyles.rule} />;
          default:
            return (
              <Text key={index} style={[chatStyles.bubbleText, { color, marginBottom: 6 }]}>
                <MarkdownSpans spans={block.spans} color={color} />
              </Text>
            );
        }
      })}
    </View>
  );
}

/** The few surfaces a block needs; colours come from the caller. */
const markdownStyles = StyleSheet.create({
  codeBlock: {
    marginBottom: 8,
    padding: 6,
    borderRadius: 6,
    backgroundColor: 'rgba(127, 127, 127, 0.14)',
  },
  codeText: {
    fontFamily: Platform.select({ default: 'monospace' }),
    fontSize: 12,
    lineHeight: 18,
  },
  list: {
    marginBottom: 6,
  },
  listRow: {
    flexDirection: 'row',
  },
  listBody: {
    flex: 1,
  },
  quote: {
    marginBottom: 8,
    paddingLeft: 9,
    borderLeftWidth: 2,
    borderLeftColor: 'rgba(127, 127, 127, 0.5)',
  },
  rule: {
    height: 1,
    marginVertical: 8,
    backgroundColor: 'rgba(127, 127, 127, 0.3)',
  },
});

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
      {message.content ? (
        <MarkdownText text={message.content} color={chatStyles.bubbleText.color} />
      ) : (
        <Text style={chatStyles.bubbleText}>…</Text>
      )}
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

/**
 * The desktop is the only place with a Rust host, so a phone can only read the
 * chain and the project context through the bridge it already trusts. When the
 * site is served by that desktop the same-origin API answers; any other host
 * simply has no data.
 */
async function callDesktop<T>(command: string, args: Record<string, unknown> = {}): Promise<T> {
  const response = await fetch(DESKTOP_GATEWAY_PATH, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ command, args }),
    cache: 'no-store',
  });
  const body = (await response.json().catch(() => ({}))) as { result?: T; error?: string };
  if (!response.ok || body.error) {
    throw new Error(body.error ?? `O desktop respondeu ${response.status}.`);
  }
  return body.result as T;
}
/** Where the phone reaches this desktop, for the app bar on the right. */
function hostLabelOrDesktop(activeHost: string | null, pairing: PairingPayload | null): string {
  if (activeHost) return uniqueHostLabel(activeHost);
  if (pairing) return pairing.workspaceName;
  return 'Sem desktop';
}

function uniqueHostLabel(url: string): string {
  const label = hostLabel(url);
  return label.length > 28 ? `${label.slice(0, 27)}…` : label;
}

type ThemePreference = 'system' | 'light' | 'dark';
type ResolvedTheme = 'light' | 'dark';
type MobileSection = 'projects' | 'prompt' | 'review' | 'settings' | 'providers';

const THEME_KEY = 'vektoris.mobile.theme.v1';

const SECTIONS: { id: MobileSection; label: string }[] = [
  { id: 'projects', label: 'Projetos' },
  { id: 'prompt', label: 'Prompt' },
  { id: 'review', label: 'Revisão' },
  { id: 'settings', label: 'Ajustes' },
  { id: 'providers', label: 'Provedores' },
];

const STEP_LABEL: Record<MobileSection, string | null> = {
  projects: '1 de 3 · Projeto',
  prompt: '2 de 3 · Prompt',
  review: '3 de 3 · Revisão',
  settings: null,
  providers: null,
};

const THEME_OPTIONS: { id: ThemePreference; label: string }[] = [
  { id: 'system', label: 'Sistema' },
  { id: 'light', label: 'Claro' },
  { id: 'dark', label: 'Escuro' },
];

const SETTINGS_SECTIONS: { id: string; label: string; hint: string }[] = [
  { id: 'providers', label: 'Provedores', hint: 'Chaves de API e credenciais' },
  { id: 'models', label: 'Modelos e ordem', hint: 'Preferências, prioridade e reserva' },
  { id: 'project', label: 'Projeto', hint: 'Contexto e regras do projeto' },
  { id: 'devices', label: 'Dispositivos', hint: 'Pareamento por LAN e QR' },
  { id: 'advanced', label: 'Avançado', hint: 'Executor, MCP e diagnósticos' },
];

/** A light/dark pair per surface, so every screen paints itself from the theme. */
function palette(dark: boolean) {
  return dark
    ? {
        bg: '#14171c',
        canvas: '#14171c',
        card: '#191d24',
        line: '#343c48',
        active: '#222831',
        accent: '#bacdf8',
        onAccent: '#14171c',
        text: '#eceef2',
        muted: '#a9b0ba',
        addBg: '#16281c',
        addText: '#c6e7ce',
        delBg: '#2b1a19',
        delText: '#f0b8b5',
        amber: '#d29922',
        red: '#e97873',
      }
    : {
        bg: '#fbfaf7',
        canvas: '#fbfaf7',
        card: '#ffffff',
        line: '#dcddd4',
        active: '#e4eee7',
        accent: '#1d5346',
        onAccent: '#ffffff',
        text: '#202725',
        muted: '#505d57',
        addBg: '#e7f2e9',
        addText: '#27533a',
        delBg: '#f7e9e6',
        delText: '#843f38',
        amber: '#8a5a12',
        red: '#843f38',
      };
}

/** Diff-line colours per change type: additions, deletions and untouched context. */
function syntaxTone(styleSheet: Record<string, unknown>, kind: string): unknown {
  return kind === 'addition'
    ? styleSheet.syntaxadd
    : kind === 'deletion'
      ? styleSheet.syntaxdel
      : styleSheet.syntaxcontext;
}

/** True only for a build with a native host (the APK), never for the served site. */
function hasNativeHost(): boolean {
  const runtime = (globalThis as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
  return typeof runtime !== 'undefined';
}

type NativeInvoke = <T>(command: string, args?: Record<string, unknown>) => Promise<T>;

/**
 * Commands go to the desktop host when the phone runs inside the APK (which
 * injects `__TAURI_INTERNALS__.invoke`) and to the bridge HTTP API on the site,
 * so one build works both installed and served without bundling the host SDK.
 */
async function clientInvoke<T>(command: string, args: Record<string, unknown> = {}): Promise<T> {
  if (!hasNativeHost()) return callDesktop<T>(command, args);
  const runtime = (globalThis as { __TAURI_INTERNALS__?: { invoke?: NativeInvoke } })
    .__TAURI_INTERNALS__;
  if (typeof runtime?.invoke !== 'function') return callDesktop<T>(command, args);
  return runtime.invoke<T>(command, args);
}

/** Providers the desktop knows, spelled the way the window spells them. */
function providerLabel(providerId: string): string {
  const known: Record<string, string> = {
    auto: 'Seleção automática',
    claude: 'Claude',
    codex: 'Codex',
    copilot: 'GitHub Copilot',
    gemini: 'Gemini',
    grok: 'Grok',
    kimi: 'Kimi',
    deepseek: 'DeepSeek',
    qwen: 'Qwen',
    mistral: 'Mistral',
    groq: 'Groq',
    openrouter: 'OpenRouter',
    ollama: 'Ollama',
    lmstudio: 'LM Studio',
  };
  const label = known[providerId];
  if (label) return label;
  return providerId.charAt(0).toUpperCase() + providerId.slice(1);
}

/** When a provider last answered, in the short form a phone shows. */
function formatMoment(value: string): string {
  const time = Date.parse(value);
  if (Number.isNaN(time)) return 'agora há pouco';
  const minutes = Math.max(0, Math.round((Date.now() - time) / 60_000));
  if (minutes < 1) return 'agora';
  if (minutes < 60) return `há ${minutes} min`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `há ${hours} h`;
  return `há ${Math.round(hours / 24)} d`;
}

const NAV_ITEMS: { id: 'projects' | 'prompt' | 'review' | 'settings'; label: string }[] = [
  { id: 'projects', label: 'Projetos' },
  { id: 'prompt', label: 'Prompt' },
  { id: 'review', label: 'Revisão' },
  { id: 'settings', label: 'Ajustes' },
];

/** Providers are reached from Ajustes, so they light the same tab. */
function navActive(section: string, id: string): boolean {
  if (id === 'settings') return section === 'settings' || section === 'providers';
  return section === id;
}

export default function App() {
  const systemScheme = useColorScheme();
  const [themePreference, setThemePreference] = useState<ThemePreference>('system');
  const resolved: ResolvedTheme =
    themePreference === 'system' ? (systemScheme === 'dark' ? 'dark' : 'light') : themePreference;
  const theme: ResolvedTheme = resolved;
  const colors = useMemo(() => palette(resolved === 'dark'), [resolved]);
  const styles = useMemo(() => createStyles(colors), [colors]);
  const [section, setSection] = useState<
    'projects' | 'prompt' | 'review' | 'settings' | 'providers'
  >('projects');
  const [sectionHistory, setSectionHistory] = useState<string[]>([]);
  const [settingsTopic, setSettingsTopic] = useState<string | null>(null);
  const [providers, setProviders] = useState<{ id: string; kind: string; label?: string }[]>([]);
  const [chainEntries, setChainEntries] = useState<{ providerId: string; enabled: boolean }[]>([]);
  const [lastUsed, setLastUsed] = useState<Record<string, string>>({});
  const [recentDecisions, setRecentDecisions] = useState<
    { id: string; path: string; decision: string; at: string }[]
  >([]);
  const [savedPreferences, setSavedPreferences] = useState<string[]>([]);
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
        addFeed('Notificações em segundo plano precisam do aplicativo Vektoris (APK) no Android.');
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

  const decidePatch = (
    item: PatchSummary,
    decision: 'approve' | 'deny',
    reason = 'Denied from companion',
  ) => {
    const active = transport.current;
    if (!active) return;
    // Only follow the queue when the decided patch was open; otherwise the tap
    // came from the list and there is nothing to advance in the detail card.
    const wasOpen = selectedPatch?.id === item.id;
    const next = wasOpen ? nextPending(currentPatches, item.id) : undefined;
    const command =
      decision === 'approve'
        ? { type: 'approve_patch' as const, patchId: item.id }
        : { type: 'deny_patch' as const, patchId: item.id, reason };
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
  /** Tools the open patches would need, so the review screen can say what is allowed. */
  const allowedToolsList = useMemo(() => {
    const seen = new Set<string>();
    for (const patch of patches) {
      // A patch carries the providers (tools) that produced it; the review card
      // lists them so a person sees what the agent was allowed to touch.
      if (patch.providerId) seen.add(patch.providerId);
    }
    return [...seen].map((id) => ({ id }));
  }, [patches]);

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

  const renderProjects = () => (
    <>
      <View style={styles.stepLine}>
        <Text style={styles.kicker}>{STEP_LABEL.projects}</Text>
      </View>
      <View style={styles.pageHead}>
        <Text style={styles.pageTitle}>Abra um projeto</Text>
        <Text style={styles.pageSubtitle}>Escolha um projeto recente no desktop conectado.</Text>
      </View>
      <View style={styles.group}>
        <Text style={styles.groupTitle}>Recentes</Text>
        {!connected ? (
          <View style={styles.card}>
            <Text style={styles.section}>Sem conexão com o desktop</Text>
            <Text style={styles.muted}>
              {connectionError ??
                'O desktop está fechado ou fora de alcance. Reconectando sozinho: o histórico salvo continua disponível em Revisão.'}
            </Text>
            <Pressable style={styles.buttonPrimary} onPress={reconnect}>
              <Text style={styles.buttonPrimaryLabel}>Reconectar</Text>
            </Pressable>
            <Pressable style={styles.buttonOutline} onPress={() => void scan()}>
              <Text style={styles.buttonOutlineLabel}>Ler novo QR code</Text>
            </Pressable>
            {pairing ? (
              <Pressable onPress={forgetDesktop} style={styles.buttonQuiet}>
                <Text style={styles.buttonQuietLabel}>Esquecer este desktop</Text>
              </Pressable>
            ) : null}
          </View>
        ) : (projects?.recents ?? []).length === 0 ? (
          <View style={styles.card}>
            <Text style={styles.muted}>O desktop ainda não abriu nenhum projeto.</Text>
          </View>
        ) : (
          (projects?.recents ?? []).map((item) => {
            const active = projects?.current?.path === item.path;
            return (
              <View key={item.path} style={styles.projectCard}>
                <View style={styles.projectCopy}>
                  <Text style={styles.projectName} numberOfLines={1}>
                    {item.name}
                  </Text>
                  <Text style={styles.projectPath} numberOfLines={1}>
                    {item.path}
                  </Text>
                </View>
                {active ? (
                  <View style={styles.projectBadge}>
                    <Text style={styles.projectBadgeText}>aberto</Text>
                  </View>
                ) : (
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => openProject(item.path)}
                    style={styles.buttonPrimarySmall}
                  >
                    <Text style={styles.buttonPrimaryLabel}>Abrir</Text>
                  </Pressable>
                )}
              </View>
            );
          })
        )}
      </View>
      {projects?.allowAnyPath && connected ? (
        <View style={styles.group}>
          <Text style={styles.groupTitle}>Troca livre</Text>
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
          <Pressable style={styles.buttonOutline} onPress={() => openProject(projectPath)}>
            <Text style={styles.buttonOutlineLabel}>Abrir esta pasta</Text>
          </Pressable>
        </View>
      ) : null}
      {projectError ? <Text style={styles.warning}>{projectError}</Text> : null}
      <View style={styles.hairline} />
      <View style={styles.group}>
        <Text style={[styles.kicker, styles.kickerAccent]}>
          {connected
            ? `Android conectado ao desktop${activeHost ? ` · ${activeHost}` : ''}`
            : 'Desktop ainda não pareado'}
        </Text>
        <Text style={styles.footnote}>Para abrir outra pasta, use o Vektoris no computador.</Text>
      </View>
    </>
  );

  const renderProviders = () => (
    <>
      <View style={styles.pageHead}>
        <Text style={styles.pageTitle}>Provedores</Text>
        <Text style={styles.pageSubtitle}>
          {providers.length === 0
            ? 'Conecte o desktop para ver os provedores e o que já responderam.'
            : `${providers.length} ${providers.length === 1 ? 'provedor' : 'provedores'} neste desktop. A cadeia é a ordem em que eles assumem.`}
        </Text>
      </View>
      <View style={styles.card}>
        {providers.length === 0 ? (
          <Text style={styles.muted}>
            Nada aqui sem desktop: o celular não fala com provedor nenhum sozinho.
          </Text>
        ) : (
          providers.map((provider, index) => {
            const entry = chainEntries.find((item) => item.providerId === provider.id);
            const used = lastUsed[provider.id];
            const position = chainEntries.findIndex((item) => item.providerId === provider.id);
            return (
              <View key={provider.id}>
                {index > 0 ? <View style={styles.divider} /> : null}
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`${providerLabel(provider.id)} na cadeia`}
                  disabled={!connected}
                  onPress={() => toggleProvider(provider.id)}
                  style={styles.providerRow}
                >
                  <View style={styles.providerCopy}>
                    <Text style={styles.providerName}>{providerLabel(provider.id)}</Text>
                    <Text style={styles.providerMeta}>
                      {provider.kind} · {provider.id}
                    </Text>
                    <Text style={styles.providerMeta}>
                      {used ? `usado em ${formatMoment(used)}` : 'ainda não usado neste app'}
                    </Text>
                  </View>
                  {provider.id === 'auto' ? (
                    <Text style={styles.providerBadge}>automática</Text>
                  ) : (
                    <Text style={[styles.providerBadge, entry?.enabled && styles.providerBadgeOn]}>
                      {entry?.enabled ? `${position + 1}º` : 'reserva'}
                    </Text>
                  )}
                </Pressable>
              </View>
            );
          })
        )}
      </View>
      {connected ? (
        <Pressable style={styles.buttonOutline} onPress={enableAllProviders}>
          <Text style={styles.buttonOutlineLabel}>Deixar todos na cadeia</Text>
        </Pressable>
      ) : null}
      <Text style={styles.footnote}>
        Chaves de API ficam só no computador: aqui você vê quais provedores respondem.
      </Text>
    </>
  );
  const renderPrompt = () => (
    <>
      <View style={styles.stepLine}>
        <Text style={styles.kicker}>{STEP_LABEL.prompt}</Text>
      </View>
      <View style={styles.pageHead}>
        <Text style={styles.pageTitle}>Novo prompt</Text>
        <Text style={styles.pageSubtitle}>
          Nada será gravado no projeto antes da sua aprovação.
        </Text>
      </View>
      {chat?.messages.length || showTypingBubble ? (
        <ScrollView
          ref={messagesRef}
          nestedScrollEnabled
          style={[chatStyles.transcript, keyboardVisible && chatStyles.transcriptKeyboardOpen]}
          contentContainerStyle={chatStyles.transcriptContent}
        >
          {(chat?.messages ?? []).map((message) => (
            <ChatBubble key={message.id} message={message} />
          ))}
          {showTypingBubble ? (
            <TypingBubble providerId={lastConversationalMessage?.providerId} />
          ) : null}
        </ScrollView>
      ) : null}
      <View style={styles.card}>
        <View style={styles.cardSection}>
          <Text style={styles.fieldLabel}>Seu prompt</Text>
          <TextInput
            value={prompt}
            onChangeText={setPrompt}
            placeholder={
              connected
                ? 'Descreva o que a cadeia de IAs deve fazer'
                : 'Offline — conecte o desktop para enviar'
            }
            placeholderTextColor={colors.muted}
            multiline
            style={styles.promptField}
          />
        </View>
        <View style={styles.divider} />
        <View style={styles.modelRow}>
          <View style={styles.modelCopy}>
            <Text style={styles.modelLabel}>Modelo</Text>
            <Text style={styles.modelValue}>Seleção automática</Text>
          </View>
          <Text style={styles.modelChevron}>⌄</Text>
        </View>
      </View>
      <Pressable
        accessibilityRole="button"
        disabled={!canSend}
        onPress={sendPrompt}
        style={[styles.buttonPrimary, !canSend && styles.buttonDisabled]}
      >
        <Text style={styles.buttonPrimaryLabel}>
          {showTypingBubble ? 'Enviando…' : 'Enviar prompt'}
        </Text>
      </Pressable>
      {!connected ? (
        <Text style={styles.footnote}>
          Sem conexão o prompt não sai daqui: pareie o desktop em Ajustes → Dispositivos.
        </Text>
      ) : null}
    </>
  );

  /** Restores the last theme choice; "sistema" is not persisted, it is the default. */
  useEffect(() => {
    let active = true;
    void multiGet([THEME_KEY])
      .then((entries) => {
        if (!active) return;
        const stored = Object.fromEntries(entries) as Record<string, string | null>;
        const saved = stored[THEME_KEY];
        if (saved === 'light' || saved === 'dark' || saved === 'system') setThemePreference(saved);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);

  const chooseTheme = (next: ThemePreference) => {
    setThemePreference(next);
    void setItem(THEME_KEY, next).catch(() => undefined);
  };

  /** Reads the chain, the project context and the providers from the desktop host. */
  const refreshDesktopDetails = () => {
    if (!hasNativeHost()) return;
    void clientInvoke<{
      providers?: { id: string; kind: string; label?: string }[];
      chain?: { entries: { providerId: string; enabled: boolean }[] };
      lastUsed?: Record<string, string>;
      memoryEntries?: string[];
      recentDecisions?: { id: string; path: string; decision: string; at: string }[];
    }>('read_project_context')
      .then((context) => {
        if (!context) return;
        if (Array.isArray(context.providers)) setProviders(context.providers);
        if (Array.isArray(context.chain?.entries)) setChainEntries(context.chain.entries);
        if (context.lastUsed) setLastUsed(context.lastUsed);
        if (Array.isArray(context.memoryEntries)) setSavedPreferences(context.memoryEntries);
        if (Array.isArray(context.recentDecisions)) setRecentDecisions(context.recentDecisions);
      })
      .catch(() => undefined);
  };

  useEffect(() => {
    refreshDesktopDetails();
  }, []);

  const saveChain = async (entries: { providerId: string; enabled: boolean }[]) => {
    try {
      // The desktop answers with the chain it saved: adopting that answer keeps
      // this screen from ever showing a provider as off after a successful save.
      const saved = await clientInvoke<{ entries: { providerId: string; enabled: boolean }[] }>(
        'save_chain',
        { chain: { entries } },
      );
      setChainEntries(saved.entries);
      addFeed('Cadeia de IAs atualizada pelo celular.');
    } catch (error) {
      addFeed(`Não foi possível salvar a cadeia: ${String(error)}`);
    }
  };

  const rememberPreferences = async (entries: string[]) => {
    try {
      await clientInvoke('remember_preferences', { entries });
      setSavedPreferences(entries);
      refreshDesktopDetails();
    } catch (error) {
      addFeed(`Não foi possível salvar as preferências: ${String(error)}`);
    }
  };

  const chainEntriesOf = (enabled: boolean) =>
    providers
      .filter((provider) => provider.id !== 'auto')
      .map((provider) => ({
        providerId: provider.id,
        enabled,
      }));

  const toggleProvider = (providerId: string) => {
    const exists = chainEntries.some((entry) => entry.providerId === providerId);
    const next = exists
      ? chainEntries.filter((entry) => entry.providerId !== providerId)
      : [...chainEntries, { providerId, enabled: true }];
    void saveChain(next);
  };

  type ChainEntryLike = { providerId: string; enabled: boolean };
  const moveProvider = (providerId: string, direction: -1 | 1) => {
    const from = chainEntries.findIndex((entry) => entry.providerId === providerId);
    const to = from + direction;
    if (from < 0 || to < 0 || to >= chainEntries.length) return;
    // Os índices vieram do findIndex e do limite acima, mas o tsc não sabe disso:
    // remontar a lista mantém a troca sem prometer que os itens existem.
    const next: ChainEntryLike[] = [];
    chainEntries.forEach((entry, position) => {
      if (position === from) next.push(chainEntries[to] ?? entry);
      else if (position === to) next.push(chainEntries[from] ?? entry);
      else next.push(entry);
    });
    void saveChain(next);
  };

  const enableAllProviders = () => {
    void saveChain(chainEntriesOf(true));
  };

  const useSavedPreferences = () => {
    if (savedPreferences.length === 0) {
      addFeed('O desktop ainda não guardou preferências deste projeto.');
      return;
    }
    setPrompt(savedPreferences.join('\n'));
    goToSection('prompt');
    addFeed('Preferências do projeto recolocadas no campo do prompt.');
  };

  const renderReview = () => (
    <>
      <View style={styles.stepLine}>
        <Text style={styles.kicker}>{STEP_LABEL.review}</Text>
      </View>
      <View style={styles.pageHead}>
        <Text style={styles.pageTitle}>Revisão</Text>
        <Text style={styles.pageSubtitle}>
          {currentPatches.length > 0
            ? `${currentPatches.length} ${currentPatches.length === 1 ? 'alteração' : 'alterações'} esperando o seu sim antes de entrar no projeto.`
            : 'Nada pendente: a IA avisa aqui antes de gravar qualquer alteração.'}
        </Text>
      </View>
      {pendingCommand ? (
        <View style={[styles.card, styles.commandCard]}>
          <Text style={styles.section}>Liberar esta ação para a IA?</Text>
          <Text style={styles.text}>{pendingCommand.description}</Text>
          <Text style={styles.muted}>
            Isto acontece no computador com o Vektoris aberto, no projeto aberto. Só autorize se
            estiver acompanhando o trabalho — a IA não faz nada sem este sim.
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
              <Text style={styles.buttonQuietLabel}>Recusar</Text>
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
      <View style={styles.group}>
        <Text style={styles.groupTitle}>Alterações pendentes · {currentPatches.length}</Text>
        {currentPatches.length === 0 ? (
          <Text style={styles.muted}>Nenhuma alteração esperando aprovação neste projeto.</Text>
        ) : (
          currentPatches.map((item) => (
            <View key={item.id} style={styles.card}>
              <View style={styles.patchRow}>
                <View style={styles.patchCopy}>
                  <Text style={styles.text} numberOfLines={1}>
                    {item.filePath}
                  </Text>
                  <Text style={styles.muted}>
                    +{item.additions} −{item.deletions} · {item.changeType}
                  </Text>
                </View>
                <Pressable
                  disabled={!connected}
                  onPress={() => sendBridgeCommand({ type: 'request_patch', patchId: item.id })}
                >
                  <Text style={styles.linkText}>Ver</Text>
                </Pressable>
              </View>
              <View style={styles.patchActions}>
                <Pressable disabled={!connected} onPress={() => decidePatch(item, 'deny')}>
                  <Text style={styles.buttonQuietLabel}>Recusar</Text>
                </Pressable>
                <Pressable
                  style={styles.buttonPrimarySmall}
                  disabled={!connected}
                  onPress={() => decidePatch(item, 'approve')}
                >
                  <Text style={styles.buttonPrimaryLabel}>Aprovar</Text>
                </Pressable>
              </View>
            </View>
          ))
        )}
      </View>
      {selectedPatch ? (
        <View style={styles.card}>
          <View style={styles.cardHeader}>
            <Text style={styles.text} numberOfLines={1}>
              {selectedPatch.filePath}
            </Text>
            <Pressable onPress={() => setSelectedPatch(null)}>
              <Text style={styles.muted}>Fechar</Text>
            </Pressable>
          </View>
          <ScrollView style={styles.diff}>
            {selectedPatch.hunks.flatMap((hunk) =>
              hunk.lines.map((line, index) => {
                // The patch line kind drives both the row background and the code tone.
                const kind: string = String(line.type);
                const row =
                  kind === 'addition'
                    ? styles.diffAddLine
                    : kind === 'deletion'
                      ? styles.diffDelLine
                      : styles.diffContextLine;
                return (
                  <Text
                    key={`${hunk.id}-${index}`}
                    style={[styles.diffLine, row, syntaxTone(styles, kind) as never]}
                  >
                    {kind === 'addition' ? '+' : kind === 'deletion' ? '−' : ' '}
                    {line.content}
                  </Text>
                );
              }),
            )}
          </ScrollView>
          <View style={styles.patchActions}>
            <Pressable disabled={!connected} onPress={() => decidePatch(selectedPatch, 'deny')}>
              <Text style={styles.deny}>Recusar</Text>
            </Pressable>
            <Pressable
              style={styles.buttonPrimarySmall}
              disabled={!connected}
              onPress={() => decidePatch(selectedPatch, 'approve')}
            >
              <Text style={styles.buttonPrimaryLabel}>Aprovar</Text>
            </Pressable>
          </View>
        </View>
      ) : null}
      {allowedToolsList.length > 0 ? (
        <View style={styles.group}>
          <Text style={styles.groupTitle}>Ferramentas liberadas</Text>
          {allowedToolsList.map((tool) => (
            <Text key={tool.id} style={styles.mutedItem}>
              {tool.id}
            </Text>
          ))}
        </View>
      ) : null}
    </>
  );

  /** Sections behave like screens: the app bar leads back to where you came from. */
  const goToSection = (id: MobileSection) => {
    setSection((current) => {
      if (current !== id) setSectionHistory((history) => [...history, current]);
      return id;
    });
    setSettingsTopic(null);
    if (id === 'providers') refreshDesktopDetails();
  };

  const openSettingsTopic = (topic: string) => {
    // Ajustes opened from another section keeps the way back on the history
    // stack, so leaving a topic returns to Ajustes and never past it.
    setSection((current) => {
      if (current !== 'settings') setSectionHistory((history) => [...history, current]);
      return 'settings';
    });
    setSettingsTopic(topic);
    if (topic === 'providers') goToSection('providers');
  };

  const canGoBack = sectionHistory.length > 0 || (section === 'settings' && settingsTopic !== null);

  const goBack = () => {
    if (section === 'settings' && settingsTopic !== null) {
      setSettingsTopic(null);
      return;
    }
    setSectionHistory((history) => {
      const next = [...history];
      const previous = next.pop();
      if (
        previous === 'projects' ||
        previous === 'prompt' ||
        previous === 'review' ||
        previous === 'settings' ||
        previous === 'providers'
      ) {
        setSection(previous);
      }
      return next;
    });
  };

  const sectionTitle = settingsTopic
    ? (SETTINGS_SECTIONS.find((item) => item.id === settingsTopic)?.label ?? 'Ajustes')
    : (SECTIONS.find((item) => item.id === section)?.label ?? 'Vektoris');

  const renderSettings = () => (
    <>
      {settingsTopic === null ? (
        <>
          <View style={styles.pageHead}>
            <Text style={styles.pageTitle}>Configurações</Text>
            <Text style={styles.pageSubtitle}>
              Gerencie o ambiente sem sair da tarefa em andamento.
            </Text>
          </View>
          <View style={styles.categoryCard}>
            {SETTINGS_SECTIONS.map((item, index) => (
              <View key={item.id}>
                {index > 0 ? <View style={styles.divider} /> : null}
                <Pressable
                  accessibilityRole="button"
                  onPress={() => openSettingsTopic(item.id)}
                  style={styles.categoryRow}
                >
                  <View style={styles.categoryCopy}>
                    <Text style={styles.categoryTitle}>{item.label}</Text>
                    <Text style={styles.categoryHint}>{item.hint}</Text>
                  </View>
                  <Text style={styles.categoryChevron}>›</Text>
                </Pressable>
              </View>
            ))}
          </View>
        </>
      ) : null}
      {settingsTopic === 'models' ? (
        <>
          <View style={styles.pageHead}>
            <Text style={styles.pageTitle}>Modelos e ordem</Text>
            <Text style={styles.pageSubtitle}>
              A cadeia é a ordem em que as IAs assumem: a primeira disponível responde.
            </Text>
          </View>
          <View style={styles.card}>
            {providers.length === 0 ? (
              <Text style={styles.muted}>Conecte o desktop para ver a cadeia deste projeto.</Text>
            ) : (
              [...providers]
                .filter((provider) => provider.id !== 'auto')
                .sort((a, b) => {
                  const rank = (id: string) => {
                    const at = chainEntries.findIndex((entry) => entry.providerId === id);
                    return at < 0 ? chainEntries.length : at;
                  };
                  return rank(a.id) - rank(b.id);
                })
                .map((provider, index) => {
                  const chainIndex = chainEntries.findIndex(
                    (entry) => entry.providerId === provider.id,
                  );
                  const enabled = chainEntries.some(
                    (entry) => entry.providerId === provider.id && entry.enabled,
                  );
                  return (
                    <View key={provider.id}>
                      {index > 0 ? <View style={styles.divider} /> : null}
                      <Pressable
                        accessibilityRole="button"
                        disabled={!connected}
                        onPress={() => toggleProvider(provider.id)}
                        style={styles.providerRow}
                      >
                        <View style={styles.providerCopy}>
                          <Text style={styles.text}>{providerLabel(provider.id)}</Text>
                          <Text style={styles.muted}>
                            {enabled ? 'na cadeia' : 'fora da cadeia'} · {provider.id}
                          </Text>
                        </View>
                        <View style={[styles.toggle, enabled && styles.toggleOn]}>
                          <View style={[styles.toggleKnob, enabled && styles.toggleKnobOn]} />
                        </View>
                      </Pressable>
                      {chainIndex >= 0 ? (
                        <View style={styles.providerRow}>
                          <Pressable
                            accessibilityRole="button"
                            accessibilityLabel={`Subir ${providerLabel(provider.id)} na cadeia`}
                            disabled={!connected || chainIndex === 0}
                            onPress={() => moveProvider(provider.id, -1)}
                          >
                            <Text style={styles.providerBadge}>▲ subir</Text>
                          </Pressable>
                          <Pressable
                            accessibilityRole="button"
                            accessibilityLabel={`Descer ${providerLabel(provider.id)} na cadeia`}
                            disabled={!connected || chainIndex === chainEntries.length - 1}
                            onPress={() => moveProvider(provider.id, 1)}
                          >
                            <Text style={styles.providerBadge}>▼ descer</Text>
                          </Pressable>
                        </View>
                      ) : null}
                    </View>
                  );
                })
            )}
          </View>
        </>
      ) : null}
      {settingsTopic === 'project' ? (
        <>
          <View style={styles.pageHead}>
            <Text style={styles.pageTitle}>Projeto</Text>
            <Text style={styles.pageSubtitle}>
              {projects?.current?.path ?? 'Nenhum projeto aberto no desktop.'}
            </Text>
          </View>
          <View style={styles.group}>
            <Text style={styles.groupTitle}>Projeto ativo no desktop</Text>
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
                <TextInput
                  value={projectPath}
                  onChangeText={setProjectPath}
                  placeholder="/home/usuario/outro-projeto"
                  placeholderTextColor={colors.muted}
                  autoCapitalize="none"
                  autoCorrect={false}
                  style={styles.input}
                />
                <Pressable style={styles.buttonOutline} onPress={() => openProject(projectPath)}>
                  <Text style={styles.buttonOutlineLabel}>Abrir esta pasta</Text>
                </Pressable>
              </>
            ) : (
              <Text style={styles.muted}>
                Para abrir uma pasta que não está na lista, ative a troca livre no desktop:
                Gerenciar IAs → Runtime → Troca de projetos pelo celular.
              </Text>
            )}
            {projectError ? <Text style={styles.warning}>{projectError}</Text> : null}
          </View>
        </>
      ) : null}
      {settingsTopic === 'devices' ? (
        <>
          <View style={styles.pageHead}>
            <Text style={styles.pageTitle}>Dispositivos</Text>
            <Text style={styles.pageSubtitle}>
              {pairing
                ? `Você está usando ${connected ? 'Conexão LAN' : 'o armazenamento do celular'} no ${hostLabelOrDesktop(activeHost, pairing)}.`
                : 'Este celular ainda não está pareado com nenhum desktop.'}
            </Text>
          </View>
          <View style={styles.card}>
            <Text style={styles.section}>Tema</Text>
            <View style={styles.segmented}>
              {THEME_OPTIONS.map((option) => (
                <Pressable
                  key={option.id}
                  accessibilityRole="button"
                  onPress={() => chooseTheme(option.id)}
                  style={[styles.segment, themePreference === option.id && styles.segmentActive]}
                >
                  <Text
                    style={[
                      styles.segmentLabel,
                      themePreference === option.id && styles.segmentLabelActive,
                    ]}
                  >
                    {option.label}
                  </Text>
                </Pressable>
              ))}
            </View>
            <Pressable style={styles.buttonOutline} onPress={() => void scan()}>
              <Text style={styles.buttonOutlineLabel}>Ler QR code do desktop</Text>
            </Pressable>
            {pairing ? (
              <Pressable style={styles.buttonQuiet} onPress={forgetDesktop}>
                <Text style={styles.buttonQuietLabel}>Esquecer este desktop</Text>
              </Pressable>
            ) : null}
          </View>
        </>
      ) : null}
      {settingsTopic === 'advanced' ? (
        <>
          <View style={styles.pageHead}>
            <Text style={styles.pageTitle}>Avançado</Text>
            <Text style={styles.pageSubtitle}>
              O que este celular sabe do computador, sem depender da tela dele.
            </Text>
          </View>
          <View style={styles.group}>
            <Text style={styles.groupTitle}>Diagnóstico</Text>
            <Text style={styles.muted}>
              {pairing ? hostLabelOrDesktop(activeHost, pairing) : 'Desktop não pareado'} ·
              {connected ? ' conectado' : ' desconectado'} · app {PHONE_VERSION}
              {desktopVersion ? ` · desktop ${desktopVersion}` : ''}
            </Text>
            {desktopVersion ? null : (
              <Text style={styles.muted}>
                Esta interface foi feita para o Vektoris 1.3. Um servidor mais antigo não envia a
                versão, então atualize o computador se algo parecer faltando.
              </Text>
            )}
          </View>
          <View style={styles.group}>
            <Text style={styles.groupTitle}>Preferências salvas</Text>
            {savedPreferences.length === 0 ? (
              <Text style={styles.muted}>O projeto ainda não tem preferências salvas.</Text>
            ) : (
              savedPreferences.slice(-6).map((entry, index) => (
                <Text key={`${index}-${entry}`} style={styles.preferenceLine} numberOfLines={3}>
                  {entry}
                </Text>
              ))
            )}
            <Pressable style={styles.buttonOutline} onPress={useSavedPreferences}>
              <Text style={styles.buttonOutlineLabel}>Aplicar no projeto</Text>
            </Pressable>
          </View>
          {recentDecisions.length > 0 ? (
            <View style={styles.group}>
              <Text style={styles.groupTitle}>Últimas decisões</Text>
              {recentDecisions.map((item) => (
                <Text key={item.id} style={styles.mutedItem} numberOfLines={1}>
                  {item.decision} · {item.path}
                </Text>
              ))}
            </View>
          ) : null}
        </>
      ) : null}
    </>
  );

  if (scanning) {
    return (
      <View style={styles.camera}>
        {isWeb ? (
          <View style={styles.cameraHint}>
            <Text style={styles.pageTitle}>Ler o QR do desktop</Text>
            <Text style={styles.muted}>
              Aponte a câmera para o código exibido em Vektoris → Gere o pareamento.
            </Text>
            <BrowserScanner onScanned={onScanned} />
            <Pressable style={styles.buttonQuiet} onPress={() => setScanning(false)}>
              <Text style={styles.buttonQuietLabel}>Cancelar</Text>
            </Pressable>
          </View>
        ) : (
          <CameraScanner onScanned={onScanned} />
        )}
        <StatusBar style={theme === 'dark' ? 'light' : 'dark'} />
      </View>
    );
  }

  return (
    <KeyboardAvoidingView
      style={styles.screen}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <StatusBar style={theme === 'dark' ? 'light' : 'dark'} />
      <View style={styles.appBar}>
        <Text style={styles.appBarBrand}>Vektoris</Text>
        {canGoBack ? (
          <Pressable accessibilityRole="button" onPress={goBack} style={styles.backLink}>
            <Text style={styles.appBarLabel}>‹ {sectionTitle}</Text>
          </Pressable>
        ) : (
          <Text style={styles.appBarLabel} numberOfLines={1}>
            {projects?.current?.name ?? hostLabelOrDesktop(activeHost, pairing)}
          </Text>
        )}
      </View>
      <View style={styles.hairline} />
      <ScrollView
        style={styles.mainArea}
        contentContainerStyle={styles.mainContent}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        {versionMismatch ? (
          <View style={styles.notice}>
            <Text style={styles.noticeText}>{versionMismatch}</Text>
          </View>
        ) : null}
        {showWebNotice ? (
          <View style={styles.notice}>
            <Text style={styles.noticeText}>
              {isIosBrowser
                ? 'No iPhone ou iPad você não instala nada: este site é o app. Pareie com um toque; avisos em segundo plano pedem o APK no Android.'
                : 'Você está no site. Para instalar como aplicativo (câmera nativa e avisos em segundo plano), use o APK do Vektoris no Android.'}
            </Text>
            <View style={styles.noticeActions}>
              {isIosBrowser ? null : (
                <Pressable accessibilityRole="link" onPress={() => void openInBrowser(APK_URL)}>
                  <Text style={styles.noticeLink}>Baixar o APK</Text>
                </Pressable>
              )}
              <Pressable onPress={dismissWebNotice}>
                <Text style={styles.muted}>{isIosBrowser ? 'Entendi' : 'Agora não'}</Text>
              </Pressable>
            </View>
          </View>
        ) : null}
        {notificationsOnThisPlatform ? (
          <Pressable
            accessibilityRole="button"
            onPress={() => void toggleNotifications()}
            style={styles.notificationRow}
          >
            <View
              style={[styles.notificationDot, notificationsEnabled && styles.notificationDotOn]}
            />
            <Text style={styles.notificationText}>
              {notificationsEnabled
                ? 'Notificações ativas · avisamos quando a IA concluir'
                : 'Notificações desligadas · toque para ativar'}
            </Text>
          </Pressable>
        ) : null}
        {section === 'projects' ? renderProjects() : null}
        {section === 'prompt' ? renderPrompt() : null}
        {section === 'review' ? renderReview() : null}
        {section === 'settings' ? renderSettings() : null}
        {section === 'providers' ? renderProviders() : null}
      </ScrollView>
      {canGoBack ? null : (
        <View style={styles.navBar}>
          {NAV_ITEMS.map((item) => {
            const active = navActive(section, item.id);
            return (
              <Pressable
                key={item.id}
                accessibilityRole="tab"
                onPress={() => goToSection(item.id)}
                style={[styles.navItem, active && styles.navItemActive]}
              >
                <Text style={[styles.navLabel, active && styles.navLabelActive]}>{item.label}</Text>
              </Pressable>
            );
          })}
        </View>
      )}
      <View style={styles.gestureBar}>
        <View style={styles.gestureKnob} />
      </View>
    </KeyboardAvoidingView>
  );
}
const createStyles = (c: ReturnType<typeof palette>) =>
  StyleSheet.create({
    screen: { flex: 1, backgroundColor: c.bg },
    appBar: {
      height: 51,
      paddingHorizontal: 20,
      paddingVertical: 11,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      backgroundColor: c.canvas,
    },
    appBarBrand: { color: c.text, fontSize: 17, lineHeight: 24, fontWeight: '700' },
    appBarLabel: { color: c.muted, fontSize: 13, lineHeight: 18, fontWeight: '500', maxWidth: 210 },
    backLink: { paddingVertical: 2 },
    hairline: { height: 1, backgroundColor: c.line },
    mainArea: { flex: 1, backgroundColor: c.canvas },
    mainContent: { paddingHorizontal: 20, paddingVertical: 17, gap: 17 },
    stepLine: { flexDirection: 'row', alignItems: 'center', gap: 10 },
    kicker: { color: c.accent, fontSize: 12, lineHeight: 17, fontWeight: '500' },
    kickerAccent: { color: c.accent, fontSize: 14, lineHeight: 20 },
    pageHead: { gap: 5 },
    pageTitle: {
      color: c.text,
      fontSize: 29,
      lineHeight: 36,
      fontWeight: '600',
      letterSpacing: -0.87,
    },
    pageSubtitle: { color: c.muted, fontSize: 14, lineHeight: 20 },
    group: { gap: 10 },
    groupTitle: { color: c.text, fontSize: 14, lineHeight: 20, fontWeight: '600' },
    projectCard: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
      padding: 14,
      borderRadius: 8,
      borderWidth: 1,
      borderColor: c.line,
      backgroundColor: c.card,
    },
    projectCopy: { flex: 1, gap: 4 },
    projectName: { color: c.text, fontSize: 16, lineHeight: 23, fontWeight: '600' },
    projectPath: { color: c.muted, fontSize: 11, lineHeight: 16, fontFamily: 'monospace' },
    projectBadge: {
      paddingHorizontal: 10,
      paddingVertical: 6,
      borderRadius: 7,
      backgroundColor: c.active,
    },
    projectBadgeText: { color: c.accent, fontSize: 12, lineHeight: 16, fontWeight: '600' },
    card: {
      gap: 10,
      padding: 14,
      borderRadius: 8,
      borderWidth: 1,
      borderColor: c.line,
      backgroundColor: c.card,
    },
    cardSection: { gap: 10 },
    cardHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
    categoryCard: {
      borderRadius: 8,
      borderWidth: 1,
      borderColor: c.line,
      backgroundColor: c.card,
    },
    categoryRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
      paddingHorizontal: 13,
      paddingVertical: 10,
    },
    categoryCopy: { flex: 1, gap: 3 },
    categoryTitle: { color: c.text, fontSize: 15, lineHeight: 21, fontWeight: '600' },
    categoryHint: { color: c.muted, fontSize: 13, lineHeight: 18 },
    categoryChevron: { color: c.muted, fontSize: 18, lineHeight: 26, fontWeight: '500' },
    divider: { height: 1, backgroundColor: c.line },
    fieldLabel: { color: c.text, fontSize: 13, lineHeight: 18, fontWeight: '600' },
    promptField: {
      minHeight: 92,
      padding: 0,
      color: c.text,
      fontSize: 15,
      lineHeight: 23,
      textAlignVertical: 'top',
    },
    modelRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
      paddingHorizontal: 13,
      paddingVertical: 11,
    },
    modelCopy: { flex: 1, gap: 2 },
    modelLabel: { color: c.muted, fontSize: 12, lineHeight: 17, fontWeight: '500' },
    modelValue: { color: c.text, fontSize: 14, lineHeight: 20, fontWeight: '600' },
    modelChevron: { color: c.muted, fontSize: 16, lineHeight: 23, fontWeight: '500' },
    buttonPrimary: {
      height: 44,
      borderRadius: 7,
      backgroundColor: c.accent,
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: 12,
    },
    buttonPrimarySmall: {
      height: 44,
      paddingHorizontal: 12,
      borderRadius: 7,
      backgroundColor: c.accent,
      alignItems: 'center',
      justifyContent: 'center',
    },
    buttonPrimaryLabel: { color: c.onAccent, fontSize: 14, lineHeight: 20, fontWeight: '600' },
    buttonOutline: {
      paddingVertical: 10,
      paddingHorizontal: 12,
      borderRadius: 7,
      borderWidth: 1,
      borderColor: c.line,
      alignItems: 'center',
    },
    buttonOutlineLabel: { color: c.text, fontSize: 14, lineHeight: 20, fontWeight: '600' },
    buttonQuiet: { paddingVertical: 8, alignItems: 'center' },
    buttonQuietLabel: { color: c.muted, fontSize: 13, lineHeight: 18, fontWeight: '500' },
    buttonDanger: {
      paddingVertical: 10,
      paddingHorizontal: 14,
      borderRadius: 7,
      backgroundColor: c.red,
    },
    buttonDisabled: { opacity: 0.55 },
    input: {
      backgroundColor: c.canvas,
      color: c.text,
      borderColor: c.line,
      borderWidth: 1,
      borderRadius: 8,
      padding: 12,
      minHeight: 44,
    },
    inlineSheet: { gap: 8, padding: 12, borderRadius: 8, backgroundColor: c.active },
    notice: {
      gap: 8,
      padding: 12,
      borderRadius: 8,
      borderWidth: 1,
      borderColor: c.line,
      backgroundColor: c.card,
    },
    noticeText: { color: c.muted, fontSize: 12, lineHeight: 18 },
    noticeActions: { flexDirection: 'row', gap: 16, marginTop: 8, alignItems: 'center' },
    noticeLink: { color: c.accent, fontWeight: '600', fontSize: 12, paddingVertical: 2 },
    notificationRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      paddingHorizontal: 2,
    },
    notificationDot: { width: 8, height: 8, borderRadius: 4, backgroundColor: c.muted },
    notificationDotOn: { backgroundColor: '#70c981' },
    notificationText: { color: c.muted, fontSize: 11, flex: 1 },
    projectRow: {
      gap: 2,
      paddingVertical: 8,
      paddingHorizontal: 10,
      borderWidth: 1,
      borderColor: c.line,
      borderRadius: 8,
      backgroundColor: c.card,
    },
    projectRowActive: { borderColor: c.accent },
    providerRow: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 2 },
    providerCopy: { flex: 1, gap: 2 },
    providerName: { color: c.text, fontSize: 15, lineHeight: 21, fontWeight: '600' },
    providerMeta: { color: c.muted, fontSize: 11, lineHeight: 16, fontFamily: 'monospace' },
    providerBadge: {
      paddingHorizontal: 8,
      paddingVertical: 4,
      borderRadius: 6,
      color: c.muted,
      fontSize: 11,
      lineHeight: 16,
      fontWeight: '600',
      backgroundColor: c.canvas,
      overflow: 'hidden',
    },
    providerBadgeOn: { color: c.accent, backgroundColor: c.active },
    toggle: {
      width: 40,
      height: 24,
      borderRadius: 12,
      padding: 2,
      backgroundColor: c.line,
      justifyContent: 'center',
    },
    toggleOn: { backgroundColor: c.accent },
    toggleKnob: { width: 20, height: 20, borderRadius: 10, backgroundColor: c.card },
    toggleKnobOn: { alignSelf: 'flex-end', backgroundColor: c.onAccent },
    segmented: {
      flexDirection: 'row',
      gap: 2,
      padding: 2,
      borderRadius: 8,
      backgroundColor: c.canvas,
      borderWidth: 1,
      borderColor: c.line,
    },
    segment: { flex: 1, paddingVertical: 8, borderRadius: 6, alignItems: 'center' },
    segmentActive: { backgroundColor: c.active },
    segmentLabel: { color: c.muted, fontSize: 12, lineHeight: 17, fontWeight: '500' },
    segmentLabelActive: { color: c.accent, fontWeight: '600' },
    patchRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
    patchCopy: { flex: 1, gap: 2 },
    patchActions: { flexDirection: 'row', alignItems: 'center', gap: 14 },
    chatActions: { flexDirection: 'row', alignItems: 'center', gap: 10 },
    transcript: { maxHeight: 280 },
    transcriptContent: { gap: 8, paddingVertical: 8 },
    providerLine: { color: c.muted, fontSize: 10, letterSpacing: 0.4 },
    promptRow: { flexDirection: 'row', gap: 8, alignItems: 'stretch' },
    promptInput: { flex: 1 },
    diff: { maxHeight: 260, backgroundColor: c.canvas, padding: 10, borderRadius: 6 },
    syntaxadd: { color: c.addText },
    syntaxdel: { color: c.delText },
    syntaxcontext: { color: c.text },
    diffLine: { fontFamily: 'monospace', fontSize: 11, lineHeight: 18, paddingHorizontal: 6 },
    diffContextLine: { color: c.text },
    diffAddLine: { backgroundColor: c.addBg, color: c.addText },
    diffDelLine: { backgroundColor: c.delBg, color: c.delText },
    syntaxkeyword: { color: '#bacdf8' },
    syntaxstring: { color: '#c6e7ce' },
    syntaxnumber: { color: '#ebc589' },
    syntaxcomment: { color: '#6d7580' },
    syntaxplain: { color: c.text },
    chip: {
      paddingHorizontal: 10,
      paddingVertical: 6,
      borderRadius: 6,
      borderWidth: 1,
      borderColor: c.line,
      marginRight: 8,
    },
    chipActive: { backgroundColor: c.active, borderColor: c.active },
    chipLabel: { color: c.muted, fontSize: 12, lineHeight: 17 },
    chipLabelActive: { color: c.accent, fontWeight: '600' },
    chipRow: { flexDirection: 'row', paddingVertical: 6 },
    navBar: {
      height: 56,
      paddingHorizontal: 10,
      paddingVertical: 5,
      flexDirection: 'row',
      backgroundColor: c.canvas,
      // The bar is designed for a 390pt phone; on a wide browser window it stays
      // centred instead of stretching one tab every 300px.
      width: '100%',
      maxWidth: 430,
      alignSelf: 'center',
    },
    navItem: { flex: 1, borderRadius: 6, alignItems: 'center', justifyContent: 'center' },
    navItemActive: { backgroundColor: c.active },
    navLabel: { color: c.muted, fontSize: 12, lineHeight: 17, fontWeight: '500' },
    navLabelActive: { color: c.accent, fontWeight: '600' },
    gestureBar: { height: 16, paddingVertical: 6, alignItems: 'center', backgroundColor: c.canvas },
    gestureKnob: { width: 100, height: 4, borderRadius: 2, backgroundColor: c.text },
    text: { color: c.text },
    muted: { color: c.muted, fontSize: 13, lineHeight: 20 },
    mutedItem: { color: c.muted, fontSize: 12, lineHeight: 18 },
    section: { color: c.text, fontSize: 16, fontWeight: '600' },
    footnote: { color: c.muted, fontSize: 13, lineHeight: 18 },
    warning: { color: c.amber },
    linkText: { color: c.accent, fontWeight: '600', fontSize: 12 },
    dangerText: { color: c.red, fontWeight: '600', fontSize: 12 },
    preferenceLine: { color: c.muted, fontSize: 13, lineHeight: 20 },
    approve: { color: c.addText, fontWeight: '600' },
    deny: { color: c.delText, fontWeight: '600' },
    camera: { flex: 1, backgroundColor: c.canvas },
    cameraHint: {
      position: 'absolute',
      bottom: 48,
      left: 20,
      right: 20,
      padding: 20,
      borderRadius: 16,
      backgroundColor: c.card,
      gap: 8,
    },
    commandCard: { borderColor: c.amber },
  });
