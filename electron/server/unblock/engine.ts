// 统一解析引擎封装（@unblockneteasemusic/server）
// 该引擎内部聚合了酷狗/咪咕/bilibili 等第三方平台的搜索、匹配与取链逻辑，
// 替代旧版逐平台手写搜索，新增平台只需扩充 UNBLOCK_ENGINE_PLATFORMS 列表
import UnblockNeteaseMusic from "@unblockneteasemusic/server";
import type { SongEngineData, SongUrlResult } from "./unblock";
import { serverLog } from "../../main/logger";

// 引擎内部聚合多平台搜索匹配；平台可用性随上游接口变化，实测于 2026-09：
// kuwo/bodian 旧手写源实测仍可用，继续保留，不重复注册；pyncmd 与 netease(GD) 源重复；
// kugou 实测测试曲目全部被 VIP 墙拦截；migu 需 MIGU_COOKIE、qq 需 QQ_COOKIE，
// 三者默认关闭，cookie 注入或上游恢复后再在设置页手动开启
export const UNBLOCK_ENGINE_PLATFORMS = ["kugou", "migu", "qq"] as const;
export type UnblockEnginePlatform = (typeof UNBLOCK_ENGINE_PLATFORMS)[number];

/**
 * 补全引擎所需的歌曲数据结构，防止字段缺失导致引擎内部抛错
 * artists 可能是数组（本地歌曲对象）或 "A & B" 风格的字符串（URL 参数）
 */
const normalizeEngineData = (data: SongEngineData) => {
  const rawArtists =
    typeof data.artists === "string"
      ? data.artists.split(/\s*(?:&|\/|,|、)\s*/).map((name) => ({ name }))
      : data.artists;
  const artists = rawArtists.map((a) => ({ id: a?.id, name: a?.name || "" })).filter((a) => a.name);
  const album =
    typeof data.album === "object" && data.album !== null
      ? { id: data.album.id, name: data.album.name || "" }
      : { name: typeof data.album === "string" ? data.album : "" };
  return {
    id: data.id,
    name: data.name || "",
    artists,
    album,
    duration: data.duration || 0,
  };
};

/**
 * 通过统一引擎解析歌曲播放链接
 * @param platform 引擎平台名
 * @param data 歌曲信息（id/歌名/歌手/专辑/时长ms）
 * @param retryCount 失败重试次数
 */
const getEngineSongUrl = async (
  platform: UnblockEnginePlatform,
  data: SongEngineData,
  retryCount = 2,
): Promise<SongUrlResult> => {
  const songData = normalizeEngineData(data);
  if (!songData.name || !songData.artists.length) {
    return { code: 404, url: null };
  }
  for (let attempt = 1; attempt <= retryCount; attempt++) {
    try {
      // 引擎按平台顺序解析，返回 { url, br, size, md5, source }
      const result = await UnblockNeteaseMusic(songData.id, [platform], songData);
      if (result?.url) {
        serverLog.log(`🔗 [${platform}] 引擎解析成功:`, result.url);
        return { code: 200, url: result.url, br: result.br, md5: result.md5 };
      }
      return { code: 404, url: null };
    } catch (error) {
      serverLog.warn(`⚠️ [${platform}] 引擎解析失败 (第${attempt}次):`, error);
      // 指数退避后重试
      if (attempt < retryCount) {
        await new Promise((resolve) => setTimeout(resolve, 100 * attempt));
      }
    }
  }
  serverLog.error(`❌ [${platform}] 引擎解析最终失败: ${songData.name}`);
  return { code: 404, url: null };
};

export default getEngineSongUrl;
