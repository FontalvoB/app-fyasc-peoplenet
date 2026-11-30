import { Capacitor } from "@capacitor/core";

export interface DeviceIdentity {
  deviceFingerprint: string;
  deviceName: string;
  platform: "ANDROID" | "IOS" | "PWA";
  osInfo: string;
  userAgent: string;
  deviceMeta: string;
}

const DB_NAME = "peoplenet_device_store";
const DB_VERSION = 1;
const STORE_NAME = "device_identity";
const KEY_UUID = "device_uuid";
const LOCAL_STORAGE_KEY = "peoplenet_device_uuid";

/**
 * Access or create persistent UUID in IndexedDB with localStorage fallback.
 */
async function getOrCreatePersistentUuid(): Promise<string> {
  // 1. Check IndexedDB
  try {
    const idbUuid = await new Promise<string | null>((resolve) => {
      if (typeof indexedDB === "undefined") {
        resolve(null);
        return;
      }
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME);
        }
      };
      request.onsuccess = () => {
        const db = request.result;
        try {
          const tx = db.transaction(STORE_NAME, "readonly");
          const store = tx.objectStore(STORE_NAME);
          const getReq = store.get(KEY_UUID);
          getReq.onsuccess = () => resolve((getReq.result as string) || null);
          getReq.onerror = () => resolve(null);
        } catch {
          resolve(null);
        }
      };
      request.onerror = () => resolve(null);
    });

    if (idbUuid && typeof idbUuid === "string" && idbUuid.trim()) {
      try {
        localStorage.setItem(LOCAL_STORAGE_KEY, idbUuid);
      } catch {
        // ignore
      }
      return idbUuid;
    }
  } catch {
    // ignore and continue
  }

  // 2. Check LocalStorage fallback
  try {
    const localUuid = localStorage.getItem(LOCAL_STORAGE_KEY);
    if (localUuid && localUuid.trim()) {
      void saveToIndexedDb(localUuid);
      return localUuid;
    }
  } catch {
    // ignore
  }

  // 3. Generate new UUID
  const newUuid = generateCryptoUuid();
  try {
    localStorage.setItem(LOCAL_STORAGE_KEY, newUuid);
  } catch {
    // ignore
  }
  void saveToIndexedDb(newUuid);
  return newUuid;
}

function saveToIndexedDb(uuid: string): Promise<void> {
  return new Promise<void>((resolve) => {
    if (typeof indexedDB === "undefined") {
      resolve();
      return;
    }
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };
    request.onsuccess = () => {
      const db = request.result;
      try {
        const tx = db.transaction(STORE_NAME, "readwrite");
        const store = tx.objectStore(STORE_NAME);
        store.put(uuid, KEY_UUID);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch {
        resolve();
      }
    };
    request.onerror = () => resolve();
  });
}

function generateCryptoUuid(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 16; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * Read native device ID if running inside Capacitor native container.
 */
async function getCapacitorDeviceId(): Promise<string | null> {
  if (!Capacitor.isNativePlatform()) {
    return null;
  }
  try {
    const plugins = (Capacitor as unknown as { Plugins?: { Device?: { getId: () => Promise<{ identifier?: string }> } } }).Plugins;
    if (plugins?.Device && typeof plugins.Device.getId === "function") {
      const info = await plugins.Device.getId();
      if (info && info.identifier) {
        return info.identifier;
      }
    }
  } catch {
    // fallback gracefully
  }
  return null;
}

function detectPlatform(): "ANDROID" | "IOS" | "PWA" {
  if (Capacitor.isNativePlatform()) {
    const p = Capacitor.getPlatform();
    if (p === "ios") return "IOS";
    if (p === "android") return "ANDROID";
  }
  const ua = typeof navigator !== "undefined" ? navigator.userAgent : "";
  if (/android/i.test(ua)) return "ANDROID";
  if (/iphone|ipad|ipod/i.test(ua)) return "IOS";
  return "PWA";
}

function detectOsInfo(ua: string): string {
  if (/android\s+([\d.]+)/i.test(ua)) {
    const match = ua.match(/android\s+([\d.]+)/i);
    return `Android ${match ? match[1] : ""}`.trim();
  }
  if (/os\s+([\d_]+)\s+like\s+mac\s+os/i.test(ua)) {
    const match = ua.match(/os\s+([\d_]+)\s+like\s+mac\s+os/i);
    return `iOS ${match ? match[1].replace(/_/g, ".") : ""}`.trim();
  }
  if (/windows\s+nt\s+([\d.]+)/i.test(ua)) {
    const match = ua.match(/windows\s+nt\s+([\d.]+)/i);
    const ver = match ? match[1] : "";
    const name = ver === "10.0" ? "10/11" : ver;
    return `Windows NT ${name}`;
  }
  if (/macintosh.*mac\s+os\s+x\s+([\d_]+)/i.test(ua)) {
    const match = ua.match(/mac\s+os\s+x\s+([\d_]+)/i);
    return `macOS ${match ? match[1].replace(/_/g, ".") : ""}`.trim();
  }
  if (/linux/i.test(ua)) {
    return "Linux";
  }
  return "Desconocido";
}

function detectDeviceName(ua: string, platform: string): string {
  // Common Android manufacturers/models
  const samsung = ua.match(/SM-[A-Z0-9]+/i);
  if (samsung) return `Samsung ${samsung[0]}`;
  const xiaomi = ua.match(/(Redmi[^\s;)]+|Mi[^\s;)]+|POCO[^\s;)]+)/i);
  if (xiaomi) return `Xiaomi ${xiaomi[0]}`;
  const pixel = ua.match(/Pixel\s+[\dA-Za-z\s]+/i);
  if (pixel) return pixel[0];
  const huawei = ua.match(/HUAWEI\s+[A-Za-z0-9-]+/i);
  if (huawei) return huawei[0];
  const motorola = ua.match(/moto\s+[A-Za-z0-9\s]+/i);
  if (motorola) return motorola[0];

  if (platform === "IOS") {
    if (/ipad/i.test(ua)) return "Apple iPad";
    return "Apple iPhone";
  }
  if (platform === "ANDROID") {
    return "Dispositivo Android";
  }
  if (/chrome/i.test(ua)) return "Navegador Chrome";
  if (/firefox/i.test(ua)) return "Navegador Firefox";
  if (/safari/i.test(ua)) return "Navegador Safari";
  if (/edg/i.test(ua)) return "Navegador Edge";
  return "Terminal Web";
}

let cachedIdentity: DeviceIdentity | null = null;

/**
 * Returns signed, persistent device identity combining Web Crypto, IndexedDB UUID and native Capacitor ID.
 */
export async function getDeviceIdentity(): Promise<DeviceIdentity> {
  if (cachedIdentity) {
    return cachedIdentity;
  }

  const nativeId = await getCapacitorDeviceId();
  const persistentUuid = await getOrCreatePersistentUuid();
  const ua = typeof navigator !== "undefined" ? navigator.userAgent : "UnknownUA";
  const platform = detectPlatform();
  const osInfo = detectOsInfo(ua);
  const deviceName = detectDeviceName(ua, platform);

  const screenDim = typeof screen !== "undefined" ? `${screen.width}x${screen.height}x${screen.colorDepth}` : "0x0";
  const lang = typeof navigator !== "undefined" ? navigator.language : "es";
  const cores = typeof navigator !== "undefined" ? String(navigator.hardwareConcurrency || 4) : "4";

  // Combine components into string to hash with Web Crypto
  const seed = `${nativeId || ""}|${persistentUuid}|${ua}|${screenDim}|${lang}|${cores}`;

  let hashHex = "";
  try {
    if (typeof crypto !== "undefined" && crypto.subtle) {
      const buffer = new TextEncoder().encode(seed);
      const digest = await crypto.subtle.digest("SHA-256", buffer);
      hashHex = Array.from(new Uint8Array(digest))
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("");
    }
  } catch {
    // fallback
  }

  if (!hashHex) {
    hashHex = persistentUuid.replace(/-/g, "");
  }

  const deviceFingerprint = `dfp_${hashHex.slice(0, 32)}`;
  const metaObj = {
    deviceName,
    platform,
    osInfo,
    screen: screenDim,
    uuid: persistentUuid.slice(0, 8),
  };
  const deviceMeta = JSON.stringify(metaObj);

  cachedIdentity = {
    deviceFingerprint,
    deviceName,
    platform,
    osInfo,
    userAgent: ua,
    deviceMeta,
  };

  return cachedIdentity;
}
