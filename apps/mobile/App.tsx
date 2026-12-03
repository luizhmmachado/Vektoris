import { useEffect, useMemo, useRef, useState, type ComponentType } from 'react';
import { FlatList, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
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
  highlightCodeLine,
} from '@vektoris/shared-protocol';

const colors = { bg: '#0d0e10', panel: '#17191d', line: '#2c3038', text: '#f2f3f5', muted: '#8b929e', green: '#8ee6ad', red: '#ff8b8b', amber: '#ffc979' };
const CameraViewCompat = CameraView as unknown as ComponentType<any>;

function parsePairing(value: string): PairingPayload {
  return pairingPayloadSchema.parse(JSON.parse(value));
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
  const transport = useRef<LanWebSocketTransport | null>(null);

  const addFeed = (line: string) => setFeed((current) => [line, ...current].slice(0, 40));

  const connect = async (nextPairing: PairingPayload) => {
    await transport.current?.disconnect();
    const next = new LanWebSocketTransport(
      `ws://${nextPairing.ip}:${nextPairing.port}/ws?sessionToken=${encodeURIComponent(nextPairing.sessionToken)}`,
      (url) => new WebSocket(url) as unknown as WebSocketLike,
    );
    transport.current = next;
    next.onConnectionChange(setConnected);
    next.onEvent((event: BridgeEvent) => {
      if (event.type === 'server_hello') setPatches(event.pendingPatches);
      if (event.type === 'patches_updated') setPatches(event.patches);
      if (event.type === 'patch_updated') {
        setSelectedPatch(event.patch);
        setPatches((current) => current.some((patch) => patch.id === event.patch.id)
          ? current.map((patch) => patch.id === event.patch.id ? { ...patch, status: event.patch.status } : patch)
          : [...current, event.patch]);
      }
      if (event.type === 'timeline_append') addFeed(event.entry.message);
      if (event.type === 'agent_status') addFeed(`${event.status}: ${event.detail ?? ''}`);
      if (event.type === 'error') addFeed(`Error: ${event.error.message}`);
    });
    await next.connect();
    setPairing(nextPairing);
    setScanning(false);
    addFeed(`Connected to ${nextPairing.workspaceName}`);
  };

  const handlePairing = () => {
    try { void connect(parsePairing(pairingText.trim())); } catch { addFeed('Invalid pairing payload'); }
  };

  const scan = async () => {
    if (!permission?.granted) await requestPermission();
    setScanning(true);
  };

  const currentPatches = useMemo(() => patches.filter((patch) => patch.status === 'pending'), [patches]);

  useEffect(() => () => { void transport.current?.disconnect(); }, []);

  if (scanning) {
    return (
      <View style={styles.camera}>
        <CameraViewCompat
          style={StyleSheet.absoluteFillObject}
          onBarcodeScanned={({ data }: { data: string }) => {
            try {
              void connect(parsePairing(data));
            } catch {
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
      {!connected ? (
        <View style={styles.card}>
          <Text style={styles.section}>Connect to desktop</Text>
          <Text style={styles.muted}>Scan the QR from Settings or paste its JSON payload.</Text>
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
      {connected ? (
        <>
          <View style={styles.card}>
            <Text style={styles.section}>Ask the agent</Text>
            <View style={styles.promptRow}>
              <TextInput
                value={prompt}
                onChangeText={setPrompt}
                placeholder="Send a follow-up prompt"
                placeholderTextColor={colors.muted}
                style={[styles.input, styles.promptInput]}
              />
              <Pressable
                style={styles.primarySmall}
                onPress={() => {
                  if (prompt.trim()) {
                    void transport.current?.sendCommand({ type: 'prompt', prompt: prompt.trim() });
                    addFeed(`You: ${prompt.trim()}`);
                    setPrompt('');
                  }
                }}
              >
                <Text style={styles.buttonText}>Send</Text>
              </Pressable>
            </View>
          </View>
          <Text style={styles.sectionLabel}>PENDING PATCHES · {currentPatches.length}</Text>
          <FlatList
            data={currentPatches}
            keyExtractor={(item) => item.id}
            ListEmptyComponent={<Text style={styles.muted}>No pending mutations.</Text>}
            renderItem={({ item }) => (
              <Pressable style={styles.patch} onPress={() => void transport.current?.sendCommand({ type: 'request_patch', patchId: item.id })}>
                <View style={styles.patchCopy}>
                  <Text style={styles.text}>{item.filePath}</Text>
                  <Text style={styles.muted}>+{item.additions} / -{item.deletions} · {item.generatedByModel}</Text>
                </View>
                <View style={styles.patchActions}>
                  <Pressable onPress={() => void transport.current?.sendCommand({ type: 'deny_patch', patchId: item.id, reason: 'Denied from companion' })}>
                    <Text style={styles.deny}>Deny</Text>
                  </Pressable>
                  <Pressable onPress={() => void transport.current?.sendCommand({ type: 'approve_patch', patchId: item.id })}>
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

const styles = StyleSheet.create({ screen: { flex: 1, backgroundColor: colors.bg, padding: 20, paddingTop: 58 }, camera: { flex: 1, backgroundColor: colors.bg }, cameraHint: { position: 'absolute', bottom: 48, left: 20, right: 20, padding: 20, borderRadius: 16, backgroundColor: '#111318ee' }, header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 24 }, kicker: { color: colors.green, fontSize: 11, letterSpacing: 1.5 }, title: { color: colors.text, fontSize: 25, fontWeight: '700', marginTop: 6 }, section: { color: colors.text, fontSize: 17, fontWeight: '600', marginBottom: 8 }, sectionLabel: { color: colors.muted, fontSize: 11, letterSpacing: 1.2, marginTop: 22, marginBottom: 10 }, muted: { color: colors.muted, lineHeight: 20 }, text: { color: colors.text }, card: { backgroundColor: colors.panel, borderColor: colors.line, borderWidth: 1, borderRadius: 14, padding: 16, marginBottom: 16 }, primary: { backgroundColor: colors.green, padding: 13, borderRadius: 9, alignItems: 'center', marginTop: 16 }, primarySmall: { backgroundColor: colors.green, paddingHorizontal: 13, borderRadius: 9, justifyContent: 'center' }, buttonText: { color: '#101512', fontWeight: '700' }, secondary: { borderColor: colors.line, borderWidth: 1, padding: 13, borderRadius: 9, alignItems: 'center', marginTop: 10 }, input: { backgroundColor: '#0f1114', color: colors.text, borderColor: colors.line, borderWidth: 1, borderRadius: 9, padding: 12, marginTop: 12, minHeight: 48 }, promptRow: { flexDirection: 'row', gap: 8 }, promptInput: { flex: 1, marginTop: 0 }, dot: { width: 10, height: 10, borderRadius: 10 }, online: { backgroundColor: colors.green }, offline: { backgroundColor: colors.red }, patch: { backgroundColor: colors.panel, borderBottomColor: colors.line, borderBottomWidth: 1, paddingVertical: 14, flexDirection: 'row', justifyContent: 'space-between', gap: 12 }, patchCopy: { flex: 1 }, patchHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }, diff: { maxHeight: 260, backgroundColor: '#0f1114', marginTop: 12, padding: 10 }, diffText: { color: colors.text, fontFamily: 'monospace', fontSize: 11 }, syntaxkeyword: { color: '#d2a8ff' }, syntaxstring: { color: '#a5d6ff' }, syntaxnumber: { color: '#79c0ff' }, syntaxcomment: { color: '#8b949e' }, syntaxpunctuation: { color: '#c9d1d9' }, syntaxplain: { color: colors.text }, addition: { color: '#2ea043' }, deletion: { color: '#d9534f' }, patchActions: { flexDirection: 'row', alignItems: 'center', gap: 14 }, approve: { color: colors.green, fontWeight: '700' }, deny: { color: colors.red, fontWeight: '700' }, feed: { color: colors.muted, paddingVertical: 5 } });
