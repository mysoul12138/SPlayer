/**
 * 落雪音乐加密工具，实现 lx.utils.crypto API
 * 提供 MD5、AES、RSA 等加密功能
 */
import CryptoJS from "crypto-js";
import { JSEncrypt } from "jsencrypt";

/** MD5 哈希 */
export const md5 = (str: string): string => {
  return CryptoJS.MD5(str).toString();
};

/** Uint8Array 转 WordArray */
const u8ToWordArray = (u8: Uint8Array): CryptoJS.lib.WordArray => {
  const words: number[] = [];
  for (let i = 0; i < u8.length; i += 4) {
    words.push(
      ((u8[i] || 0) << 24) | ((u8[i + 1] || 0) << 16) | ((u8[i + 2] || 0) << 8) | (u8[i + 3] || 0),
    );
  }
  return CryptoJS.lib.WordArray.create(words, u8.length);
};

/**
 * key/iv 归一化：脚本可能传字符串、Buffer（Uint8Array）或 WordArray，
 * ECB 模式下 iv 还可能是 null/undefined
 */
const toKeyWordArray = (
  input: string | Uint8Array | CryptoJS.lib.WordArray | null | undefined,
): CryptoJS.lib.WordArray | undefined => {
  if (input == null) return undefined;
  if (typeof input === "string") return CryptoJS.enc.Utf8.parse(input);
  if (input instanceof Uint8Array) return u8ToWordArray(input);
  return input;
};

/** 生成随机字节（返回 16 进制字符串） */
export const randomBytes = (size: number): string => {
  const array = new Uint8Array(size);
  crypto.getRandomValues(array);
  return Array.from(array)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
};

/**
 * AES 加密
 * @param buffer 要加密的数据（字符串或 Buffer）
 * @param mode 加密模式（如 'aes-128-cbc'）
 * @param key 密钥（字符串或 WordArray）
 * @param iv 初始化向量（字符串或 WordArray）
 * @returns 加密后的字节数组
 */
export const aesEncrypt = (
  buffer: string | Uint8Array,
  mode: string,
  key: string | Uint8Array | CryptoJS.lib.WordArray,
  iv?: string | Uint8Array | CryptoJS.lib.WordArray | null,
): Uint8Array => {
  try {
    const wordArray =
      typeof buffer === "string" ? CryptoJS.enc.Utf8.parse(buffer) : u8ToWordArray(buffer);
    const keyWordArray = toKeyWordArray(key)!;
    const ivWordArray = toKeyWordArray(iv);
    const modeObj = getModeFromString(mode);
    const encrypted = CryptoJS.AES.encrypt(wordArray, keyWordArray, {
      iv: ivWordArray,
      mode: modeObj,
      padding: CryptoJS.pad.Pkcs7,
    });
    return wordArrayToU8(encrypted.ciphertext);
  } catch (error) {
    console.error("[lxCrypto] AES 加密失败:", error);
    throw error;
  }
};

/** AES 解密 */
export const aesDecrypt = (
  buffer: Uint8Array,
  mode: string,
  key: string | Uint8Array | CryptoJS.lib.WordArray,
  iv?: string | Uint8Array | CryptoJS.lib.WordArray | null,
): Uint8Array => {
  try {
    const ciphertext = u8ToWordArray(buffer);
    const keyWordArray = toKeyWordArray(key)!;
    const ivWordArray = toKeyWordArray(iv);
    const modeObj = getModeFromString(mode);
    const cipherParams = CryptoJS.lib.CipherParams.create({ ciphertext });
    const decrypted = CryptoJS.AES.decrypt(cipherParams, keyWordArray, {
      iv: ivWordArray,
      mode: modeObj,
      padding: CryptoJS.pad.Pkcs7,
    });
    return wordArrayToU8(decrypted);
  } catch (error) {
    console.error("[lxCrypto] AES 解密失败:", error);
    throw error;
  }
};

/** WordArray 转 Uint8Array（按 sigBytes 截断） */
const wordArrayToU8 = (wa: CryptoJS.lib.WordArray): Uint8Array => {
  const result = new Uint8Array(wa.words.length * 4);
  for (let i = 0; i < wa.words.length; i++) {
    const word = wa.words[i];
    result[i * 4] = (word >>> 24) & 0xff;
    result[i * 4 + 1] = (word >>> 16) & 0xff;
    result[i * 4 + 2] = (word >>> 8) & 0xff;
    result[i * 4 + 3] = word & 0xff;
  }
  return result.slice(0, wa.sigBytes);
};

/**
 * RSA 加密
 * @param buffer 要加密的数据
 * @param publicKey RSA 公钥（PEM 格式）
 */
export const rsaEncrypt = (buffer: string | Uint8Array, publicKey: string): Uint8Array => {
  try {
    const encrypt = new JSEncrypt();
    encrypt.setPublicKey(publicKey);
    const input = typeof buffer === "string" ? buffer : new TextDecoder().decode(buffer);
    const encrypted = encrypt.encrypt(input);
    if (!encrypted) {
      throw new Error("RSA encryption failed");
    }
    return base64Decode(encrypted);
  } catch (error) {
    console.error("[lxCrypto] RSA 加密失败:", error);
    throw error;
  }
};

/** RSA 解密 */
export const rsaDecrypt = (buffer: Uint8Array, privateKey: string): Uint8Array => {
  try {
    const decrypt = new JSEncrypt();
    decrypt.setPrivateKey(privateKey);
    const decrypted = decrypt.decrypt(base64Encode(buffer));
    if (!decrypted) {
      throw new Error("RSA decryption failed");
    }
    return new TextEncoder().encode(decrypted);
  } catch (error) {
    console.error("[lxCrypto] RSA 解密失败:", error);
    throw error;
  }
};

/**
 * 从字符串获取加密模式
 * 兼容 Node 风格的完整算法名（如 'aes-128-ecb'），落雪脚本传入的 mode 与 Node crypto 一致
 */
const getModeFromString = (mode: string): typeof CryptoJS.mode.CBC => {
  const modeStr = mode.toLowerCase().split("-").pop() || mode.toLowerCase();
  switch (modeStr) {
    case "cbc":
      return CryptoJS.mode.CBC;
    case "cfb":
      return CryptoJS.mode.CFB;
    case "ctr":
      return CryptoJS.mode.CTR;
    case "ofb":
      return CryptoJS.mode.OFB;
    case "ecb":
      return CryptoJS.mode.ECB;
    default:
      console.warn(`[lxCrypto] 未知的加密模式: ${mode}, 使用 CBC`);
      return CryptoJS.mode.CBC;
  }
};

/** SHA1 哈希 */
export const sha1 = (str: string): string => {
  return CryptoJS.SHA1(str).toString();
};

/** SHA256 哈希 */
export const sha256 = (str: string): string => {
  return CryptoJS.SHA256(str).toString();
};

/** Base64 编码 */
export const base64Encode = (data: string | Uint8Array): string => {
  if (typeof data === "string") {
    return btoa(data);
  }
  let binary = "";
  for (let i = 0; i < data.length; i++) {
    binary += String.fromCharCode(data[i]);
  }
  return btoa(binary);
};

/** Base64 解码 */
export const base64Decode = (str: string): Uint8Array => {
  const binaryString = atob(str);
  const result = new Uint8Array(binaryString.length);
  for (let i = 0; i < binaryString.length; i++) {
    result[i] = binaryString.charCodeAt(i);
  }
  return result;
};
