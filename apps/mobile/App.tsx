import { useEffect, useMemo, useRef, useState, type ComponentType } from 'react';
import { FlatList, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { StatusBar } from 'expo-status-bar';
import {
  LanWebSocketTransport,
  type WebSocketLike,
  pairingPayloadSchema,
  type BridgeEvent,
  type PairingPayload,
  type PendingPatch,
  type PatchSummary,
  type ChatSessionDetail,
  type ChatSessionSummary,
  type SessionChatMessage,
  highlightCodeLine,
} from '@vektoris/shared-protocol';
import { chatStyles } from './chatStyles';

const colors = { bg: '#0d0e10', panel: '#17191d', line: '#2c3038', text: '#f2f3f5', muted: '#8b929e', green: '#8ee6ad', red: '#ff8b8b', amber: '#ffc979' };
const CameraViewCompat = CameraView as unknown as ComponentType<any>;

function parsePairing(value: string): PairingPayload {
  return pairingPayloadSchema.parse(JSON.parse(value));
}

const STORAGE_KEYS = {
  pairing: 'vektoris.mobile.pairing.v1',
  chat: 'vektoris.mobile.chat.v1',
  sessions: 'vektoris.mobile.sessions.v1',
  patches: 'vektoris.mobile.patches.v1',
} as const;

function parseStored<T>(value: string | null | undefined, fallback: T): T {
  if (!value) return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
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
      <Text style={chatStyles.bubbleMeta}>
        {mine ? 'você' : message.providerId ?? 'IA'}
      </Text>
      <Text style={chatStyles.bubbleText}>{message.content ?? '…'}</Text>
    </View>
  );
}

export default function App() {
  const [permission, requestPermission] = useCameraPermissions();
  const [scanning, setScanning] = useState(false);
  const [pairingText, setPairingText] = useState('');
  const [pairing, setPairing] = useState<PairingPayload | null>(null);
  const [connected, setConnected] = useState(false);
  const [patches, setPatches] = useState<PatchSummary[]>([]);
  const [selectedPatch, setSelectedPatch] = useState<PendingPatch | null>(null);
  const [feed, setFeed] = useState<string[]>([]);
  const [prompt, setPrompt] = useState('');
  const [sessions, setSessions] = useState<ChatSessionSummary[]>([]);
  const [chat, setChat] = useState<ChatSessionDetail | null>(null);
  const [sending, setSending] = useState(false);
  const [restoring, setRestoring] = useState(true);
  const [connectionError, setConnectionError] = useState<string | null>(null);
  const transport = useRef<LanWebSocketTransport | null>(null);
  const chatRef = useRef<ChatSessionDetail | null>(null);
  const messagesRef = useRef<ScrollView | null>(null);
  chatRef.current = chat;

  const addFeed = (line: string) => setFeed((current) => [line, ...current].slice(0, 40));

  const connect = async (
    nextPairing: PairingPayload,
    options: { persist?: boolean; silent?: boolean } = {},
  ) => {
    setConnectionError(null);
    await transport.current?.disconnect();
    const next = new LanWebSocketTransport(
      `ws://${nextPairing.ip}:${nextPairing.port}/ws?sessionToken=${encodeURIComponent(nextPairing.sessionToken)}`,
      (url) => new WebSocket(url) as unknown as WebSocketLike,
    );
    transport.current = next;
    next.onConnectionChange((value) => {
      setConnected(value);
      if (!value && options.silent !== true) {
        setConnectionError('Conexão com o desktop encerrada. O histórico salvo continua disponível.');
      }
    });
    next.onEvent((event: BridgeEvent) => {
      if (event.type === 'server_hello') {
        setPatches(event.pendingPatches);
        setSessions(event.sessions);
        const preferred = chatRef.current && event.sessions.some((item) => item.id === chatRef.current?.id)
          ? chatRef.current.id
          : event.sessions[0]?.id;
        if (preferred) {
          void transport.current?.sendCommand({ type: 'request_chat', sessionId: preferred }).catch(() => undefined);
        }
      }
      if (event.type === 'chat_history') {
        setSessions(event.sessions);
        setChat(event.session);
      }
      if (event.type === 'chat_message') {
        setSending(false);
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
      if (event.type === 'patches_updated') setPatches(event.patches);
      if (event.type === 'patch_updated') {
        setSelectedPatch(event.patch);
        setPatches((current) => current.some((patch) => patch.id === event.patch.id)
          ? current.map((patch) => patch.id === event.patch.id ? { ...patch, status: event.patch.status } : patch)
          : [...current, event.patch]);
      }
      if (event.type === 'timeline_append') addFeed(event.entry.message);
      if (event.type === 'agent_status') addFeed(`${event.status}: ${event.detail ?? ''}`);
      if (event.type === 'error') {
        setSending(false);
        addFeed(`Error: ${event.error.message}`);
        setConnectionError(event.error.message);
      }
    });
    try {
      await next.connect();
    } catch (error) {
      setPairing(nextPairing);
      setConnectionError(
        error instanceof Error
          ? `Não foi possível conectar: ${error.message}`
          : 'Não foi possível conectar ao desktop.',
      );
      throw error;
    }
    setPairing(nextPairing);
    setScanning(false);
    setConnectionError(null);
    if (options.persist !== false) {
      await AsyncStorage.setItem(STORAGE_KEYS.pairing, JSON.stringify(nextPairing)).catch(() => undefined);
    }
    addFeed(`Connected to ${nextPairing.workspaceName}`);
  };

  const handlePairing = () => {
    try {
      void connect(parsePairing(pairingText.trim())).catch(() => undefined);
    } catch {
      setConnectionError('Payload de pareamento inválido.');
      addFeed('Invalid pairing payload');
    }
  };

  const reconnect = () => {
    if (!pairing) return;
    void connect(pairing, { persist: false }).catch(() => undefined);
  };

  const forgetDesktop = () => {
    void transport.current?.disconnect();
    setPairing(null);
    setConnected(false);
    setChat(null);
    setSessions([]);
    setPatches([]);
    setSelectedPatch(null);
    setPairingText('');
    setConnectionError(null);
    void AsyncStorage.multiRemove(Object.values(STORAGE_KEYS)).catch(() => undefined);
  };

  const scan = async () => {
    if (!permission?.granted) await requestPermission();
    setScanning(true);
  };

  const currentPatches = useMemo(() => patches.filter((patch) => patch.status === 'pending'), [patches]);
  const awaitingReply = chat?.messages[chat.messages.length - 1]?.role === 'user';
  const canSend = connected && !sending && !awaitingReply;

  const sendPrompt = () => {
    const text = prompt.trim();
    if (!text || !canSend) return;
    const active = transport.current;
    if (!active) {
      addFeed('Not connected to the desktop');
      return;
    }
    setSending(true);
    void active
      .sendCommand({ type: 'prompt', prompt: text, ...(chat ? { sessionId: chat.id } : {}) })
      .then(() => {
        setPrompt('');
        addFeed(`You: ${text}`);
      })
      .catch((error: unknown) => {
        setSending(false);
        addFeed(`Send failed: ${String(error)}`);
      });
  };

  useEffect(() => {
    let active = true;
    void (async () => {
      const entries = await AsyncStorage.multiGet(Object.values(STORAGE_KEYS));
      if (!active) return;
      const stored = Object.fromEntries(entries) as Record<string, string | null>;
      setSessions(parseStored<ChatSessionSummary[]>(stored[STORAGE_KEYS.sessions], []));
      setChat(parseStored<ChatSessionDetail | null>(stored[STORAGE_KEYS.chat], null));
      setPatches(parseStored<PatchSummary[]>(stored[STORAGE_KEYS.patches], []));
      const rawPairing = stored[STORAGE_KEYS.pairing];
      if (rawPairing) {
        try {
          const saved = parsePairing(rawPairing);
          setPairing(saved);
          await connect(saved, { persist: false, silent: true }).catch(() => undefined);
        } catch {
          await AsyncStorage.removeItem(STORAGE_KEYS.pairing).catch(() => undefined);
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
    if (restoring) return;
    void AsyncStorage.setItem(STORAGE_KEYS.sessions, JSON.stringify(sessions)).catch(() => undefined);
  }, [sessions, restoring]);

  useEffect(() => {
    if (restoring) return;
    void AsyncStorage.setItem(STORAGE_KEYS.chat, JSON.stringify(chat)).catch(() => undefined);
  }, [chat, restoring]);

  useEffect(() => {
    if (restoring) return;
    void AsyncStorage.setItem(STORAGE_KEYS.patches, JSON.stringify(patches)).catch(() => undefined);
  }, [patches, restoring]);

  useEffect(() => {
    const timer = setTimeout(() => messagesRef.current?.scrollToEnd({ animated: false }), 80);
    return () => clearTimeout(timer);
  }, [chat?.messages.length]);

  useEffect(() => () => { void transport.current?.disconnect(); }, []);

  if (scanning) {
    return (
      <View style={styles.camera}>
        <CameraViewCompat
          style={StyleSheet.absoluteFillObject}
          onBarcodeScanned={({ data }: { data: string }) => {
            try {
              void connect(parsePairing(data)).catch(() => undefined);
            } catch {
              setConnectionError('O QR não contém um payload de pareamento do Vektoris.');
              addFeed('QR did not contain a Vektoris pairing payload');
            }
          }}
          barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
        />
        <View style={styles.cameraHint}>
          <Text style={styles.title}>Scan desktop QR</Text>
          <Text style={styles.muted}>Point at the pairing code shown in Vektoris.</Text>
          <Pressable style={styles.secondary} onPress={() => setScanning(false)}>
            <Text style={styles.text}>Cancel</Text>
          </Pressable>
        </View>
        <StatusBar style="light" />
      </View>
    );
  }

  return (
    <View style={styles.screen}>
      <StatusBar style="light" />
      <View style={styles.header}>
        <View>
          <Text style={styles.kicker}>VEKTORIS / COMPANION</Text>
          <Text style={styles.title}>{pairing?.workspaceName ?? 'LAN pairing'}</Text>
        </View>
        <View style={[styles.dot, connected ? styles.online : styles.offline]} />
      </View>
      {restoring && !pairing ? (
        <View style={styles.card}>
          <Text style={styles.section}>Abrindo histórico salvo…</Text>
          <Text style={styles.muted}>Carregando a última conversa deste celular.</Text>
        </View>
      ) : null}
      {!connected && pairing ? (
        <View style={styles.card}>
          <Text style={styles.section}>Sem conexão com o desktop</Text>
          <Text style={styles.muted}>
            {connectionError ??
              'O desktop está fechado ou em outra rede. O histórico salvo continua disponível abaixo.'}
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
      {!connected && !pairing && !restoring ? (
        <View style={styles.card}>
          <Text style={styles.section}>Connect to desktop</Text>
          <Text style={styles.muted}>Scan the QR from Settings or paste its JSON payload.</Text>
          {connectionError ? <Text style={styles.offlineText}>{connectionError}</Text> : null}
          <Pressable style={styles.primary} onPress={() => void scan()}>
            <Text style={styles.buttonText}>Scan QR code</Text>
          </Pressable>
          <TextInput
            value={pairingText}
            onChangeText={setPairingText}
            placeholder="Paste pairing JSON"
            placeholderTextColor={colors.muted}
            style={styles.input}
            multiline
          />
          <Pressable style={styles.secondary} onPress={handlePairing}>
            <Text style={styles.text}>Connect payload</Text>
          </Pressable>
        </View>
      ) : null}
      {connected || chat ? (
        <>
          <View style={styles.card}>
            <View style={chatStyles.chatHeader}>
              <Text style={styles.section}>Chat</Text>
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
                    style={[chatStyles.sessionChip, chat?.id === item.id && chatStyles.sessionChipActive]}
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
              style={chatStyles.transcript}
              contentContainerStyle={chatStyles.transcriptContent}
              onContentSizeChange={() => messagesRef.current?.scrollToEnd({ animated: false })}
            >
              {chat && chat.messages.length > 0 ? (
                chat.messages.map((message) => <ChatBubble key={message.id} message={message} />)
              ) : (
                <Text style={styles.muted}>
                  Envie um prompt. O histórico fica salvo no desktop e continua disponível quando outra
                  IA assumir.
                </Text>
              )}
            </ScrollView>
            {chat?.providerId ? (
              <Text style={chatStyles.providerLine}>último provedor: {chat.providerId}</Text>
            ) : null}
            <View style={styles.promptRow}>
              <TextInput
                value={prompt}
                onChangeText={setPrompt}
                placeholder={connected ? 'Pergunte para a cadeia de IAs' : 'Offline — histórico somente leitura'}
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
                <Text style={styles.buttonText}>{canSend ? 'Send' : '…'}</Text>
              </Pressable>
            </View>
          </View>
          <Text style={styles.sectionLabel}>PENDING PATCHES · {currentPatches.length}</Text>
          <FlatList
            data={currentPatches}
            keyExtractor={(item) => item.id}
            ListEmptyComponent={<Text style={styles.muted}>No pending mutations.</Text>}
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
                  <Text style={styles.muted}>+{item.additions} / -{item.deletions} · {item.generatedByModel}</Text>
                </View>
                <View style={styles.patchActions}>
                  <Pressable
                    disabled={!connected}
                    onPress={() =>
                      void transport.current
                        ?.sendCommand({ type: 'deny_patch', patchId: item.id, reason: 'Denied from companion' })
                        .catch(() => undefined)
                    }
                  >
                    <Text style={styles.deny}>Deny</Text>
                  </Pressable>
                  <Pressable
                    disabled={!connected}
                    onPress={() =>
                      void transport.current
                        ?.sendCommand({ type: 'approve_patch', patchId: item.id })
                        .catch(() => undefined)
                    }
                  >
                    <Text style={styles.approve}>Approve</Text>
                  </Pressable>
                </View>
              </Pressable>
            )}
          />
          {selectedPatch ? (
            <View style={styles.card}>
              <View style={styles.patchHeader}>
                <Text style={styles.section}>{selectedPatch.filePath}</Text>
                <Pressable onPress={() => setSelectedPatch(null)}><Text style={styles.muted}>Close</Text></Pressable>
              </View>
              <Text style={styles.muted}>Generated by {selectedPatch.generatedByModel}</Text>
              <ScrollView horizontal style={styles.diff}>
                <Text style={styles.diffText}>{selectedPatch.unifiedDiff.split('\n').map((line, index) => <Text key={index} style={line.startsWith('+') ? styles.addition : line.startsWith('-') ? styles.deletion : undefined}>{highlightCodeLine(line).map((token, tokenIndex) => <Text key={tokenIndex} style={styles[`syntax${token.kind}` as keyof typeof styles] as object}>{token.text}</Text>)}{`\n`}</Text>)}</Text>
              </ScrollView>
            </View>
          ) : null}
          <Text style={styles.sectionLabel}>LIVE FEED</Text>
          <FlatList data={feed} keyExtractor={(_, index) => `${index}`} renderItem={({ item }) => <Text style={styles.feed}>{item}</Text>} />
        </>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({ screen: { flex: 1, backgroundColor: colors.bg, padding: 20, paddingTop: 58 }, camera: { flex: 1, backgroundColor: colors.bg }, cameraHint: { position: 'absolute', bottom: 48, left: 20, right: 20, padding: 20, borderRadius: 16, backgroundColor: '#111318ee' }, header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 24 }, kicker: { color: colors.green, fontSize: 11, letterSpacing: 1.5 }, title: { color: colors.text, fontSize: 25, fontWeight: '700', marginTop: 6 }, section: { color: colors.text, fontSize: 17, fontWeight: '600', marginBottom: 8 }, sectionLabel: { color: colors.muted, fontSize: 11, letterSpacing: 1.2, marginTop: 22, marginBottom: 10 }, muted: { color: colors.muted, lineHeight: 20 }, offlineText: { color: colors.amber, lineHeight: 20, marginTop: 8 }, text: { color: colors.text }, card: { backgroundColor: colors.panel, borderColor: colors.line, borderWidth: 1, borderRadius: 14, padding: 16, marginBottom: 16 }, primary: { backgroundColor: colors.green, padding: 13, borderRadius: 9, alignItems: 'center', marginTop: 16 }, primarySmall: { backgroundColor: colors.green, paddingHorizontal: 13, borderRadius: 9, justifyContent: 'center' }, buttonText: { color: '#101512', fontWeight: '700' }, secondary: { borderColor: colors.line, borderWidth: 1, padding: 13, borderRadius: 9, alignItems: 'center', marginTop: 10 }, input: { backgroundColor: '#0f1114', color: colors.text, borderColor: colors.line, borderWidth: 1, borderRadius: 9, padding: 12, marginTop: 12, minHeight: 48 }, promptRow: { flexDirection: 'row', gap: 8 }, promptInput: { flex: 1, marginTop: 0 }, dot: { width: 10, height: 10, borderRadius: 10 }, online: { backgroundColor: colors.green }, offline: { backgroundColor: colors.red }, patch: { backgroundColor: colors.panel, borderBottomColor: colors.line, borderBottomWidth: 1, paddingVertical: 14, flexDirection: 'row', justifyContent: 'space-between', gap: 12 }, patchCopy: { flex: 1 }, patchHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }, diff: { maxHeight: 260, backgroundColor: '#0f1114', marginTop: 12, padding: 10 }, diffText: { color: colors.text, fontFamily: 'monospace', fontSize: 11 }, syntaxkeyword: { color: '#d2a8ff' }, syntaxstring: { color: '#a5d6ff' }, syntaxnumber: { color: '#79c0ff' }, syntaxcomment: { color: '#8b949e' }, syntaxpunctuation: { color: '#c9d1d9' }, syntaxplain: { color: colors.text }, addition: { color: '#2ea043' }, deletion: { color: '#d9534f' }, patchActions: { flexDirection: 'row', alignItems: 'center', gap: 14 }, approve: { color: colors.green, fontWeight: '700' }, deny: { color: colors.red, fontWeight: '700' }, feed: { color: colors.muted, paddingVertical: 5 } });
