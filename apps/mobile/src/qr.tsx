// Reading the pairing QR code on both platforms.
//
// The APK has a camera and expo-camera decodes the QR in real time. A browser
// almost never does: the Barcode Detection API exists in Chrome/Android but is
// absent from Safari on iOS, so the web build takes the same photo with the
// system camera (input type=file + capture=environment) and decodes it in
// JavaScript with a small bundled decoder. Either way the caller receives the
// same string the native scanner would have handed over.
import { useEffect, useRef, useState, type ComponentType } from 'react';
import { Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { CameraView, useCameraPermissions } from 'expo-camera';
import jsQR from 'jsqr';

// expo-camera's component types do not line up with React 18's JSX types here.
const CameraViewCompat = CameraView as unknown as ComponentType<Record<string, unknown>>;

type DetectableWindow = Window & {
  BarcodeDetector?: new (options?: { formats?: string[] }) => unknown;
};

function decodeQrFile(file: File): Promise<string | null> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    const url = URL.createObjectURL(file);
    image.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      const context = canvas.getContext('2d');
      URL.revokeObjectURL(url);
      if (!context) {
        resolve(null);
        return;
      }
      context.drawImage(image, 0, 0);
      const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
      const decoded = jsQR(pixels.data, pixels.width, pixels.height, {
        inversionAttempts: 'attemptBoth',
      });
      resolve(decoded?.data ?? null);
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Não foi possível abrir a imagem.'));
    };
    image.src = url;
  });
}

/** Full-screen live scanner, used by the APK where expo-camera is available. */
export function CameraScanner({ onScanned }: { onScanned: (data: string) => void }) {
  const [permission, requestPermission] = useCameraPermissions();

  useEffect(() => {
    if (!permission?.granted) void requestPermission();
    // Ask only when the granted flag flips, not on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [permission?.granted]);

  if (permission && !permission.granted) {
    // A denied camera used to leave a black preview on screen, which looks like
    // a broken scanner instead of a permission the user can still fix.
    return (
      <View style={styles.permission}>
        <Text style={styles.permissionTitle}>A câmera está bloqueada</Text>
        <Text style={styles.permissionCopy}>
          Libere o acesso em Ajustes → Apps → Vektoris → Permissões → Câmera, ou toque abaixo.
        </Text>
        <Pressable style={styles.permissionButton} onPress={() => void requestPermission()}>
          <Text style={styles.permissionButtonText}>Permitir câmera</Text>
        </Pressable>
      </View>
    );
  }

  return (
    <CameraViewCompat
      style={{ flex: 1 }}
      onBarcodeScanned={({ data }: { data: string }) => onScanned(data)}
      barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
    />
  );
}

const styles = StyleSheet.create({
  permission: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 12,
    padding: 24,
    backgroundColor: '#14171c',
  },
  permissionTitle: { color: '#eceef2', fontSize: 18, fontWeight: '600' },
  permissionCopy: { color: '#a9b0ba', textAlign: 'center', lineHeight: 20 },
  permissionButton: {
    backgroundColor: '#bacdf8',
    borderRadius: 8,
    paddingHorizontal: 18,
    paddingVertical: 12,
  },
  permissionButtonText: { color: '#18243a', fontWeight: '600' },
});

/**
 * Browser scanner. Safari on iOS has no Barcode Detection API, so the QR is
 * captured with the system camera and decoded locally — no upload, because the
 * payload is a pairing token.
 */
export function BrowserScanner({ onScanned }: { onScanned: (data: string) => void }) {
  const input = useRef<HTMLInputElement | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Open the camera right away: the user clicked "Escanear QR code" already.
  useEffect(() => {
    input.current?.click();
  }, []);

  const handleFile = async (file: File | undefined) => {
    if (!file) return;
    setError(null);
    try {
      const data = await decodeQrFile(file);
      if (data) onScanned(data);
      else setError('Não encontramos um QR code nesta foto. Tente mais perto do código.');
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    }
  };

  const live = Boolean((window as DetectableWindow).BarcodeDetector);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <input
        ref={input}
        type="file"
        accept="image/*"
        capture="environment"
        style={{ display: 'none' }}
        onChange={(event) => {
          void handleFile(event.currentTarget.files?.[0]);
          event.currentTarget.value = '';
        }}
      />
      <button
        type="button"
        onClick={() => input.current?.click()}
        style={{
          background: '#bacdf8',
          color: '#18243a',
          fontWeight: 600,
          padding: '13px 16px',
          borderRadius: 8,
          border: 'none',
          fontSize: 15,
        }}
      >
        Tirar foto do QR code
      </button>
      {error ? <p style={{ color: '#d29922', margin: 0 }}>{error}</p> : null}
      <p style={{ color: '#a9b0ba', margin: 0, fontSize: 12, lineHeight: '18px' }}>
        {live
          ? 'Aponte a câmera para o QR exibido em Vektoris → Gerenciar IAs → Runtime.'
          : 'Este navegador não lê QR ao vivo. Tire uma foto do código exibido em Vektoris → Gerenciar IAs → Runtime — ou cole o payload logo abaixo.'}
      </p>
    </div>
  );
}
