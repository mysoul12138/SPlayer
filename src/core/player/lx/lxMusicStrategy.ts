/**
 * 落雪音乐 (LX Music) 解析策略
 * 渲染进程内直接调用 Runner 出链（不经 Fastify），含 API 端点二次解析与失败缓存
 */
import { getLxMusicRunner, initLxMusicRunner, LxMusicSourceRunner } from "./LxMusicSourceRunner";
import { useSettingStore } from "@/stores";
import type { LxMusicInfo, LxQuality, LxSourceKey } from "@/types/lxMusic";
import { LX_SOURCE_NAMES, QUALITY_TO_LX } from "@/types/lxMusic";
import { LX_HTTP_CHANNEL } from "@/types/shared";
import { QualityType, type SongType } from "@/types/main";
import { isElectron } from "@/utils/env";

/** 失败缓存：歌曲 id -> 过期时间戳，短期内不重复撞墙 */
const failedCache = new Map<number, number>();
const FAILED_CACHE_MS = 60 * 1000;

/** 当前执行器绑定的脚本 id，切换脚本时重建执行器 */
let activeScriptId: string | null = null;

const isInFailedCache = (id: number): boolean => {
  const expire = failedCache.get(id);
  if (expire === undefined) return false;
  if (Date.now() >= expire) {
    failedCache.delete(id);
    return false;
  }
  return true;
};

const addFailedCache = (id: number) => {
  failedCache.set(id, Date.now() + FAILED_CACHE_MS);
};

/**
 * 解析可能是 API 端点的 URL，获取真实音频 URL
 * 部分脚本返回 API 端点而非直链，需要额外请求验证。端点失效时返回 null，
 * 避免把不可播放的 URL 当成功结果（否则 audio 元素报 Format error 连续跳歌）
 */
const resolveAudioUrl = async (url: string): Promise<string | null> => {
  const isApiEndpoint = url.includes("/api/") || (url.includes("?") && url.includes("type=url"));

  if (!isApiEndpoint) {
    return url;
  }

  console.log("[LxMusicStrategy] 检测到 API 端点，尝试解析真实 URL:", url);

  // 非 Electron 环境无法绕过 CORS 验证，保持乐观返回
  if (!isElectron || !window.electron?.ipcRenderer) {
    return url;
  }

  try {
    const requestId = `lx_resolve_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
    const response: any = await window.electron.ipcRenderer.invoke(LX_HTTP_CHANNEL, {
      url,
      options: {
        method: "GET",
        // 端点若直接返回音频流，用 Range 避免整段下载；返回 JSON 时 8KB 足够
        headers: { Range: "bytes=0-8191" },
        timeout: 15000,
      },
      requestId,
    });

    const status = response?.statusCode ?? 0;
    const contentType = String(response?.headers?.["content-type"] || "");

    if (status < 200 || status >= 400) {
      console.warn(`[LxMusicStrategy] API 端点返回 ${status}，判定解析失败`);
      return null;
    }

    // 端点直接返回音频流（主进程已自动跟随重定向），audio 元素可播原始 URL
    if (contentType.includes("audio/") || contentType.includes("application/octet-stream")) {
      console.log("[LxMusicStrategy] API 端点为音频流，直接使用原始 URL");
      return url;
    }

    // JSON 响应：尝试提取常见字段中的音频 URL
    const body = response?.body;
    if (body && typeof body === "object") {
      const b = body as any;
      const audioUrl = b.url || b.data?.url || b.audio_url || b.link || b.src;
      if (audioUrl && typeof audioUrl === "string") {
        console.log("[LxMusicStrategy] 从 JSON 中提取音频 URL:", audioUrl);
        return audioUrl;
      }
    }

    console.warn("[LxMusicStrategy] API 端点响应无法解析为音频，判定解析失败");
    return null;
  } catch (error) {
    console.error("[LxMusicStrategy] URL 解析请求失败:", error);
    return null;
  }
};

/** 将 SPlayer 歌曲信息转换为落雪 musicInfo 格式 */
const convertToLxMusicInfo = (song: SongType): LxMusicInfo => {
  const artistName = Array.isArray(song.artists)
    ? song.artists.map((a) => a.name).join("、")
    : song.artists || "";

  const albumName = typeof song.album === "object" ? song.album?.name || "" : song.album || "";
  const albumId = typeof song.album === "object" ? song.album?.id || "" : "";

  // 时长毫秒转 mm:ss
  const duration = song.duration || 0;
  const minutes = Math.floor(duration / 60000);
  const seconds = Math.floor((duration % 60000) / 1000);
  const interval = `${minutes.toString().padStart(2, "0")}:${seconds.toString().padStart(2, "0")}`;

  return {
    songmid: song.id,
    name: song.name,
    singer: artistName,
    album: albumName,
    albumId,
    source: "wy",
    interval,
    img: song.cover || "",
  };
};

/** 按平台通用性优先级选择最佳匹配音源 */
const getBestMatchingSource = (availableSources: LxSourceKey[]): LxSourceKey | null => {
  const priority: LxSourceKey[] = ["kw", "mg", "tx", "kg", "wy"];

  for (const source of priority) {
    if (availableSources.includes(source)) {
      return source;
    }
  }

  return availableSources[0] || null;
};

/** 依据落雪音质与 URL 特征推断 SPlayer 音质 */
const inferQuality = (lxQuality: LxQuality, url: string): QualityType => {
  const isFlac =
    lxQuality === "flac" ||
    lxQuality === "flac24bit" ||
    url.includes(".flac") ||
    url.includes(".wav");
  if (isFlac) return QualityType.SQ;
  if (lxQuality === "320k") return QualityType.HQ;
  return QualityType.LQ;
};

/**
 * 获取或初始化当前激活脚本的执行器
 * 脚本切换时重建；初始化失败时清除缓存避免卡死
 */
const ensureRunner = async (scriptId: string, script: string): Promise<LxMusicSourceRunner> => {
  let runner = getLxMusicRunner();
  if (runner && activeScriptId === scriptId && runner.isInitialized()) {
    return runner;
  }
  if (runner && activeScriptId !== scriptId) {
    runner.dispose();
    runner = null;
    activeScriptId = null;
  }
  if (!runner) {
    console.log("[LxMusicStrategy] 初始化落雪音源执行器...");
    runner = await initLxMusicRunner(script);
    activeScriptId = scriptId;
  }
  return runner;
};

/**
 * 落雪音源解锁入口
 * @param song 歌曲数据
 * @param songLevel SPlayer 音质等级（songLevel 字符串），默认取设置中的音质
 * @returns 解析出的播放地址与音质，失败返回 null
 */
export const resolveLxSongUrl = async (
  song: SongType,
  songLevel?: string,
): Promise<{ url: string; quality: QualityType; source: LxSourceKey } | null> => {
  const id = song.id;
  if (isInFailedCache(id)) {
    return null;
  }

  try {
    const settingStore = useSettingStore();

    const activeLxApiId = settingStore.activeLxMusicApiId;
    if (!activeLxApiId) {
      console.log("[LxMusicStrategy] 未选择激活的落雪音源");
      return null;
    }

    const lxMusicScripts = settingStore.lxMusicScripts || [];
    const activeScript = lxMusicScripts.find(
      (script) => script.id === activeLxApiId && script.enabled && script.script,
    );
    if (!activeScript) {
      console.log("[LxMusicStrategy] 未找到启用中的落雪音源脚本");
      return null;
    }

    console.log(
      `[LxMusicStrategy] 使用激活的音源: ${activeScript.name} (ID: ${activeScript.id})`,
    );

    const runner = await ensureRunner(activeScript.id, activeScript.script);

    const sources = runner.getSources();
    const availableSourceKeys = Object.keys(sources) as LxSourceKey[];
    if (availableSourceKeys.length === 0) {
      console.log("[LxMusicStrategy] 没有可用的落雪音源");
      addFailedCache(id);
      return null;
    }

    const bestSource = getBestMatchingSource(availableSourceKeys);
    if (!bestSource) {
      console.log("[LxMusicStrategy] 无法找到匹配的音源");
      addFailedCache(id);
      return null;
    }
    console.log(`[LxMusicStrategy] 使用音源: ${LX_SOURCE_NAMES[bestSource]} (${bestSource})`);

    const lxMusicInfo = convertToLxMusicInfo(song);
    const level = songLevel || settingStore.songLevel || "exhigh";
    const lxQuality: LxQuality = QUALITY_TO_LX[level] || "320k";

    const rawUrl = await runner.getMusicUrl(bestSource, lxMusicInfo, lxQuality);
    if (!rawUrl) {
      console.log("[LxMusicStrategy] 获取 URL 失败");
      addFailedCache(id);
      return null;
    }

    console.log("[LxMusicStrategy] 脚本返回 URL:", rawUrl.substring(0, 80) + "...");

    const resolvedUrl = await resolveAudioUrl(rawUrl);
    if (!resolvedUrl) {
      console.log("[LxMusicStrategy] URL 解析失败");
      addFailedCache(id);
      return null;
    }

    console.log("[LxMusicStrategy] 最终音频 URL:", resolvedUrl.substring(0, 80) + "...");

    return {
      url: resolvedUrl,
      quality: inferQuality(lxQuality, resolvedUrl),
      source: bestSource,
    };
  } catch (error) {
    console.error("[LxMusicStrategy] 解析失败:", error);
    addFailedCache(id);
    return null;
  }
};

/** 设置变更后强制下次解析重建执行器 */
export const invalidateLxRunner = () => {
  activeScriptId = null;
};
